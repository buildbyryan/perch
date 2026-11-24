// 侧边栏的全部状态,以及只读写状态、不碰界面的函数。
// 其他模块直接读这里导出的变量;需要整体替换的,用下面的 set* 函数。

import { t } from './i18n.js';
import { ARCHIVE_CHOICES, ARCHIVE_HOURS, buildTree, isAway, matchesQuery, pinnedItems, pinnedLists } from './logic.js';
import { KEY, PREFIX } from './protocol.js';

export const COLORS = ['#6b7cff', '#e5687a', '#f0913f', '#d9a927', '#4fae6e', '#3aa7b8', '#a06be0', '#8a8f98'];
export const uid = () => crypto.randomUUID().slice(0, 8);

// 持久数据(chrome.storage.local)
export const state = { spaces: [], favorites: [], activeSpaceId: null };
// 会话数据(chrome.storage.session),键的格式见 protocol.js
export const tabSpace = new Map();
export const bind = new Map();
export const tabAlias = new Map();
export const tabParent = new Map();
// 标签页开始休眠的时间:tabId -> 毫秒
export const tabSlept = new Map();
// 上次离开(或扫干净落叶)的时间:tabId -> 毫秒。没有记录的(装扩展之前就开着的)用 Chrome 的 lastAccessed
export const tabSeen = new Map();
// 从 Arc 搬过来、还没载入过的标签页在 Arc 里的标题:tabId -> 标题(见 arcmove.js)
export const tabHint = new Map();
const SESSION_MAPS = { [PREFIX.space]: tabSpace, [PREFIX.bind]: bind, [PREFIX.alias]: tabAlias, [PREFIX.parent]: tabParent, [PREFIX.slept]: tabSlept, [PREFIX.seen]: tabSeen, [PREFIX.hint]: tabHint };

export const tabs = [];
export let windowId;
export let query = '';
export let dragging = null;
export let renderPending = false;
// 暂停重画:休眠时标签页会换编号,换完之前的中间状态不要画出来(否则子标签会先跳到别处再跳回来)
export let renderHeld = false;

export const setWindowId = (id) => (windowId = id);
export const setQuery = (text) => (query = text);
export const setDragging = (d) => (dragging = d);
export const setRenderPending = (pending) => (renderPending = pending);
export const setRenderHeld = (held) => (renderHeld = held);
// 暂停跟随:撤销关闭恢复标签页的这一会儿,前台标签页会在别的空间里切来切去,侧边栏不跟着切空间(见 tabs.js 的 reopenTabs)
export let followHeld = false;
export const setFollowHeld = (held) => (followHeld = held);
// 鼠标正按着:这时重画会把按下的那一行换成新元素,松开时就不算点在同一个元素上,点击会丢(切标签页后连着点很容易碰上)
export let pressing = false;
export const setPressing = (v) => (pressing = v);
// 触控板横扫时先把相邻的空间画出来跟着手指走(见 swipe.js):这期间内存里的当前空间是预览的那个(to),
// 存进存储的还是原来的(from),后台不会因为预览去折叠、展开标签页分组。松手后切过去或退回来
export let preview = null; // { from, to }
export function startPreview(to) {
  preview = { from: state.activeSpaceId, to };
  state.activeSpaceId = to;
}
export function endPreview(commit) {
  if (!preview) return;
  if (!commit) state.activeSpaceId = preview.from;
  preview = null;
}

// state 和 tabs 被各处直接引用,所以原地换内容,不换对象
export function setState(next) {
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, next);
  // 预览期间存储变了(比如别的窗口改了东西):内存里继续显示预览的空间
  if (preview) {
    preview.from = state.activeSpaceId;
    if (state.spaces?.some((s) => s.id === preview.to)) state.activeSpaceId = preview.to;
    else preview = null;
  }
}
// 从 Arc 搬过来、还没载入过的标签页:标题换成 Arc 里的(列表、搜索、存成固定项时都用它)
function setTabs(next) {
  tabs.splice(0, tabs.length, ...next.map((tab) => (tabHint.has(tab.id) ? { ...tab, title: tabHint.get(tab.id) } : tab)));
}

export const matches = (...texts) => matchesQuery(query, texts);

export function defaultState() {
  const id = uid();
  return { spaces: [{ id, name: t('defaultSpace'), color: COLORS[0], pinned: [] }], favorites: [], activeSpaceId: id };
}

export function normalize() {
  if (!state.spaces?.length) setState(defaultState());
  state.favorites ??= [];
  if (!state.spaces.some((s) => s.id === state.activeSpaceId)) state.activeSpaceId = state.spaces[0].id;
}

