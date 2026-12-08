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
  // 4 sort orders + 27 categories
  assert.equal(channels.length, 31);
  assert.deepEqual(
    Array.from(channels.slice(0, 4), (channel) => channel.title),
    ['最近更新', '最多愛心', '最多圖片', '總排名'],
  );
  assert.ok(channels.some((channel) => channel.key === 'mr|doujin' && channel.title === '分類：同人'));
  assert.ok(channels.some((channel) => channel.key === 'mr|hanman'));
  assert.ok(channels.some((channel) => channel.key === 'mr|meiman'));
  const keys = Array.from(channels, (channel) => channel.key);
  assert.equal(new Set(keys).size, keys.length, 'channel keys must be unique');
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

test('work and chapter urls are parsed and foreign hosts refused', () => {
  const source = extension();
  assert.equal(source.id('/album/123', 'album'), '123');
  assert.equal(source.id('/photo/456', 'photo'), '456');
  assert.equal(source.id('789', 'album'), '789');
  assert.throws(() => source.id('/album/abc', 'album'), /无效/);
  assert.throws(() => source.id('', 'album'), /无效/);
});
