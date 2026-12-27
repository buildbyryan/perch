// 用户从分组里拿出来的标签页(src/groups.js):假的 chrome 会真的挪标签页、真的晚一点才报事件,
// 看后台分不分得清“用户拿的”和“自己排的时候拿的”。真浏览器里的表现另外测
import assert from 'node:assert/strict';
import { test } from 'node:test';

const event = () => {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fire: (...a) => setTimeout(() => fns.forEach((fn) => fn(...a)), 0) };
};
const events = () => new Proxy({}, { get: (o, k) => (k.startsWith('on') ? (o[k] ??= event()) : o[k]) });
const store = { local: {}, session: {} };
const onChanged = event();
const area = (name) => ({
  get: async (k) => structuredClone(k === null ? store[name] : Object.fromEntries([k].flat().filter((x) => x in store[name]).map((x) => [x, store[name][x]]))),
  set: async (o) => {
    Object.assign(store[name], structuredClone(o));
    onChanged.fire(Object.fromEntries(Object.keys(o).map((k) => [k, {}])), name);
  },
  remove: async (ks) => {
    const hit = [ks].flat().filter((k) => k in store[name]);
    for (const k of hit) delete store[name][k];
    if (hit.length) onChanged.fire(Object.fromEntries(hit.map((k) => [k, {}])), name);
  },
});
let tabs = []; // 一个窗口,按标签栏的先后
let groups = [];
let acts = [];
let refuseGroup = false; // 用户正按着标签页拖:分组失败,其他照做
let nextGroup = 100;
const find = (id) => tabs.find((t) => t.id === id);
const setGroup = (t, groupId) => {
  if (t.groupId === groupId) return;
  t.groupId = groupId;
  chrome.tabs.onUpdated.fire(t.id, { groupId }, { ...t });
  const empty = groups.filter((g) => !tabs.some((x) => x.groupId === g.id));
  groups = groups.filter((g) => !empty.includes(g));
  for (const g of empty) chrome.tabGroups.onRemoved.fire(g);
};
const tabsApi = events();
Object.assign(tabsApi, {
  query: async () => tabs.map((t, index) => ({ ...t, index })),
  get: async (id) => ({ ...find(id) }),
  update: async () => {},
  move: async (ids, { index }) => {
    acts.push(['move', ...ids]);
    const moving = ids.map(find);
    tabs = tabs.filter((t) => !ids.includes(t.id));
    tabs.splice(index, 0, ...moving);
    for (const t of moving) setGroup(t, -1); // 整块挪动会离开原来的分组
  },
  group: async ({ tabIds, groupId }) => {
    acts.push(['group', ...tabIds]);
    if (refuseGroup) throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
    if (groupId == null) groups.push({ id: (groupId = nextGroup++), title: '', color: 'grey', collapsed: false, windowId: 1 });
    for (const id of tabIds) setGroup(find(id), groupId);
    return groupId;
  },
  ungroup: async (ids) => {
    acts.push(['ungroup', ...[ids].flat()]);
    for (const id of [ids].flat()) setGroup(find(id), -1);
  },
});
const groupsApi = events();
Object.assign(groupsApi, {
  query: async () => structuredClone(groups),
  get: async (id) => structuredClone(groups.find((g) => g.id === id)),
  update: async (id, o) => void Object.assign(groups.find((g) => g.id === id), o),
});
const message = event();
globalThis.chrome = {
  storage: { local: area('local'), session: area('session'), onChanged },
  runtime: { onMessage: message },
  windows: { getAll: async () => [{ id: 1 }] },
  tabs: tabsApi,
  tabGroups: groupsApi,
};
const { ownGroups, startGroupSync } = await import('../src/groups.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => wait(700); // 同步攒 150 毫秒,加上事件再引起的一两次
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));
let base = 0;
// 每项用新的标签页编号:后台的内存记录是跨测试留着的
async function scene(names, { bOf = [], count = 2 } = {}) {
  base += 100;
  store.session = { _restore: { boot: 0, tabs: [], claimed: {} } };
  const spaces = ['个人', '第二个'].slice(0, count).map((name, i) => ({ id: 'ab'[i], name, color: '#6b7cff', pinned: [] }));
  store.local = { state: { spaces, favorites: [], activeSpaceId: 'a' } };
  groups = [];
  tabs = names.map((n) => ({ id: base + n, windowId: 1, groupId: -1, pinned: false, url: `https://example.com/${n}` }));
  for (const n of names) store.session[`t:${base + n}`] = bOf.includes(n) ? 'b' : 'a';
  chrome.tabs.onCreated.fire();
  await settle();
}
const marks = () => Object.keys(store.session).filter((k) => k.startsWith('l:')).map((k) => +k.slice(2) - base);
const strip = () => tabs.map((t) => `${t.id - base}${t.groupId === -1 ? '' : (groups.find((g) => g.id === t.groupId)?.title ?? '?')[0]}`).join(' ');
startGroupSync(serial);

