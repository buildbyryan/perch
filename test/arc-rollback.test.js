import assert from 'node:assert/strict';
import { test } from 'node:test';

// 只用内存存储，意外写入、访问标签页或关闭网页都会让测试失败。
let local;
const toast = { style: {}, classList: { toggle() {} }, matches: () => false, replaceChildren(el) { this.text = el.text; } };
globalThis.document = {
  addEventListener() {},
  querySelector: () => toast,
  createElement: () => ({ addEventListener() {}, setAttribute() {}, append(text) { this.text = text; } }),
};
globalThis.window = {};
globalThis.chrome = {
  storage: { local: { get: async () => structuredClone(local ?? {}) }, onChanged: { addListener() {} } },
  sessions: { getRecentlyClosed: async () => [] },
};
const { checkArcRollback, BACKUP_KEY } = await import('../src/arcmove.js');
const { pushUndo, undo } = await import('../src/ui.js');
const { t } = await import('../src/i18n.js');

const backup = { spaces: [{ id: 'a', name: 'Home', pinned: [] }], favorites: [], activeSpaceId: 'a' };
const applied = {
  spaces: [backup.spaces[0], { id: 'b', pinned: [{ folder: true, name: 'Folder', items: [], open: true }] }],
  favorites: [{ id: 'f', url: 'https://example.com', title: 'Page' }],
  activeSpaceId: 'a',
};
function reset() {
  local = { state: structuredClone(applied), [BACKUP_KEY]: structuredClone(backup) };
  return local.state;
}

test('Arc 立即撤销、切换空间、折叠和网页标题自动更新都不打扰', async () => {
  const state = reset();
  const unexpected = () => assert.fail('不应要求额外确认');
  assert.ok((await checkArcRollback(unexpected, applied, backup)).state);
  state.activeSpaceId = 'b';
  state.spaces[0].pinsCollapsed = true;
  state.spaces[1].pinned[0].open = false;
  state.favorites[0].title = 'Updated by website';
  assert.deepEqual((await checkArcRollback(unexpected, applied, backup)).state, state);
});

test('Arc 撤销会覆盖后续编辑时先确认，取消后保持原样', async () => {
  for (const edit of [
    (s) => { s.spaces[0].noHistory = true; },
    (s) => { s.spaces[1].pinned[0].noHistory = true; },
    (s) => { s.spaces[0].name = 'Renamed'; },
    (s) => { s.favorites[0].alias = 'Alias'; },
    (s) => { s.favorites[0].named = true; },
    (s) => { s.spaces.reverse(); },
  ]) {
    edit(reset());
    const before = structuredClone(local);
    assert.equal(await checkArcRollback(() => false, applied, backup), null);
    assert.deepEqual(local, before);
    assert.deepEqual(await checkArcRollback(() => true, applied, backup), before);
  }
});

test('Arc 恢复与撤销都在确认后重读，其他窗口改了侧栏或备份时停止', async () => {
  for (const original of [undefined, applied]) {
    for (const key of ['state', BACKUP_KEY]) {
      reset().spaces[0].name = 'Changed';
      const result = await checkArcRollback(() => {
        local[key].spaces[0].noHistory = true;
        return true;
      }, original, backup);
      assert.equal(result, 'stale');
    }
  }
});

test('Arc 撤销请求并发时只问一次，取消不显示成功，不消耗撤销项', async (ctx) => {
  ctx.mock.method(globalThis, 'setTimeout', () => 0);
  reset().spaces[0].noHistory = true;
  let count = 0, commits = 0;
  const check = () => checkArcRollback(() => ++count > 1, applied, backup);
  pushUndo('Imported', () => commits++, {}, check);
  await Promise.all([undo(), undo()]);
  assert.equal(count, 1);
  assert.equal(commits, 0);
  assert.equal(toast.text, 'Imported');
  await Promise.all([undo(), undo()]);
  assert.equal(count, 2);
  assert.equal(commits, 1);
  assert.equal(toast.text, t('undone'));
});

test('欢迎页两次点击之间换了备份或改了隐私设置，旧确认不能继续', async () => {
  const { readArcSnapshot } = await import('../src/arcmove.js');
  for (const key of ['state', BACKUP_KEY]) {
    reset();
    const snapshot = readArcSnapshot();
    local[key].spaces[0].noHistory = true;
    assert.equal(await checkArcRollback(() => true, null, backup, snapshot), 'stale');
    assert.equal(local[key].spaces[0].noHistory, true);
  }
});

test('撤销恢复只放回仍在接收空间的标签页，保留后移到不记录历史空间、换窗口和已导航的标签页', async (ctx) => {
  const { tabsStillInPlace } = await import('../src/arcmove.js');
  const moved = [1, 2, 3, 4, 5, 6].map((id) => ({ id, windowId: 1, url: 'https://example.com/', from: 'c', spaceId: 'a' }));
  const tabs = structuredClone(moved);
  tabs[0].id = 11; // 休眠后换了编号
  tabs[2].windowId = 2;
  tabs[3].url += 'new';
  tabs[4].pendingUrl = 'https://example.org/';
  const session = { 't:11': 'a', 't:2': 'private', 't:3': 'a', 't:4': 'a', 't:5': 'a' };
  const original = chrome;
  ctx.after(() => { globalThis.chrome = original; });
  globalThis.chrome = { tabs: { query: async () => tabs }, storage: { session: { get: async () => session } } };
  const back = await tabsStillInPlace(moved, (id) => id === 1 ? 11 : id);
  assert.deepEqual(back.map(({ id, from }) => [id, from]), [[11, 'c']]);
});

test('撤销导入时保留已移走或导航的网页，未改动和首次加载重定向的网页正常关闭', async (ctx) => {
  const { moveArc, undoMove } = await import('../src/arcmove.js');
  const original = chrome;
  ctx.after(() => { globalThis.chrome = original; });
  const tabs = [], session = {}, closed = [];
  const db = { state: structuredClone(applied), devNoDiscard: true };
  const event = { addListener() {}, removeListener() {} };
  globalThis.chrome = {
    storage: {
      session: { get: async () => structuredClone(session), set: async (data) => Object.assign(session, data) },
      local: {
        get: async () => structuredClone(db),
        set: async (data) => {
          Object.assign(db, structuredClone(data));
          if (tabs.length) tabs[5].url += 'new'; // 还原侧栏期间发生导航
        },
        remove: async (key) => { delete db[key]; },
      },
    },
    tabs: {
      create: async ({ url, windowId }) => {
        const id = tabs.length;
        tabs.push({ id, windowId, url: id === 1 ? 'https://example.com/redirected' : url });
        return { id, windowId, pendingUrl: url };
      },
      get: async (id) => tabs[id],
      query: async () => structuredClone(tabs),
      remove: async (ids) => closed.push(...ids),
      onUpdated: event, onRemoved: event,
    },
    runtime: { sendMessage: async () => {} },
  };
  const today = Array.from({ length: 6 }, (_, id) => ({ url: 'https://example.com/' + id }));
  const done = await moveArc({ spaces: [{ name: 'C', pinned: [] }], favorites: [], today: [today] }, { windowId: 1, previewPristine: false });
  assert.deepEqual(done.opened, [0, 1, 2, 3, 4, 5]);
  session['t:2'] = 'b';
  tabs[3].windowId = 2;
  tabs[4].url += 'new';
  await undoMove(done);
  assert.deepEqual(closed, [0, 1]);
  assert.deepEqual(db.state, applied);
  assert.equal(BACKUP_KEY in db, false);
});
