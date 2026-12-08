// ==MiruExtension==
// @name         Novelia 轻小说
// @version      v1.0.0
// @author       FusionReader
// @lang         zh-CN
// @license      MIT
// @package      novelia
// @type         fikushon
// @icon         https://n.novelia.cc/favicon.ico
// @webSite      https://n.novelia.cc
// @nsfw         false
// ==/MiruExtension==

const WEB_PROVIDERS = 'syosetu,kakuyomu,hameln';
const WEB_PATH = /^\/novel\/[a-z0-9-]+\/[^/?#]+$/i;
const CHAPTER_PATH = /^\/novel\/[a-z0-9-]+\/[^/?#]+\/chapter\/[^/?#]+$/i;
const CHINESE_TRANSLATIONS = ['sakuraParagraphs', 'gptParagraphs', 'youdaoParagraphs', 'baiduParagraphs'];

export default class extends Extension {
  channels() {
    return [{ title: '最近更新', key: 'recent' }, { title: '人气小说', key: 'popular' }];
  }

  async api(path) {
    const result = await this.request('/api' + path, { headers: { Accept: 'application/json' } });
    const data = typeof result === 'string' ? JSON.parse(result) : result;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Novelia 未返回有效数据。');
    return data;
  }

  async list(page, query, sort) {
    const number = Number(page ?? 1);
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('无效的页码。');
    const data = await this.api(`/novel?page=${number - 1}&pageSize=20&provider=${WEB_PROVIDERS}` +
      `&level=1&sort=${sort}&query=${encodeURIComponent(query)}`);
    if (!Array.isArray(data.items)) throw new Error('Novelia 未返回小说列表。');
    return data.items.flatMap((book) => {
      const title = book.titleZh || book.titleJp;
      if (!title || !book.providerId || !book.novelId) return [];
      return [{ title, url: `/novel/${encodeURIComponent(book.providerId)}/${encodeURIComponent(book.novelId)}`,
        cover: '', update: book.type || '' }];
    });
  }

  async latest(page, channel) {
    return this.list(page, '', channel === 'popular' ? 1 : 0);
  }

  async search(keyword, page) {
    const query = String(keyword ?? '').trim();
    if (!query) return [];
    return this.list(page, query, 2);
  }

  pathOf(url, shape) {
    const path = String(url ?? '').trim().replace(/^https:\/\/n\.novelia\.cc(?=\/)/i, '');
    if (!shape.test(path) || path.split('/').some(segment => /^(?:\.|%2e){1,2}$/i.test(segment))) {
      throw new Error('Novelia 小说或章节地址无效。');
    }
    return path;
  }

  async detail(url) {
    const path = this.pathOf(url, WEB_PATH);
    const novel = await this.api(path);
    if (!Array.isArray(novel.toc)) throw new Error('Novelia 未返回小说目录。');

    const episodes = [];
    const seen = new Set();
    let volume = { title: '正文', urls: [] };
    for (const entry of novel.toc) {
      const title = entry.titleZh || entry.titleJp || '';
      if (entry.chapterId == null || entry.chapterId === '') {
        if (volume.urls.length) episodes.push(volume);
        volume = { title: title || '正文', urls: [] };
        continue;
      }
      const id = String(entry.chapterId);
      if (seen.has(id)) continue;
      seen.add(id);
      volume.urls.push({ name: title || `第 ${seen.size} 章`, url: `${path}/chapter/${encodeURIComponent(id)}` });
    }
    if (volume.urls.length) episodes.push(volume);

    return {
      title: novel.titleZh || novel.titleJp,
      desc: novel.introductionZh || novel.introductionJp || '',
      cover: '',
      authors: (novel.authors || []).filter(author => author.name).map(author => ({ name: author.name })),
      episodes,
    };
  }

  async watch(url) {
    const chapter = await this.api(this.pathOf(url, CHAPTER_PATH));
    for (const key of CHINESE_TRANSLATIONS) {
      const translated = chapter[key];
      if (!Array.isArray(translated)) continue;
      const content = translated.filter(paragraph => typeof paragraph === 'string' && paragraph.trim());
      if (content.length) return { subtitle: chapter.titleZh || chapter.titleJp || '', content };
    }
    throw new Error('这一章暂时没有可读的中文译文。');
  }
}