test('排好以后没有误记;用户取消中间一个、两头两个:留在原处,再同步零动作', async () => {
  await scene([1, 2, 3, 4, 5], { bOf: [5] });
  assert.equal(strip(), '1个 2个 3个 4个 5第');
  assert.deepEqual(marks(), []);
  await chrome.tabs.ungroup([base + 1]);
  await chrome.tabs.ungroup([base + 4]);
  await settle();
  assert.deepEqual(marks(), [1, 4]);
  assert.equal(strip(), '1 2个 3个 4 5第');
  acts = [];
  chrome.tabs.onCreated.fire();
  await settle();
  assert.deepEqual(acts, []);
  assert.equal(store.session[`t:${base + 4}`], 'a', '仍在原来的空间');
});

test('拿出来以后又进了分组:标记删掉', async () => {
  await scene([1, 2, 3]);
  await chrome.tabs.ungroup([base + 3]);
  await settle();
  assert.deepEqual(marks(), [3]);
  await chrome.tabs.group({ tabIds: [base + 3], groupId: tabs[0].groupId });
  await settle();
  assert.deepEqual(marks(), []);
  assert.equal(strip(), '1个 2个 3个');
});

test('Chrome 不让分组(tabs.group 失败):不误记,下次照常放回去', async () => {
  refuseGroup = true;
  await scene([1, 2, 3]);
  // 已经在分组里的,因为归属变了要挪:拆得出来、放不进去
  refuseGroup = false;
  chrome.tabs.onCreated.fire();
  await settle();
  assert.equal(strip(), '1个 2个 3个');
  refuseGroup = true;
  await chrome.storage.session.set({ [`t:${base + 2}`]: 'b' });
  await settle();
  assert.equal(find(base + 2).groupId, -1, '前提:拆出来以后没能放进去');
  assert.deepEqual(marks(), []);
  refuseGroup = false;
  chrome.tabs.onCreated.fire();
  await settle();
  assert.equal(strip(), '1个 3个 2第');
  assert.deepEqual(marks(), []);
});

test('Chrome 固定、拖到别的窗口、撤销关闭期间:不算用户取消分组', async () => {
  await scene([1, 2, 3, 4]);
  Object.assign(find(base + 1), { pinned: true });
  setGroup(find(base + 1), -1);
  chrome.tabs.onDetached.fire(base + 2);
  setGroup(find(base + 2), -1);
  await settle();
  assert.deepEqual(marks(), []);
  message.fire({ restoring: 900 }, null, () => {});
  await wait(20);
  await chrome.tabs.ungroup([base + 4]);
  await settle();
  assert.deepEqual(marks(), []);
});

test('只有一个空间:照样记标记,标签栏不碰;以后建了第二个空间仍不放回去', async () => {
  await scene([1, 2, 3], { count: 1 });
  groups.push({ id: 7, title: '个人', color: 'blue', collapsed: false, windowId: 1 });
  for (const t of tabs) setGroup(t, 7);
  await settle();
  await chrome.tabs.ungroup([base + 2]);
  acts = [];
  await settle();
  assert.deepEqual(marks(), [2]);
  assert.deepEqual(acts, []);
  store.local.state.spaces.push({ id: 'b', name: '第二个', color: '#6b7cff', pinned: [] });
  chrome.tabs.onCreated.fire();
  await settle();
  assert.deepEqual(marks(), [2]);
  assert.equal(find(base + 2).groupId, -1);
  assert.equal(groups.length, 1);
});

