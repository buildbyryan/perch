// 后台的标签页分组同步(src/groups.js):用假的 chrome 跑,看它对标签栏动了什么、记了什么。
// 真浏览器里的表现另外测
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HAD_SPACES, RESTORE } from '../src/protocol.js';

const acts = []; // 对标签栏做过的改动
const on = () => ({ addListener: () => {} });
const ev = new Proxy({}, { get: (o, k) => (o[k] ??= on()) });
const store = { local: {}, session: {} };
const area = (name) => ({
  get: async (k) => (k === null ? { ...store[name] } : { [k]: store[name][k] }),
  set: async (o) => void Object.assign(store[name], o),
  remove: async (ks) => void [ks].flat().forEach((k) => delete store[name][k]),
});
let tabs = [];
let groups = [];
let refuse = false; // Chrome 不让改(用户正按着标签页拖)
const act = (name, run) => async (...a) => {
  acts.push(name);
  if (refuse) throw new Error('Tabs cannot be edited right now');
  return run(...a);
};
globalThis.chrome = {
  storage: { local: area('local'), session: area('session'), onChanged: on() },
  runtime: { onMessage: on() },
  windows: { getAll: async () => [...new Set(tabs.map((t) => t.windowId))].map((id) => ({ id })) },
  tabs: new Proxy({
    query: async ({ windowId }) => tabs.filter((t) => t.windowId === windowId),
    move: act('move', async () => {}),
    group: act('group', async () => 99),
    ungroup: act('ungroup', async (ids) => ids.forEach((id) => (tabs.find((t) => t.id === id).groupId = -1))),
  }, { get: (o, k) => o[k] ?? ev[k] }),
  tabGroups: new Proxy({
    query: async ({ windowId }) => groups.filter((g) => windowId == null || g.windowId === windowId),
    get: async (id) => groups.find((g) => g.id === id),
    update: act('update', async (id, o) => Object.assign(groups.find((g) => g.id === id), o)),
  }, { get: (o, k) => o[k] ?? ev[k] }),
};
const { disownGroups, ownGroups, startGroupSync } = await import('../src/groups.js');

// 跑一遍同步,返回这一遍对标签栏做的改动
async function sync() {
  acts.length = 0;
  let done;
  const ran = new Promise((r) => (done = r));
  startGroupSync((fn) => fn().then(done, done));
  assert.equal(await ran, undefined);
  return [...acts];
}
const space = (id, name) => ({ id, name, color: '#6b7cff', pinned: [] });
const tab = (id, groupId = -1, windowId = 1) => ({ id, groupId, windowId, pinned: false, url: `https://example.com/${id}` });
const scene = (spaces, t, g, session = {}) => {
  store.local = { state: { spaces, favorites: [], activeSpaceId: spaces[0].id } };
  store.session = session;
  tabs = t;
  groups = g.map(([id, title, collapsed = false, windowId = 1]) => ({ id, title, color: 'green', collapsed, windowId }));
};

test('只有一个空间:标签栏一概不碰,归属和空间的分组照记,别人的分组不认', async () => {
  scene([space('a', '个人')], [tab(1), tab(2, 7), tab(3, 8), tab(4), tab(5, -1, 2)], [[7, '个人', true], [8, '调研']]);
  assert.deepEqual(await sync(), []);
  assert.deepEqual(store.session, { 'g:7': 'a', 't:1': 'a', 't:2': 'a', 't:4': 'a', 't:5': 'a' });
  // 分组被取消、名字改过:还是不碰
  tabs[1].groupId = -1;
  store.local.state.spaces[0].name = '改过的';
  assert.deepEqual(await sync(), []);
});