// 网页左边的悬浮条:每个网页里各有一份侧边栏(被嵌在网页里的 iframe,见 inpage.js)。看不见的那些(后台标签页里的)只收数据,
// 不做动作、不写存储,否则一次标签页事件会有好几份同时去写、命令栏的一个命令会执行好几次。
// 刚被切到后台的 1 秒内还算数:在侧边栏里点了别的标签页,自己马上就看不见了,但这次操作要写完
export const INPAGE = window.top !== window;
let hiddenAt = document.visibilityState === 'hidden' ? 0 : Infinity;
document.addEventListener('visibilitychange', () => (hiddenAt = document.hidden ? Date.now() : Infinity));
export const passive = () => INPAGE && document.visibilityState === 'hidden' && Date.now() - hiddenAt > 1000;
export const save = () => (passive() ? Promise.resolve() : chrome.storage.local.set({ state: preview ? { ...state, activeSpaceId: preview.from } : state }));
export const activeSpace = () => state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0];

// 这个窗口的足迹:[{ id, at }],最近离开的在前(后台记录,见 background.js)
export let trail = [];
// 今日标签多久没碰就自动归档(右下角设置里选,0 = 不归档),存在 chrome.storage.local 的 archiveAfter 里;归档本身在后台做(src/archive.js)
export let archiveHours = ARCHIVE_HOURS;
export const setArchiveHours = (v) => (archiveHours = v === 0 || ARCHIVE_CHOICES.includes(v) ? v : ARCHIVE_HOURS);

export function applySession(key, value) {
  if (key === KEY.trail(windowId)) return (trail = value?.trail ?? []);
  const map = key[1] === ':' && SESSION_MAPS[key[0]];
  if (!map) return;
  const k = map === bind ? key.slice(2) : +key.slice(2);
  if (value === undefined) map.delete(k);
  else map.set(k, value);
}

export function setTabSpace(tabId, spaceId) {
  tabSpace.set(tabId, spaceId);
  return chrome.storage.session.set({ [KEY.space(tabId)]: spaceId });
}
export function setTabAlias(tabId, alias) {
  if (!alias) {
    tabAlias.delete(tabId);
    return chrome.storage.session.remove(KEY.alias(tabId));
  }
  tabAlias.set(tabId, alias);
  return chrome.storage.session.set({ [KEY.alias(tabId)]: alias });
}
export function setTabParent(tabId, parentId) {
  if (parentId == null) {
    tabParent.delete(tabId);
    return chrome.storage.session.remove(KEY.parent(tabId));
  }
  tabParent.set(tabId, parentId);
  return chrome.storage.session.set({ [KEY.parent(tabId)]: parentId });
}
export function setTabSeen(tabId, at) {
  tabSeen.set(tabId, at);
  return chrome.storage.session.set({ [KEY.seen(tabId)]: at });
}
export function setBind(itemId, tabId) {
  bind.set(itemId, tabId);
  return chrome.storage.session.set({ [KEY.bind(itemId)]: tabId });
}
export function unbind(itemId) {
  bind.delete(itemId);
  return chrome.storage.session.remove(KEY.bind(itemId));
}

// tabId -> 绑定到它的收藏/固定项
export function itemByTab() {
  const m = new Map();
  const add = (item, kind, space) => {
    const t = bind.get(item.id);
    if (t != null) m.set(t, { item, kind, space });
  };
  state.favorites.forEach((i) => add(i, 'fav'));
  state.spaces.forEach((s) => pinnedItems(s).forEach((i) => add(i, 'pin', s)));
  return m;
}

// 找收藏/固定项。固定项还带上它所在的数组 list,在文件夹里时还有 folder
export function findItem(id) {
  let item = state.favorites.find((x) => x.id === id);
  if (item) return { item, kind: 'fav', list: state.favorites };
  for (const space of state.spaces) {
    for (const list of pinnedLists(space)) {
      item = list.find((x) => x.id === id && !x.folder);
      if (item) return { item, kind: 'pin', space, list, folder: list === space.pinned ? null : space.pinned.find((f) => f.items === list) };
    }
  }
  return null;
}

// 从所在的数组里取出(收藏、固定项,或者顶层的文件夹)
export function takeItem(id) {
  for (const arr of [state.favorites, ...state.spaces.flatMap(pinnedLists)]) {
    const i = arr.findIndex((x) => x.id === id);
    if (i >= 0) return arr.splice(i, 1)[0];
  }
  return null;
}

export function listedTabs() {
  const byTab = itemByTab();
  const sid = activeSpace().id;
  return tabs.filter((t) => !byTab.has(t.id) && tabSpace.get(t.id) === sid);
}

// 当前空间的标签页按树形排好:[{ tab, depth }]
export const treeTabs = () => buildTree(listedTabs(), tabParent);

// 实际显示的行:搜索时平铺,只留匹配项
export function visibleTabs() {
  const tree = treeTabs();
  if (!query.trim()) return tree;
  return tree.filter(({ tab }) => matches(tabAlias.get(tab.id), tab.title, tab.url)).map(({ tab }) => ({ tab, depth: 0 }));
}