test('重启时网址晚到:先被归到当前空间、放进了分组,快照对回来以后归属、没有分组都恢复,标记还在', async () => {
  await scene([1, 2, 3], { bOf: [3] });
  assert.equal(strip(), '1个 2个 3第');
  await chrome.storage.session.set({ [`t:${base + 2}`]: 'b', [`l:${base + 2}`]: 1 });
  await settle();
  assert.equal(find(base + 2).groupId, -1);
  assert.equal(store.session[`t:${base + 2}`], 'b');
  assert.deepEqual(marks(), [2]);
});

test('重启时 Chrome 恢复分组报的“没折叠”不当成用户点开:当前空间不变;过后用户真点开的照样切', async () => {
  await scene([1, 2], { bOf: [2] });
  await wait(2200); // 自己改分组的那段时间过了
  const g = groups.find((x) => x.id === find(base + 2).groupId);
  delete store.session[`g:${g.id}`];
  delete store.session[`o:${g.id}`];
  const r = { old: false, tabs: [{ g: 'b', o: 1, n: g.title, c: g.color }], claimed: { 0: base + 2 } };
  serial(async () => {
    await wait(50);
    await chrome.storage.session.set(await ownGroups(r, tabs, store.local.state.spaces));
  });
  chrome.tabGroups.onUpdated.fire({ ...g, collapsed: false });
  await settle();
  assert.equal(store.session[`g:${g.id}`], 'b');
  assert.equal(store.local.state.activeSpaceId, 'a');
  await wait(2200);
  chrome.tabGroups.onUpdated.fire({ ...g, collapsed: false });
  await settle();
  assert.equal(store.local.state.activeSpaceId, 'b');
});

test('后台的内存记录没了(被回收过)以后,用户放进别的空间的分组:归那个空间,拿出来的也一样;收藏、固定项的不改', async () => {
  await scene([1, 2, 3], { bOf: [3] });
  const [a, b] = [1, 3].map((n) => find(base + n).groupId);
  // 这几个后台没排过(lastSpace 里没有),和刚醒来时一样
  for (const n of [4, 5, 6]) tabs.push({ id: base + n, windowId: 1, groupId: n === 4 ? a : -1, pinned: false, url: `https://example.com/${n}` });
  Object.assign(store.session, { [`t:${base + 4}`]: 'a', [`c:${base + 4}`]: base + 1, [`t:${base + 5}`]: 'a', [`l:${base + 5}`]: 1, [`t:${base + 6}`]: 'a', 'b:fav': base + 6 });
  store.local.state.spaces[0].pinned = [{ id: 'fav' }];
  await chrome.tabs.group({ tabIds: [base + 4, base + 5, base + 6], groupId: b });
  await settle();
  assert.deepEqual([4, 5, 6].map((n) => store.session[`t:${base + n}`]), ['b', 'b', 'a']);
  assert.equal(`c:${base + 4}` in store.session, false);
  assert.deepEqual(marks(), []);
  assert.deepEqual([4, 5, 6].map((n) => find(base + n).groupId), [b, b, find(base + 1).groupId]);
});