test('从两个空间变回一个:每个窗口都收尾,只做一次;Chrome 不让改时下次再来', async () => {
  scene([space('a', '个人'), space('b', '第二个')], [tab(1, 7), tab(2, 8), tab(3, 9), tab(4, 6, 2), tab(5, 5, 2)], [[7, '个人'], [8, '第二个', true], [9, '调研', true], [6, '个人', false, 2], [5, '第二个', true, 2]], { 't:1': 'a', 't:2': 'b', 't:4': 'a', 't:5': 'b', 'o:7': 1, 'o:8': 1, 'o:6': 1, 'o:5': 1 });
  await sync();
  assert.equal(store.session[HAD_SPACES], 1);
  // 删掉空间:那个空间的标签页归属已经清掉;留下的空间的分组折叠着
  store.local.state = { spaces: [space('a', '个人')], favorites: [], activeSpaceId: 'a' };
  delete store.session['t:2'];
  for (const g of groups) if (g.title === '个人') g.collapsed = true;
  refuse = true;
  await sync();
  refuse = false;
  assert.equal(store.session[HAD_SPACES], 1, '没做成,标记还在');
  assert.deepEqual((await sync()).sort(), ['ungroup', 'ungroup', 'update', 'update']);
  assert.deepEqual(tabs.map((t) => t.groupId), [7, -1, 9, 6, -1]);
  assert.deepEqual(groups.map((g) => [g.title, g.collapsed]).filter(([t]) => t !== '第二个'), [['个人', false], ['调研', true], ['个人', false]]);
  assert.equal(store.session['t:2'], 'a');
  assert.equal(HAD_SPACES in store.session, false);
  // 之后用户自己折叠、空间改名改色:不动
  groups[0].collapsed = true;
  Object.assign(store.local.state.spaces[0], { name: '又改了', color: '#e5687a' });
  assert.deepEqual(await sync(), []);
});

test('变回一个空间时,留下的分组名字、颜色改成空间现在的;同一个窗口里有几个就各自改,已经对的不调用', async () => {
  // 撤销从 Arc 导入:空间名改回“个人”,分组还是导入时的名字和颜色
  scene([space('a', '个人')], [tab(1, 7), tab(2, 8), tab(3, 9), tab(4, 6, 2)], [[7, 'Work'], [8, 'Work', true], [9, '调研', true], [6, '个人', false, 2]], { 'g:7': 'a', 'g:8': 'a', 'g:6': 'a', 'o:7': 1, 'o:8': 1, 'o:6': 1, [HAD_SPACES]: 1 });
  groups[3].color = 'blue';
  assert.deepEqual(await sync(), ['update', 'update']);
  assert.deepEqual(groups.map((g) => [g.title, g.color, g.collapsed]), [['个人', 'blue', false], ['个人', 'blue', false], ['调研', 'green', true], ['个人', 'blue', false]]);
  assert.deepEqual(tabs.map((t) => t.groupId), [7, 8, 9, 6]);
  assert.equal(HAD_SPACES in store.session, false);
});

// 恢复窗口早就过了
const settled = { [RESTORE]: { boot: 0, tabs: [], claimed: {} } };

test('没确认是自己建的分组:变回一个空间时不动;空间没了先当成用户的,记录留着,空间撤销回来照常认', async () => {
  scene([space('a', '个人')], [tab(1, 7), tab(2, 8), tab(3, 9)], [[7, '个人', true], [8, '旧的', true], [9, '个人', true]], { 'g:7': 'a', 'o:7': 0, 'g:8': 'gone', 'o:8': 0, 'g:9': '', [HAD_SPACES]: 1, ...settled });
  assert.deepEqual(await sync(), []);
  assert.deepEqual([7, 8, 9].map((id) => store.session[`g:${id}`]), ['a', 'gone', '']);
  assert.equal(HAD_SPACES in store.session, false);
  // 改成和空间同名也不改判,里面的标签页也不归它管
  groups[1].title = '个人';
  assert.deepEqual(await sync(), []);
  assert.equal(store.session['g:8'], 'gone');
  assert.equal('t:2' in store.session, false);
  store.local.state.spaces.push(space('gone', '旧的'));
  await sync();
  assert.equal(store.session['t:2'], 'gone');
});

