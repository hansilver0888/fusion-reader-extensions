import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

// The api signs with md5(ts + secret) and encrypts with aes-256-ecb keyed by
// md5(ts + secret); both helpers are implemented in the plugin, so they are
// checked against node's crypto here. Frames follow the shape the api returns
// (checked 2026-12-08): album.series items are the chapters themselves.
function extension() {
  const context = vm.createContext({ sendMessage() {}, Date });
  vm.runInContext(fs.readFileSync(new URL('../fixtures/runtime.js', import.meta.url), 'utf8'), context);
  vm.runInContext(fs.readFileSync(new URL('../sources/jmcomic.js', import.meta.url), 'utf8')
    .replace('export default class', 'globalThis.Source = class'), context);
  const source = vm.runInContext('new Source()', context);
  source.webSite = 'https://18comic.vip';
  source.sleep = async () => {};
  source.getSetting = async () => '';
  source.setSetting = async () => {};
  return source;
}

// ---------- crypto ----------

test('md5 matches the reference implementation', () => {
  const source = extension();
  for (const text of ['', 'abc', '185Hcomic3PAPP7R', 'diosfjckwpqpdfjkvnqQjsik', '1700000000185Hcomic3PAPP7R', '中文测试']) {
    const expected = crypto.createHash('md5').update(text, 'utf8').digest('hex');
    assert.equal(source.md5(text), expected, `md5 of ${JSON.stringify(text)}`);
  }
});

test('aes-256-ecb decrypts what node encrypts', () => {
  const source = extension();
  for (let round = 0; round < 5; round += 1) {
    const key = crypto.createHash('md5').update('secret' + round).digest('hex');
    const plain = 'x'.repeat(round * 17) + '禁漫天堂 test ' + round;
    const cipher = crypto.createCipheriv('aes-256-ecb', Buffer.from(key, 'utf8'), null);
    const encrypted = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
    assert.equal(source.aesEcbDecrypt(encrypted.toString('base64'), key), plain, `round ${round}`);
  }
});

test('a malformed cipher body is rejected', () => {
  const source = extension();
  assert.throws(() => source.aesEcbDecrypt('', 'k'.repeat(32)), /异常/);
  assert.throws(() => source.aesEcbDecrypt('short', 'k'.repeat(32)), /异常/);
});

// ---------- channels ----------

test('channels offer the sort orders and the category slugs', async () => {
  const source = extension();
  const channels = await source.channels();
  // 6 sort orders + 27 categories
  assert.equal(channels.length, 33);
  const titles = Array.from(channels.slice(0, 6), (channel) => channel.title);
  // the two rankings the api really serves, then the latest feed
  assert.equal(titles[0], '本週排行');
  assert.equal(titles[1], '本月排行');
  assert.ok(titles.some((title) => title.includes('本日')), 'a daily tab must be offered: ' + titles.join('|'));
  assert.deepEqual(Array.from(channels.slice(0, 6), (channel) => channel.key), [
    'mv_w|', 'mv_m|', 'mr|', 'tf|', 'mp|', 'mv|',
  ]);
  assert.ok(channels.some((channel) => channel.key === 'mr|doujin' && channel.title === '分類：同人'));
  const keys = Array.from(channels, (channel) => channel.key);
  assert.equal(new Set(keys).size, keys.length, 'channel keys must be unique');
});

test('the ranking channels request their own order tokens', async () => {
  const source = extension();
  const paths = [];
  source.beginOperation();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn' });
  source.apiOn = async (host, path) => {
    paths.push(path);
    return { content: [] };
  };
  await source.latest(1, 'mv_w|');
  await source.latest(1, 'mv_m|');
  await source.latest(1, 'mr|');
  assert.match(paths[0], /o=mv_w/);
  assert.match(paths[1], /o=mv_m/);
  assert.match(paths[2], /o=mr/);
});

