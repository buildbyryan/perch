// 自动归档(src/archive.js):用假的 chrome 跑一遍,看关掉了哪些。真浏览器里的表现另外测
import assert from 'node:assert/strict';
import { test } from 'node:test';

const HOUR = 3600000;
const now = Date.now();
const store = {
  local: { archiveAfter: 12, archiveSince: now - 48 * HOUR, state: { spaces: [{ id: 'a', name: '个人', pinned: [] }], favorites: [], activeSpaceId: 'a' } },
  session: { _archiveGrace: 0, 'g:7': 'a', 'o:7': 1, 'g:8': '', 'g:10': 'a', 'o:10': 0, 'g:11': 'gone', 'o:11': 1, 'g:12': 'gone', 'o:12': 0, 'l:5': 1, 't:5': 'a' },
};
const area = (name) => ({
  get: async (k) => (k === null ? { ...store[name] } : Object.fromEntries([k].flat().filter((x) => x in store[name]).map((x) => [x, store[name][x]]))),
  set: async (o) => void Object.assign(store[name], o),
  remove: async () => {},
});
let closed = [];
globalThis.chrome = {
  storage: { local: area('local'), session: area('session') },
  runtime: { sendMessage: async () => {} },
  tabs: {
    query: async () => [7, 8, 9, 10, -1, 11, 12].map((groupId, i) => ({ id: i + 1, groupId, windowId: 1, url: `https://example.com/${i + 1}`, title: 't', lastAccessed: now - 24 * HOUR })),
    remove: async (ids) => void (closed = ids),
  },
};
const { reopenArchive, sweep } = await import('../src/archive.js');

test('用户的分组(g: 是空字符串)、还没下结论的分组(没有 g:)里的不关;空间的分组、没有分组的照常关;空间没了的,只有后台建的才关', async () => {
  await sweep();
  assert.deepEqual(closed, [1, 4, 5, 6]);
});

test('从分组里拿出来过的:归档记录带着标记,撤销时先记标记', async () => {
  const { archive } = store.local;
  assert.deepEqual(archive.map((a) => a.loose), [undefined, undefined, 1, undefined]);
  const acts = [];
  chrome.tabs.create = async ({ url }) => ({ id: 100 + +url.split('/').at(-1) });
  chrome.storage.session.set = async (o) => void acts.push(o);
  assert.deepEqual((await reopenArchive(archive[0].at, 1)).map((o) => o.tabId), [101, 104, 105, 106]);
  assert.deepEqual(acts, [{ 'l:105': 1 }]);
});