test('只是经过别的空间的分组(拖的时候 Chrome 边拖边改):归属不变;停住了才换', async () => {
  await scene([1, 2, 3, 4, 5, 6], { bOf: [5] });
  const b = find(base + 5).groupId;
  for (const [n, ms] of [[1, 30], [2, 100], [3, 220]]) {
    await chrome.tabs.group({ tabIds: [base + n], groupId: b });
    await wait(ms);
    await chrome.tabs.ungroup([base + n]);
    await settle();
    assert.equal(store.session[`t:${base + n}`], 'a', `经过 ${ms} 毫秒`);
  }
  // 经过两回:第一回的 300 毫秒到的时候正好又在里面
  await chrome.tabs.group({ tabIds: [base + 6], groupId: b });
  await wait(120);
  await chrome.tabs.ungroup([base + 6]);
  await wait(100);
  await chrome.tabs.group({ tabIds: [base + 6], groupId: b });
  await wait(160);
  await chrome.tabs.ungroup([base + 6]);
  await settle();
  assert.equal(store.session[`t:${base + 6}`], 'a', '经过两回');
  assert.deepEqual(marks(), [1, 2, 3, 6]);
  await chrome.tabs.group({ tabIds: [base + 4], groupId: b });
  await settle();
  assert.equal(store.session[`t:${base + 4}`], 'b');
  assert.equal(find(base + 4).groupId, b);
});

test('刚打开的标签页、还在恢复标签页时进了别的空间的分组:不改归属', async () => {
  await scene([1, 2, 3], { bOf: [3] });
  const b = find(base + 3).groupId;
  const add = (n) => (tabs.push({ id: base + n, windowId: 1, groupId: -1, pinned: false, url: `https://example.com/${n}` }), (store.session[`t:${base + n}`] = 'a'));
  add(4);
  chrome.tabs.onCreated.fire(find(base + 4));
  await wait(10);
  await chrome.tabs.group({ tabIds: [base + 4], groupId: b });
  await settle();
  assert.equal(store.session[`t:${base + 4}`], 'a');
  store.session._restore = { boot: Date.now(), tabs: [{ u: 'https://example.com/x' }], claimed: {} };
  add(5);
  await chrome.tabs.group({ tabIds: [base + 5], groupId: b });
  await settle();
  assert.equal(store.session[`t:${base + 5}`], 'a');
});

test('分组整组挪到别的窗口(报 onRemoved、编号不变):记录还在;真的没了才删', async () => {
  await scene([1, 2], { bOf: [2] });
  const [a, b] = [1, 2].map((n) => find(base + n).groupId);
  chrome.tabGroups.onRemoved.fire({ id: a });
  groups = groups.filter((g) => g.id !== b);
  find(base + 2).groupId = -1;
  store.local.state.spaces.pop(); // 免得同步又给它建一个
  chrome.tabGroups.onRemoved.fire({ id: b });
  await wait(500);
  assert.deepEqual([store.session[`g:${a}`], store.session[`o:${a}`]], ['a', 1]);
  await wait(800);
  assert.deepEqual([store.session[`g:${a}`], store.session[`o:${a}`]], ['a', 1]);
  assert.equal(`g:${b}` in store.session, false);
  assert.equal(`o:${b}` in store.session, false);
});

test('撤销关闭做完了再说一声:之后用户取消分组算数', async () => {
  await scene([1, 2, 3]);
  message.fire({ restoring: 5000 }, null, () => {});
  await wait(20);
  // 接着又撤销一个少的:不会把前一个的时间改短
  message.fire({ restoring: 100 }, null, () => {});
  await wait(150);
  await chrome.tabs.ungroup([base + 1]);
  await settle();
  assert.deepEqual(marks(), []);
  message.fire({ restored: true }, null, () => {});
  await wait(550);
  await chrome.tabs.ungroup([base + 2]);
  await settle();
  assert.deepEqual(marks(), [2]);
});

test('后台排队超过 2 秒:固定了一下、拖到别的窗口的不误记,取消分组的照记', async () => {
  await scene([1, 2, 3, 4]);
  serial(() => wait(2600));
  const pin = find(base + 1);
  pin.pinned = true;
  chrome.tabs.onUpdated.fire(pin.id, { pinned: true }, { ...pin });
  setGroup(pin, -1);
  chrome.tabs.onDetached.fire(base + 2);
  setGroup(find(base + 2), -1);
  setGroup(find(base + 3), -1);
  await wait(400);
  pin.pinned = false;
  await wait(3200);
  assert.deepEqual(marks(), [3]);
});