test('latest builds the filter request from the channel key', async () => {
  const source = extension();
  const requested = [];
  source.request = async (url) => {
    requested.push(url);
    return JSON.stringify({ code: 200, data: { content: [{ id: '1', name: 'x' }] } });
  };
  source.context = async () => ({ host: 'h', cdn: 'https://cdn' });
  source.apiOn = async (host, path) => {
    requested.push(path);
    return { content: [{ id: '1', name: 'x' }] };
  };

  await source.latest(1, 'tf|');
  await source.latest(2, 'mr|doujin');
  await source.latest(1, 'bogus|nope');

  const paths = requested.filter((value) => value.startsWith('/categories/filter'));
  assert.match(paths[0], /o=tf/);
  assert.doesNotMatch(paths[0], /&c=/);
  assert.match(paths[1], /o=mr/);
  assert.match(paths[1], /&c=doujin/);
  assert.match(paths[1], /page=2/);
  // an unknown key falls back to the default order with no category
  assert.match(paths[2], /o=mr/);
  assert.doesNotMatch(paths[2], /&c=/);
});

// ---------- parsing ----------

test('series items are read as chapters, sorted by their sort field', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn' });
  source.apiOn = async () => ({
    id: '100',
    name: '示例作品',
    author: ['作者甲', '作者乙'],
    description: '簡介',
    tags: ['純愛', '校園'],
    series: [
      { id: '200', name: '', sort: '2' },
      { id: '100', name: '', sort: '1' },
      { id: '300', name: '番外', sort: '3' },
    ],
  });
  const detail = await source.detail('/album/100');
  assert.equal(detail.title, '示例作品');
  assert.equal(detail.cover, 'https://cdn/media/albums/100_3x4.jpg');
  assert.match(detail.desc, /簡介/);
  assert.match(detail.desc, /純愛/);
  assert.deepEqual(Array.from(detail.authors, (author) => author.name), ['作者甲', '作者乙']);
  const chapters = detail.episodes[0].urls;
  assert.equal(chapters.length, 3);
  // sorted by sort: 100 -> 200 -> 300
  assert.deepEqual(Array.from(chapters, (chapter) => chapter.url), ['/photo/100', '/photo/200', '/photo/300']);
  assert.equal(chapters[2].name, '番外');
});

test('a work with no series becomes a single chapter', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn' });
  source.apiOn = async () => ({ id: '100', name: '單章作品', series: [] });
  const detail = await source.detail('/album/100');
  assert.equal(detail.episodes[0].urls.length, 1);
  assert.equal(detail.episodes[0].urls[0].url, '/photo/100');
});

test('watch builds image urls from the cdn and the chapter id', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.apiOn = async () => ({ id: '200', images: ['00001.webp', '00002.jpg', 'bad name.png'] });
  const result = await source.watch('/photo/200');
  assert.equal(result.urls.length, 2);
  assert.equal(result.urls[0], 'https://cdn.example/media/photos/200/00001.webp#fusion-jmcomic=200');
  assert.equal(result.urls[1], 'https://cdn.example/media/photos/200/00002.jpg#fusion-jmcomic=200');
});

test('watch reports a chapter without images', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.apiOn = async () => ({ id: '200', images: [] });
  await assert.rejects(source.watch('/photo/200'), /没有可读取的图片/);
});

test('an empty image list moves to the next mirror', async () => {
  const source = extension();
  // measured: one mirror answers a valid envelope with no images at all
  const order = ['empty.example', 'good.example'];
  const asked = [];
  source.context = async (exclude) => {
    const host = exclude ? order[order.indexOf(exclude) + 1] || order[0] : order[0];
    return { host, cdn: 'https://cdn.' + host, config: '|3', time: Date.now() };
  };
  source.api = async (path) => {
    const host = source._context ? source._context.host : order[0];
    return { data: { id: '200', images: host === 'empty.example' ? [] : ['00001.webp', '00002.webp'] }, ctx: source._context };
  };
  const originalContext = source.context;
  source.context = async (exclude) => {
    const ctx = await originalContext(exclude);
    asked.push(ctx.host);
    source._context = ctx;
    return ctx;
  };
  const result = await source.watch('/photo/200');
  assert.equal(result.urls.length, 2);
  assert.equal(result.urls[0], 'https://cdn.good.example/media/photos/200/00001.webp#fusion-jmcomic=200');
  assert.deepEqual(asked.slice(0, 2), ['empty.example', 'good.example']);
});

