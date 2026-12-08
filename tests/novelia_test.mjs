import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../sources/novelia.js', import.meta.url), 'utf8');
const work = '/novel/syosetu/n1234ab';
const chapter = `${work}/chapter/1`;

function load(request) {
  const context = vm.createContext({ Extension: class { } });
  vm.runInContext(script.replace('export default class', 'globalThis.Source = class'), context);
  const source = vm.runInContext('new Source()', context);
  source.request = request;
  return source;
}

test('discover and search use the public general-audience filters and zero-based pages', async () => {
  const paths = [];
  const source = load(async (path) => {
    paths.push(new URL(path, 'https://n.novelia.cc'));
    return { items: [{ providerId: 'syosetu', novelId: 'n1234ab', titleZh: '中文标题', titleJp: '原題' }] };
  });
  assert.equal((await source.latest(1, 'recent'))[0].title, '中文标题');
  assert.equal((await source.latest(2, 'popular'))[0].url, work);
  await source.search('  勇者 & 龙  ', 3);
  assert.deepEqual(paths.map(path => path.searchParams.get('page')), ['0', '1', '2']);
  assert.deepEqual(paths.map(path => path.searchParams.get('sort')), ['0', '1', '2']);
  assert.ok(paths.every(path => path.pathname === '/api/novel' && path.searchParams.get('level') === '1'));
  assert.ok(paths.every(path => path.searchParams.get('provider').includes('syosetu')));
  assert.equal(paths[2].searchParams.get('query'), '勇者 & 龙');
});

test('detail keeps Chinese volume headings and chapter order without duplicate chapters', async () => {
  const source = load(async (path) => {
    assert.equal(path, '/api' + work);
    return JSON.stringify({ titleZh: '书名', introductionZh: '简介', authors: [{ name: '作者' }], toc: [
      { titleZh: '卷一' }, { chapterId: '1', titleZh: '第一章' }, { chapterId: '1', titleZh: '重复' },
      { titleZh: '卷二' }, { chapterId: '3', titleJp: '第三話' },
    ] });
  });
  const detail = await source.detail(`https://n.novelia.cc${work}`);
  assert.equal(detail.title, '书名');
  assert.deepEqual(Array.from(detail.episodes, volume => volume.title), ['卷一', '卷二']);
  assert.deepEqual(Array.from(detail.episodes.flatMap(volume => volume.urls), row => row.url), [chapter, `${work}/chapter/3`]);
});

test('reading uses one Chinese translation and falls back to the next Chinese engine', async () => {
  let payload = { titleZh: '第一章', paragraphs: ['日本語'], sakuraParagraphs: ['樱花译文'], gptParagraphs: ['GPT 译文'] };
  const source = load(async (path) => { assert.equal(path, '/api' + chapter); return payload; });
  let watch = await source.watch(chapter);
  assert.equal(watch.subtitle, '第一章');
  assert.deepEqual(Array.from(watch.content), ['樱花译文']);
  payload = { ...payload, sakuraParagraphs: ['', '  '] };
  watch = await source.watch(chapter);
  assert.deepEqual(Array.from(watch.content), ['GPT 译文']);
  payload = { paragraphs: ['日本語'] };
  await assert.rejects(source.watch(chapter), /没有可读的中文译文/);
});

test('foreign or malformed chapter links do not generate requests', async () => {
  const source = load(async () => { assert.fail('invalid link reached network'); });
  await assert.rejects(source.watch('https://other.example' + chapter), /地址无效/);
  await assert.rejects(source.watch(work + '/chapter/%2E%2e'), /地址无效/);
  assert.equal((await source.search('    ', 1)).length, 0);
});