// 某个标签页在列表里的父标签页(不在当前列表里则视为没有)
export function listedParent(tabId) {
  const p = tabParent.get(tabId);
  return p != null && listedTabs().some((t) => t.id === p) ? p : null;
}

// tabId 及其所有后代,按树形顺序
export function subtreeIds(tabId) {
  const tree = treeTabs();
  const i = tree.findIndex((x) => x.tab.id === tabId);
  if (i < 0) return [tabId];
  const out = [tabId];
  for (let j = i + 1; j < tree.length && tree[j].depth > tree[i].depth; j++) out.push(tree[j].tab.id);
  return out;
}

// 标签页换了编号(比如休眠后):先在内存里把它的空间、别名、父标签,以及指向它的子标签和绑定挪到新编号上,
// 这样重画时它还在原来的位置。存储里的数据由后台(background.js)同步挪,这里不写,免得两边同时改
// 换编号时还要跟着挪的(比如 render.js 里足迹动画的进度);store 不能直接引用 render,由它来登记
export const tabReplacedHooks = [];

export function replaceTabId(added, removed) {
  for (const map of [tabSpace, tabAlias, tabParent, tabSlept, tabSeen]) {
    if (map.has(removed)) map.set(added, map.get(removed));
    map.delete(removed);
  }
  for (const map of [tabParent, bind]) for (const [k, v] of map) if (v === removed) map.set(k, added);
  // 内存里的标签页列表也立刻换上新编号:它要等下次重新读取才会更新,在那之前的几次重画里,
  // 旧编号已经没有空间归属,这一行就会被漏掉,看着整行消失又出现
  for (const t of tabs) if (t.id === removed) t.id = added;
  // 足迹:后台也会把记录挪过去,但在那之前重画的话,换了编号的标签页会被当成新足迹,竖条重新长一遍(看着像抖了一下)
  trail = trail.map((x) => (x.id === removed ? { ...x, id: added } : x));
  for (const hook of tabReplacedHooks) hook(added, removed);
}

// 重新读取本窗口的标签页(启动时已经读好的可以直接传进来)
export async function refreshTabs(current) {
  setTabs(current ?? (await chrome.tabs.query({ windowId })));
  adoptOrphans(false);
  syncItemTitles();
}

// 还没有归属的标签页(新开的、重启后恢复的)归入当前空间。
// 不跟着 openerTabId 走:Ctrl+T 新建的标签页也带着它(值是当时的前台标签页,可能在别的空间);
// 网页里点开的链接由后台按来源标签页分好空间,到这里时已经有归属了。
// dead = true 时,归属的空间已经不在了的也一样(比如从 Arc 导入后把标签页挪进了导入的空间,又撤销了导入),
// 不然它在哪个空间里都不显示。这一种只在侧边栏刚打开(状态和归属是一起读的)和收到新状态时做(events.js):
// 标签页一有变化就做的话,别处先写了归属、新空间还没传到这里的那一下,会被错归到当前空间
export function adoptOrphans(dead) {
  // 暂停重画期间出现的新编号多半是正在被替换的标签页,等换完再说,别把它错归到当前空间
  if (renderHeld) return;
  const spaceIds = new Set(state.spaces.map((s) => s.id));
  const fresh = {};
  for (const t of tabs) {
    if (dead ? spaceIds.has(tabSpace.get(t.id)) : tabSpace.has(t.id)) continue;
    const sid = preview?.from ?? state.activeSpaceId;
    tabSpace.set(t.id, sid);
    fresh[KEY.space(t.id)] = sid;
  }
  // 不用等写完:内存里已经记上了,先让界面画出来
  if (Object.keys(fresh).length && !passive()) chrome.storage.session.set(fresh);
}

// 收藏/固定项的名称跟着网页标题走:开着、还在固定的地址上、加载完了,标题变了就更新。
// 页面还在加载时拖进来固定,存下的往往是个临时标题,加载完就该换成真正的标题。
// 在「编辑」里手动改过名称的(named)不动
function syncItemTitles() {
  let changed = false;
  for (const [itemId, tabId] of bind) {
    const tab = tabs.find((x) => x.id === tabId);
    if (!tab || tab.status !== 'complete' || !tab.title || tab.title === tab.url) continue;
    const item = findItem(itemId)?.item;
    if (!item || item.named || item.title === tab.title || isAway(item.url, tab.url)) continue;
    item.title = tab.title;
    changed = true;
  }
  if (changed) save();
}

// 激活的标签页属于别的空间时,侧边栏跟过去
export function followSpace(tabId) {
  if (preview || followHeld) return;
  const hit = itemByTab().get(tabId);
  if (hit?.kind === 'fav') return;
  const sid = hit ? hit.space.id : tabSpace.get(tabId);
  if (sid && sid !== state.activeSpaceId && state.spaces.some((s) => s.id === sid)) {
    state.activeSpaceId = sid;
    save();
  }
}