test('a paywalled chapter is reported as such', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.api = async (path) => {
    if (path.startsWith('/chapter')) return { data: { id: '200', series_id: '100', images: [] } };
    return { data: { id: '100', price: 500, purchased: 0 } };
  };
  await assert.rejects(source.watch('/photo/200'), /需要购买后才能阅读/);
});

// ---------- bounded work (the app freezes if these loops are unbounded) ----------

test('one operation cannot spend more calls than its budget', async () => {
  const source = extension();
  let calls = 0;
  source.apiOnce = async () => { calls += 1; throw new Error('HTTP 500'); };
  source.beginOperation();
  // each attempt costs one call; after the budget is gone the next one refuses
  let stopped = false;
  for (let i = 0; i < 50; i += 1) {
    try {
      await source.apiOn('h', '/album?id=1');
    } catch (error) {
      if (/请求次数超过本次操作上限/.test(String(error.message))) { stopped = true; break; }
    }
  }
  assert.equal(stopped, true, 'the budget must eventually refuse the call');
  assert.ok(calls <= 8, 'calls must stay within the budget, got ' + calls);
});

test('a fresh operation gets its own budget', async () => {
  const source = extension();
  source.apiOnce = async () => ({ ok: true });
  source.beginOperation();
  for (let i = 0; i < 6; i += 1) await source.apiOn('h', '/album?id=1');
  // a new operation must not inherit the spent budget
  source.beginOperation();
  const result = await source.apiOn('h', '/album?id=1');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: true });
});

test('a mirror that returns no images is remembered, not retried every chapter', async () => {
  const source = extension();
  const asked = [];
  let host = 'empty.example';
  source.context = async (exclude) => {
    if (!exclude) host = 'empty.example';
    else host = 'good.example';
    return { host, cdn: 'https://cdn.' + host, config: '|3', time: Date.now() };
  };
  source.api = async () => {
    asked.push(host);
    return { data: { id: '200', images: host === 'good.example' ? ['00001.webp'] : [] } };
  };

  // first read rotates to the working mirror
  const first = await source.watch('/photo/200');
  assert.equal(first.urls.length, 1);
  assert.ok(source.state().emptyImageHosts.has('empty.example'));

  // the second read must not ask the empty mirror again
  const before = asked.filter((value) => value === 'empty.example').length;
  await source.watch('/photo/201');
  const after = asked.filter((value) => value === 'empty.example').length;
  assert.equal(after, before, 'the empty mirror must not be retried');
});

test('detail caps the chapter list so a huge work cannot stall the list', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.apiOn = async () => ({
    id: '100',
    name: '超長作品',
    series: Array.from({ length: 2600 }, (_, index) => ({ id: String(index + 1), name: '', sort: String(index + 1) })),
  });
  const detail = await source.detail('/album/100');
  assert.ok(detail.episodes[0].urls.length <= 2000, 'got ' + detail.episodes[0].urls.length);
  // the newest entries are the ones kept
  const last = detail.episodes[0].urls[detail.episodes[0].urls.length - 1];
  assert.equal(last.url, '/photo/2600');
});

test('the aes lookup tables match the reference multiply', () => {
  // 9, 11, 13 and 14 are the only multipliers InvMixColumns needs; a wrong table
  // would break every decrypt, so a few round trips stand in for the table itself
  const source = extension();
  const key = crypto.createHash('md5').update('table-check').digest('hex');
  for (let round = 0; round < 4; round += 1) {
    const plain = 'x'.repeat(round * 33) + 'table ' + round;
    const cipher = crypto.createCipheriv('aes-256-ecb', Buffer.from(key, 'utf8'), null);
    const encrypted = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
    assert.equal(source.aesEcbDecrypt(encrypted.toString('base64'), key), plain, 'round ' + round);
  }
});

