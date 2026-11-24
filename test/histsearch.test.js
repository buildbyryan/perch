import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchHistory } from '../src/histsearch.js';

// 假的 chrome.history.search:按 Chrome 的样子按「词」匹配(这里简化成按空格切词、词的开头对上才算),text 为空时返回全部
const HISTORY = [
  { url: 'https://a.com/1', title: '路线图模板 2027', lastVisitTime: 300 },
  { url: 'https://a.com/2', title: '自驾 路线 和行李清单', lastVisitTime: 200 },
  { url: 'https://a.com/3', title: 'Roadmap template', lastVisitTime: 100 },
  { url: 'https://a.com/4', title: '周末阅读清单', lastVisitTime: 50 },
];
globalThis.chrome = {
  history: {
    search: async ({ text, maxResults }) =>
      HISTORY.filter((x) => !text || x.title.toLowerCase().split(' ').some((w) => w.startsWith(text.toLowerCase()))).slice(0, maxResults),
  },
};

test('searchHistory:中文搜索词也能找到包在长词里的标题,按最近访问排', async () => {
  const found = await searchHistory('路线', { startTime: 0, maxResults: 10 });
  assert.deepEqual(found.map((x) => x.url), ['https://a.com/1', 'https://a.com/2']);
});

test('searchHistory:不重复,条数不超过 maxResults', async () => {
  const found = await searchHistory('清单', { startTime: 0, maxResults: 1 });
  assert.deepEqual(found.map((x) => x.url), ['https://a.com/2']);
});

test('searchHistory:英文照 Chrome 自己的搜法,不另外找', async () => {
  assert.deepEqual((await searchHistory('road', { startTime: 0, maxResults: 10 })).map((x) => x.url), ['https://a.com/3']);
  assert.deepEqual((await searchHistory('map', { startTime: 0, maxResults: 10 })).map((x) => x.url), []);
});