test('还在等标签页恢复时不下“用户的分组”的结论,过了再下', async () => {
  const waiting = { [RESTORE]: { boot: Date.now(), tabs: [{ u: 'https://example.com/9' }], claimed: {} } };
  scene([space('a', '个人')], [tab(1, 8)], [[8, '调研']], waiting);
  await sync();
  assert.equal('g:8' in store.session, false);
  Object.assign(store.session, settled);
  await sync();
  assert.equal(store.session['g:8'], '');
});

test('重启后按快照接回“分组是谁的”:盖掉先前的结论,自己这次新建的不动,每个标签页只算第一次进的分组', async () => {
  const entry = (g, o) => ({ u: 'x', g, o, n: '个人', c: 'green' });
  scene([space('a', '个人')], [tab(1, 7), tab(2, 8), tab(3, 9)], [[7, '个人'], [8, '个人'], [9, '个人']], { 'g:7': '', 'g:8': 'a', 'g:9': 'a', 'o:9': 1 });
  const r = { old: false, tabs: [entry('a', 1), entry(''), entry('')], claimed: { 0: 1, 1: 2, 2: 3 } };
  assert.deepEqual(await ownGroups(r, tabs, store.local.state.spaces), { 'g:7': 'a', 'o:7': 1, 'g:8': '', 'o:8': 0 });
  // 后来用户把 1 挪进自己新建的分组:不拿它原来的说法算
  tabs[0].groupId = 10;
  groups.push({ id: 10, title: '个人', color: 'blue', windowId: 1 });
  assert.equal(await ownGroups(r, tabs, store.local.state.spaces), null);
});

test('重启后分组的名字还没到:先不下结论、同步也不碰,名字到了再认', async () => {
  const r = { boot: Date.now(), old: false, tabs: [{ u: 'x', g: 'a', o: 1, n: '个人', c: 'green' }], claimed: { 0: 1 } };
  scene([space('a', '个人'), space('b', '第二个')], [tab(1, 7)], [[7, '']], { 't:1': 'a' });
  assert.deepEqual(await ownGroups(r, tabs, store.local.state.spaces), {});
  store.session[RESTORE] = r;
  assert.deepEqual(await sync(), []);
  assert.equal('g:7' in store.session, false);
  groups[0].title = '个人';
  assert.deepEqual(await ownGroups(r, tabs, store.local.state.spaces), { 'g:7': 'a', 'o:7': 1 });
  assert.equal(await ownGroups(r, tabs, store.local.state.spaces), null);
});

test('第一次装上(没有快照):和空间同名的分组也是用户的,先记再同步、先同步再记都一样;自己刚建的除外', async () => {
  const setup = () => scene([space('a', '个人')], [tab(1, 7), tab(2, 9)], [[7, '个人', true], [9, '个人']], { 'g:9': 'a', 'o:9': 1 });
  for (const first of ['记', '同步']) {
    setup();
    if (first === '同步') await sync();
    await disownGroups();
    Object.assign(store.session, settled, { [HAD_SPACES]: 1 });
    assert.deepEqual(await sync(), ['update'], '只改自己建的那个');
    assert.equal(store.session['g:7'], '', `先${first}`);
    assert.equal(store.session['g:9'], 'a');
    assert.deepEqual([groups[0].color, groups[0].collapsed], ['green', true]);
  }
});

test('恢复窗口里删空间、撤销:没下结论的分组不动,认得出是自己建的照常解散', async () => {
  const waiting = { [RESTORE]: { boot: Date.now(), tabs: [{ u: 'https://example.com/9' }], claimed: {} } };
  scene([space('a', '个人')], [tab(1, 7), tab(2, 8), tab(3, 9)], [[7, '个人'], [8, '第二个'], [9, '调研', true]], { 'g:7': 'a', 'o:7': 1, 'g:8': 'gone', 'o:8': 1, [HAD_SPACES]: 1, ...waiting });
  await sync();
  assert.deepEqual(tabs.map((t) => t.groupId), [7, -1, 9]);
  assert.deepEqual([groups[2].title, groups[2].color, groups[2].collapsed], ['调研', 'green', true]);
  assert.equal('g:9' in store.session, false);
});