test('work and chapter urls are parsed and foreign hosts refused', () => {
  const source = extension();
  assert.equal(source.id('/album/123', 'album'), '123');
  assert.equal(source.id('/photo/456', 'photo'), '456');
  assert.equal(source.id('789', 'album'), '789');
  assert.throws(() => source.id('/album/abc', 'album'), /无效/);
  assert.throws(() => source.id('', 'album'), /无效/);
});

// ---------- comments ----------

test('comments read the work thread and strip its html', async () => {
  const source = extension();
  const paths = [];
  source.beginOperation();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.apiOn = async (host, path) => {
    paths.push(path);
    return {
      total: 25,
      list: [
        { CID: '900', nickname: '\u7532', username: 'a', addtime: 'Dec 08, 2026', likes: '3',
          parent_CID: '0', content: "<div style='x'>\u9084\u5187\u5b8c\u7d50\u55ce</div>" },
        { CID: '901', nickname: '', username: 'b', addtime: 'Dec 07, 2026', likes: '0',
          parent_CID: '0', content: '<div>\u7b2c\u4e00\u884c<br>\u7b2c\u4e8c\u884c</div>' },
      ],
    };
  };

  const result = await source.comments('/album/1114751', '', 1, null);
  assert.equal(result.total, 25);
  assert.equal(result.hasMore, true);
  assert.equal(result.comments.length, 2);
  assert.equal(result.comments[0].text, '\u9084\u5187\u5b8c\u7d50\u55ce');
  assert.equal(result.comments[1].text, '\u7b2c\u4e00\u884c\n\u7b2c\u4e8c\u884c');
  assert.equal(result.comments[0].username, '\u7532');
  assert.equal(result.comments[1].username, 'b');
  assert.equal(result.comments[0].liked, 3);
  assert.match(paths[0], /\/forum\?mode=manhua&aid=1114751&page=1/);
});

test('comments page through and stop at the end', async () => {
  const source = extension();
  const asked = [];
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.apiOn = async (host, path) => {
    asked.push(path);
    const page = Number((path.match(/page=(\d+)/) || [])[1]);
    const list = Array.from({ length: 10 }, (_, index) => ({
      CID: String(page * 100 + index), nickname: 'n', addtime: '', parent_CID: '0', content: 'x',
    }));
    return { total: 15, list: page === 2 ? list.slice(0, 5) : list };
  };
  const second = await source.comments('/album/1', '', 2, null);
  assert.match(asked[0], /page=2/);
  // 2 pages * 10 = 20 >= 15, so nothing more
  assert.equal(second.hasMore, false);
});

test('a nested comment request does not hit the network', async () => {
  const source = extension();
  source.context = async () => { throw new Error('should not be called'); };
  const result = await source.comments('/album/1', '', 1, '42');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { comments: [], total: 0, hasMore: false });
});

test('a comment carrying an image keeps its url', async () => {
  const source = extension();
  source.context = async () => ({ host: 'h', cdn: 'https://cdn.example' });
  source.apiOn = async () => ({
    total: 1,
    list: [{ CID: '1', nickname: 'n', addtime: '', parent_CID: '0',
      content: '<div>\u770b\u8fd9\u4e2a<img src="https://cdn.example/a.jpg">\u56fe</div>' }],
  });
  const result = await source.comments('/album/1', '', 1, null);
  assert.deepEqual(Array.from(result.comments[0].images), ['https://cdn.example/a.jpg']);
  assert.equal(result.comments[0].text, '\u770b\u8fd9\u4e2a\u56fe');
});

test('comment urls reject a non numeric work id', async () => {
  const source = extension();
  await assert.rejects(source.comments('/album/abc', '', 1, null), /\u65e0\u6548/);
});

test('an invalid comment page is refused', async () => {
  const source = extension();
  await assert.rejects(source.comments('/album/1', '', 0, null), /\u65e0\u6548/);
});
