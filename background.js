// 后台(service worker):侧边栏没开着时也要做的事。会话存储的键和消息格式见 src/protocol.js

import { addressOf, ANY_SPACE, itemsAt, nextTrail, privateItemIds, snapshotTabs, tabSpaces, urlOf } from './src/logic.js';
import { CLOSED, CLOSED_MAX, FROM, fromOwnPage, hasPrefix, isWebUrl, KEY, LAST_TAKEN, MSG, NEW_TAB, PREFIX, RESTORE, RESTORE_WINDOW, restoring, UI_PREFIX } from './src/protocol.js';
import { disownGroups, ownGroups, startGroupSync, undoingClose } from './src/groups.js';
import { md5 } from './src/md5.js';
import { toggleCommandBar, watchCommandBar } from './src/cmdwindow.js';
import { startArchive } from './src/archive.js';
import './src/inpagehost.js';

// 工具栏图标(或快捷键)、网页左边的悬浮条、画不进去的页面上图标灰掉:见 src/inpagehost.js

// 刚装好时打开一页说明(welcome.html):从 Arc 导入、怎么打开侧边栏、命令栏。更新扩展、更新 Chrome 时不打开
chrome.runtime.onInstalled.addListener(({ reason }) => {
  // 装上时 Chrome 一个窗口都没开(比如通过同步装上)就不打开了
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) chrome.tabs.create({ url: 'welcome.html' }).catch(() => {});
});

// 从 Arc 搬家:欢迎页上点了「去打开开关」,在旁边新开一个标签页,是 Perch 在 Chrome 里的详情页(chrome://extensions/?id=…),
// 并在 chrome.storage.local 的 arcMovePending 记下 { tabId(详情页那个标签页), at }。用户一打开「允许访问文件网址」,
// Chrome 就把扩展重新加载一次,扩展自己的页面(包括欢迎页)都被关掉、后台重新启动。所以后台每次启动时看一眼:
// 有这个记号(半小时内的)、开关也开了,就把详情页那个标签页换成欢迎页接着搬(重新加载后标签页编号不变)。不看 onInstalled:动一次开关它会来两次
const ARC_PENDING = 'arcMovePending';
(async () => {
  const { [ARC_PENDING]: pending } = await chrome.storage.local.get(ARC_PENDING);
  if (!pending) return;
  if (Date.now() - (pending.at ?? 0) > 30 * 60 * 1000) return chrome.storage.local.remove(ARC_PENDING);
  if (!(await new Promise((ok) => chrome.extension.isAllowedFileSchemeAccess(ok)))) return;
  await chrome.storage.local.remove(ARC_PENDING);
  const url = chrome.runtime.getURL('welcome.html#move');
  // 那个标签页还停在 Chrome 的扩展页上才换掉它;用户已经拿它去看别的了就新开一个
  const tab = pending.tabId != null && (await chrome.tabs.get(pending.tabId).catch(() => null));
  if (tab && /^chrome:\/\/extensions/.test(tab.url || tab.pendingUrl || '')) await chrome.tabs.update(tab.id, { url, active: true }).catch(() => chrome.tabs.create({ url }));
  else await chrome.tabs.create({ url, ...(tab && { windowId: tab.windowId }) });
})();

// 从某个标签页里打开的新标签页,自动成为它的子标签并留在同一个空间。
// 最多两级:从子标签里打开的,和它并列挂在同一个父标签页下。
// 不看 openerTabId:Ctrl+T 和从其他应用点开的链接也带着它(值是当时的前台标签页),
// 只有页面里的链接或脚本开出的新标签页才会触发这个事件
// 来源是收藏或固定标签的标签页时,新标签页不做任何标签页的子标签:收藏和固定标签不在列表里,
// 挂在它们下面既看不出来,还会把再往下打开的页面挤成同级(最多两级)。
// 来源是收藏的标签页时(收藏所有空间共用)不指定空间,由侧边栏归入当前空间。
// 这类标签页是用户在网页里特意新开的(Ctrl/⌘+点击、中键、在新标签页打开的链接),地址重复也不合并
chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId: opener, tabId }) => {
  keep(tabId);
  const [{ state }, all] = await Promise.all([chrome.storage.local.get('state'), chrome.storage.session.get(null)]);
  const space = tabSpaces(state, all).get(opener);
  const fromItem = Object.keys(all).some((k) => hasPrefix(k, PREFIX.bind) && all[k] === opener);
  await chrome.storage.session.set({
    ...(!fromItem && { [KEY.parent(tabId)]: all[KEY.parent(opener)] ?? opener }),
    ...(space && space !== ANY_SPACE && { [KEY.space(tabId)]: space }),
  });
});

// 标签页被替换成了新编号(比如休眠后 Chrome 会换一个新 id):把它自己的数据,
// 以及指向它的引用(挂在它下面的子标签、绑定到它的收藏/固定项)都挪到新编号上,
// 否则父子关系、所属空间、别名和固定绑定都会丢
chrome.tabs.onReplaced.addListener((addedId, removedId) =>
  serial(async () => {
    const all = await chrome.storage.session.get(null);
    const set = {};
    const remove = [];
    for (const key of [KEY.space, KEY.alias, KEY.parent, KEY.fresh, KEY.slept, KEY.seen, KEY.hint, KEY.restored, KEY.loose]) {
      if (!(key(removedId) in all)) continue;
      set[key(addedId)] = all[key(removedId)];
      remove.push(key(removedId));
    }
    for (const [k, v] of Object.entries(all)) {
      if (v === removedId && (hasPrefix(k, PREFIX.bind) || hasPrefix(k, PREFIX.parent))) set[k] = addedId;
      // 足迹里记的当前标签页和离开过的标签页
      if (hasPrefix(k, PREFIX.trail) && (v.active === removedId || v.trail.some((x) => x.id === removedId))) {
        set[k] = { active: v.active === removedId ? addedId : v.active, trail: v.trail.map((x) => (x.id === removedId ? { ...x, id: addedId } : x)) };
      }
    }
    if (Object.keys(set).length) await chrome.storage.session.set(set);
    if (remove.length) await chrome.storage.session.remove(remove);
  })
);

// 记下标签页是什么时候开始休眠的(手动休眠和 Chrome「节省内存」自动回收都算),醒来后删掉。
// Chrome 本身不记这个时间,侧边栏要靠它显示「休眠了多久」。浏览器重启后恢复出来还没加载的标签页没有这个时间
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if ('discarded' in info) {
    serial(() => (info.discarded ? chrome.storage.session.set({ [KEY.slept(tabId)]: Date.now() }) : chrome.storage.session.remove(KEY.slept(tabId))));
  } else if (info.status === 'loading') {
    // 重启后恢复出来、还没加载的标签页醒来时不会有 discarded 事件,开始加载就算醒了
    serial(() => chrome.storage.session.remove(KEY.slept(tabId)));
  } else if (info.status === 'complete') {
    // 从 Arc 搬过来的标签页真正载入了网页,有了自己的标题,不再用 Arc 里的
    serial(() => chrome.storage.session.remove(KEY.hint(tabId)));
  }
});

// 标签页关闭后清掉它的数据,并把它的子标签一并关闭
chrome.tabs.onRemoved.addListener(async (tabId, info) => {
  const [all, { state, snapshot }] = await Promise.all([chrome.storage.session.get(null), chrome.storage.local.get(['state', 'snapshot'])]);
  rememberClosed(tabId, entryFor(tabId, snapshot, all[RESTORE])?.u, state, all, info.isWindowClosing);
  // 它自己的数据,加上指向它的:绑定到它的固定项、挂在它下面的子标签
  const own = [KEY.space(tabId), KEY.alias(tabId), KEY.parent(tabId), KEY.fresh(tabId), KEY.slept(tabId), KEY.seen(tabId), KEY.hint(tabId), KEY.restored(tabId), KEY.loose(tabId)];
  const keys = Object.keys(all).filter((k) => own.includes(k) || ((hasPrefix(k, PREFIX.bind) || hasPrefix(k, PREFIX.parent)) && all[k] === tabId));
  const children = keys.filter((k) => hasPrefix(k, PREFIX.parent) && all[k] === tabId).map((k) => +k.slice(2));
  // 绑定在收藏/固定项上的标签页不在列表里,它的子标签在列表里是单独显示的,看不出和它是一起的:
  // 关掉它时不连带关闭,子标签变成普通标签页
  const bound = keys.some((k) => hasPrefix(k, PREFIX.bind));
  if (keys.length) await chrome.storage.session.remove(keys);
  if (children.length && !bound && !info.isWindowClosing) await chrome.tabs.remove(children).catch(() => {});
});

// ---------- 重新打开刚关掉的、从分组里拿出来过的标签页 ----------
// 在分组里的标签页,Chrome 重新打开时自己放回分组,看分组就知道是哪个空间的;拿出来过的没有分组可看,
// 所以关掉时记一条(CLOSED),重新打开时(⌘⇧T、「最近关闭」、重新打开关掉的窗口)写回空间和标记,用掉一条删一条。
// 这份记录自己排队,不排在 serial 里:要抢在侧边栏把没有归属的标签页归进当前空间之前写上
let closedQueue = Promise.resolve();
const withClosed = (fn) =>
  (closedQueue = closedQueue
    .then(async () => {
      const { [CLOSED]: list = [] } = await chrome.storage.session.get(CLOSED);
      const next = await fn(list);
      if (next) await chrome.storage.session.set({ [CLOSED]: next });
    })
    .catch((e) => console.warn('Perch:', e)));

// url 是从快照里找来的:关掉的事件里没有网址。无痕窗口的不在快照里,找不到,也就不记
function rememberClosed(tabId, url, state, all, isWindowClosing) {
  if (!url || NEW_TAB.test(url)) return;
  const loose = all[KEY.loose(tabId)];
  const space = tabSpaces(state, all).get(tabId);
  if (loose ? !space || space === ANY_SPACE || privateTab(state, all)(tabId) : isWindowClosing) return;
  const u = md5(url);
  withClosed((list) => {
    if (loose) return [{ u, s: space }, ...list].slice(0, CLOSED_MAX);
    // 同一个网址后来又关了一个没拿出来过的:重新打开先回来的是它,原来记的不能用在它身上
    return list.some((e) => e.u === u) && list.filter((e) => e.u !== u);
  });
}

// 刚建出来的窗口,几秒后拿掉
const newWindows = new Set();
chrome.windows.onCreated.addListener(({ id }) => {
  newWindows.add(id);
  setTimeout(() => newWindows.delete(id), 5000);
});

// 重新打开的标签页一建出来就有网址;新开的这时只有 pendingUrl,复制出来的有网址、但带着来源标签页(openerTabId)
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.incognito || !tab.url || tab.openerTabId != null || NEW_TAB.test(tab.url)) return;
  withClosed(async (list) => {
    const i = list.length ? list.findIndex((e) => e.u === md5(tab.url)) : -1;
    if (i < 0) return null;
    const { s } = list[i];
    const { state } = await chrome.storage.local.get('state');
    const known = state.spaces.some((x) => x.id === s);
    const set = { [KEY.loose(tab.id)]: 1, ...(known && { [KEY.space(tab.id)]: s }) };
    await chrome.storage.session.set(set);
    // 正在跑的同步、侧边栏可能刚好同时把它归到了当前空间:排在它们后面再看一眼
    serial(async () => {
      const now = await chrome.storage.session.get(Object.keys(set));
      if (Object.keys(set).some((k) => now[k] !== set[k]) && (await chrome.tabs.get(tab.id).catch(() => null))) await chrome.storage.session.set(set);
    });
    // 重新打开的在前台、属于别的空间:侧边栏跟过去。侧边栏自己在撤销关闭时由它定。
    // 重新打开的是整个窗口时不跟:窗口里在分组里的那些还没有归属,会跟着归进刚切过去的空间
    const now = known && !undoingClose() && (await chrome.tabs.get(tab.id).catch(() => null));
    if (now?.active && !newWindows.has(now.windowId)) {
      // 写之前再读一次:侧边栏这会儿可能刚改过
      const { state } = await chrome.storage.local.get('state');
      if (state.activeSpaceId !== s && state.spaces.some((x) => x.id === s)) {
        state.activeSpaceId = s;
        await chrome.storage.local.set({ state });
      }
    }
    return list.toSpliced(i, 1);
  });
});

// ---------- 不记录历史的空间 ----------
// Chrome 不能让普通窗口里的个别标签页进入无痕模式,所以改为事后清除:
// 某个网址刚被记进历史时,如果它正开在「不记录历史」的空间里,就立刻删掉。
// 注意 history.deleteUrl 是按网址删的,会连同这个网址以前的访问记录一起删除。
// 返回一个判断:这个标签页(编号)要不要不留记录
function privateTab(state, all) {
  const off = new Set((state?.spaces ?? []).filter((s) => s.noHistory).map((s) => s.id));
  const privateItems = privateItemIds(state);
  // 不记录历史的文件夹:绑定到其中固定项的标签页,以及从它们打开的子标签页
  const privateTabs = new Set(Object.keys(all).filter((k) => hasPrefix(k, PREFIX.bind) && privateItems.has(k.slice(2))).map((k) => all[k]));
  // 侧边栏没开时新标签页还没分配空间,按当前空间算
  return (id) => off.has(all[KEY.space(id)] ?? state.activeSpaceId) || privateTabs.has(id) || privateTabs.has(all[KEY.parent(id)]);
}
chrome.history.onVisited.addListener(async (item) => {
  const { state } = await chrome.storage.local.get('state');
  if (!state?.spaces?.some((s) => s.noHistory) && !privateItemIds(state).size) return;
  const hits = (await chrome.tabs.query({})).filter((t) => t.url === item.url || t.pendingUrl === item.url);
  if (!hits.length) return;
  const all = await chrome.storage.session.get(null);
  const isPrivate = privateTab(state, all);
  if (hits.some((t) => isPrivate(t.id))) await chrome.history.deleteUrl({ url: item.url });
});

// ---------- 重启 / 重新加载后恢复 ----------
// 标签页 id 和会话存储在浏览器重启、扩展重新加载后都会清空。
// 所以把每个标签页的数据连同网址、位置存一份快照到 storage.local,
// 启动后再按「id → 网址+位置 → 网址」把恢复出来的标签页和快照对上。

const RESTORE_QUICK = 1500; // Chrome 自己要恢复的标签页,启动后这么久基本都已经建出来了,可以先判断有没有没回来的
let quietUntil = 0;
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

// Chrome 的「启动时」没选「从上次停下的地方继续」时,上次的标签页不会回来,快照里大半对不上。
// 启动后很快(RESTORE_QUICK)就先判断一次,把对不上的另存为 lastSession(快照过后会被新的状态覆盖),
// 侧边栏提示用户要不要恢复;恢复窗口内 Chrome 又陆续恢复出来、对上了大半的,就撤回提示。
// 只保留到下一次启动;对上了大半的(正常恢复,个别页面自己跳了地址)不算
async function keepLastSession(r) {
  if ((await chrome.storage.session.get(LAST_TAKEN))[LAST_TAKEN]) return;
  // 新标签页和扩展自己的页面(比如在标签页里打开的侧边栏)不算
  const real = (pos) => r.tabs[pos].u && !NEW_TAB.test(r.tabs[pos].u) && !r.tabs[pos].u.startsWith(chrome.runtime.getURL(''));
  const all = r.tabs.map((_, pos) => pos).filter(real);
  const todo = all.filter((pos) => !(pos in r.claimed));
  const missing = todo.length > 0 && todo.length * 2 >= all.length;
  // 和上次判断的一样就不再写
  const key = missing ? todo.join() : '';
  if (r.kept === key) return;
  r.kept = key;
  if (missing) {
    await chrome.storage.local.set({ lastSession: { time: r.time, tabs: r.tabs, todo, claimed: r.claimed } });
  } else await chrome.storage.local.remove('lastSession');
}

async function restoreStep() {
  let r = (await chrome.storage.session.get(RESTORE))[RESTORE];
  if (r && Date.now() > r.boot + RESTORE_WINDOW) {
    if (!r.done) {
      r.done = true;
      await keepLastSession(r);
      await chrome.storage.session.set({ [RESTORE]: r });
    }
    return r;
  }
  if (!r) {
    // 上一次启动留下的提示已经过时(快照早就换成了上次关浏览器前的),先撤掉,马上会重新判断
    await chrome.storage.local.remove('lastSession');
    const { snapshot } = await chrome.storage.local.get('snapshot');
    // time:快照最后保存的时间,约等于上次关浏览器前最后一次使用的时间
    // old:旧版本存的快照,没记每个标签页在谁的分组里
    r = { boot: Date.now(), tabs: snapshot?.tabs ?? [], time: snapshot?.time, old: !!snapshot && !snapshot.groups, claimed: {} };
    // 没有快照 = 第一次在这里跑(或者上次还没来得及存)。后台一起来先跑这一步,再跑分组同步(都排在 serial 里)
    if (!snapshot) await disownGroups();
  }

  const taken = new Set(Object.values(r.claimed));
  const set = {};
  const fresh = [];
  // 只对回现在还在的空间:快照里的空间可能已经删了,对回去的话这个标签页在哪个空间里都不显示
  const { state } = await chrome.storage.local.get('state');
  const spaceIds = new Set(state?.spaces?.map((x) => x.id));
  const open = await chrome.tabs.query({});
  for (const tab of open) {
    const url = urlOf(tab);
    // 无痕窗口的标签页不在快照里,也不拿来对:网址相同时会占掉快照里本该对给普通标签页的那一条
    if (tab.incognito || taken.has(tab.id) || !url) continue;
    // 新标签页只认编号(扩展更新、重新加载时编号不变):浏览器重启后编号全换了,哪个是哪个分不出来
    const onlyId = NEW_TAB.test(url);
    let best = -1;
    let score = 0;
    r.tabs.forEach((e, pos) => {
      if (pos in r.claimed || e.u !== url) return;
      const s = e.id === tab.id ? 3 : onlyId ? 0 : e.i === tab.index ? 2 : 1;
      if (s > score) [best, score] = [pos, s];
    });
    if (best < 0) continue;
    r.claimed[best] = tab.id;
    fresh.push(best);
    const e = r.tabs[best];
    if (spaceIds.has(e.s)) set[KEY.space(tab.id)] = e.s;
    if (e.a) set[KEY.alias(tab.id)] = e.a;
    // 用户从分组里拿出来过的,重启、更新后也不放回去(见 groups.js)
    if (e.l) set[KEY.loose(tab.id)] = 1;
    for (const item of e.b ?? []) set[KEY.bind(item)] = tab.id;
    // 浏览器重启恢复出来的、绑着项的:记下还没被点开过,点项时载回固定网址(见下面「重启后还没点开过」)。
    // 编号变了才是浏览器重启(Chrome 重启后标签页全换新编号);扩展重新加载、更新时编号不变,那些是用户正在用的,不记
    if (e.b?.length && e.id !== tab.id) set[KEY.restored(tab.id)] = 1;
    // 休眠时间:关浏览器前就在休眠的,接着用原来的时间;关之前还醒着、重启后还没加载的,
    // 从上次关浏览器前最后一次使用时算起
    const asleep = tab.discarded || tab.status === 'unloaded';
    if (asleep && (e.z ?? r.time)) set[KEY.slept(tab.id)] = e.z ?? r.time;
    // 上次离开的时间(落叶从这时算起):重启后 Chrome 的 lastAccessed 不一定靠得住,接着用原来记的
    if (e.v) set[KEY.seen(tab.id)] = e.v;
  }
  // 父子关系要等两头都对上
  r.tabs.forEach((e, pos) => {
    const [child, parent] = [r.claimed[pos], r.claimed[e.p]];
    if (child != null && parent != null && (fresh.includes(pos) || fresh.includes(e.p))) set[KEY.parent(child)] = parent;
  });
  if (Date.now() >= r.boot + RESTORE_QUICK) await keepLastSession(r);
  set[RESTORE] = r;
  await chrome.storage.session.set(set);
  // 分组是谁的放在后面接:标签页的归属要先存好,晚一步侧边栏就会把还没有归属的归进当前空间
  const groups = await ownGroups(r, open, state?.spaces ?? []);
  if (groups) await chrome.storage.session.set({ ...groups, [RESTORE]: r });
  return r;
}

// 快照里这个标签页的那一条。快照还是上次启动时存的话,里面的编号可能是旧的,看对上了哪一条
function entryFor(tabId, snapshot, r) {
  if (snapshot?.time !== r?.time) return snapshot?.tabs.find((e) => e.id === tabId);
  return snapshot?.tabs[Object.keys(r.claimed).find((pos) => r.claimed[pos] === tabId)];
}

// 用户刚从分组里拿出来的:不等半秒再存快照,直接把标记补进现有的快照——可能马上就关浏览器了;
// 还在等标签页恢复的时候也不能重存快照,只能补。等的时候又放回分组的,标记也去掉(平时由下一次存快照管)
const looseChanged = new Map(); // tabId -> 有没有标记
let looseQueued = false;
async function saveLoose() {
  looseQueued = false;
  const changed = [...looseChanged];
  looseChanged.clear();
  const [{ snapshot }, { [RESTORE]: r }] = await Promise.all([chrome.storage.local.get('snapshot'), chrome.storage.session.get(RESTORE)]);
  let dirty = false;
  for (const [id, on] of changed) {
    const e = entryFor(id, snapshot, r);
    if (!e || !!e.l === on) continue;
    if (!on && (!restoring(r) || !(await chrome.tabs.get(id).catch(() => null)))) continue;
    if (on) e.l = 1;
    else delete e.l;
    dirty = true;
  }
  if (dirty) await chrome.storage.local.set({ snapshot });
}

async function saveSnapshot() {
  if (Date.now() < quietUntil) return;
  const r = await restoreStep();
  // 还在等标签页恢复时不要覆盖旧快照
  if (restoring(r)) return;
  // 普通窗口都关了,只剩小窗口(popup、装成应用的网站)、无痕窗口,或者什么都不剩:不存,留着关窗口之前的
  if (!(await chrome.tabs.query({ windowType: 'normal' })).some((t) => !t.incognito)) return;

  const [tabs, all, groups] = await Promise.all([chrome.tabs.query({}), chrome.storage.session.get(null), chrome.tabGroups.query({})]);
  // 无痕窗口的标签页不存进快照(见 logic.js 的 snapshotTabs)
  const snapshot = { time: Date.now(), groups: 1, tabs: snapshotTabs(tabs, all, groups) };
  await chrome.storage.local.set({ snapshot });
}

let timer;
function touch() {
  clearTimeout(timer);
  timer = setTimeout(() => serial(saveSnapshot), 500);
}

// 重启后还没点开过:浏览器重启后恢复出来、绑着收藏/固定项的标签页,停着的可能是关浏览器前的登录过期页。
// Chrome 自己恢复的标签页没法改成先打开固定网址(只能在启动时把它们全部载入一遍,前台那个还会先闪一下旧页面),
// 所以 restoreStep 记下「还没被点开过」(KEY.restored),用户第一次点这个项时由侧边栏载回固定网址(见 items.js 的 openItem)。
// 用户切到了它就算点开过。启动后马上的那次是 Chrome 自己把恢复出来的前台标签页切到前面,不算
chrome.tabs.onActivated.addListener(({ tabId }) =>
  serial(async () => {
    const r = (await chrome.storage.session.get(RESTORE))[RESTORE];
    if (r && Date.now() < r.boot + RESTORE_QUICK) return;
    await chrome.storage.session.remove(KEY.restored(tabId));
  })
);

serial(restoreStep);
// 启动后很快先判断一次上次的标签页回来没有,恢复窗口过了再看一次,不用等下一个标签页事件
setTimeout(() => serial(restoreStep), RESTORE_QUICK + 100);
setTimeout(() => serial(restoreStep), RESTORE_WINDOW + 1000);
chrome.tabs.onCreated.addListener(() => (serial(restoreStep), touch()));
chrome.tabs.onUpdated.addListener((_, info) => info.url && (serial(restoreStep), touch()));
// 恢复出来的标签页可能晚一点才进分组;平时进出分组也要存(分组是谁的、有没有从分组里拿出来)
chrome.tabs.onUpdated.addListener((_, info) => 'groupId' in info && (serial(restoreStep), touch()));
// 恢复出来的分组可能晚一点才有名字;平时改了名字、颜色也要存(重启后靠它们认分组)
chrome.tabGroups.onUpdated.addListener(() => (serial(restoreStep), touch()));
chrome.tabs.onMoved.addListener(touch);
// 切换标签页也存一次:快照的时间要尽量接近关浏览器前最后一次使用的时间(重启后算休眠时间要用)
chrome.tabs.onActivated.addListener(touch);
chrome.tabs.onAttached.addListener(touch);
chrome.tabs.onDetached.addListener(touch);
chrome.tabs.onRemoved.addListener((_, info) => {
  // 整个窗口(或浏览器)正在关闭:标签页是一个个消失的,这时存快照会把数据越存越少
  if (info.isWindowClosing) quietUntil = Date.now() + 3000;
  else touch();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  if (Object.keys(changes).some((k) => k !== RESTORE && !k.startsWith(UI_PREFIX))) touch();
  for (const [k, c] of Object.entries(changes)) {
    if (!hasPrefix(k, PREFIX.loose)) continue;
    // 刚拿出来就关浏览器:标签页一关标记也跟着删,还没存的「拿出来了」不能被它盖掉
    const id = +k.slice(2);
    if (c.newValue || !looseChanged.get(id)) looseChanged.set(id, !!c.newValue);
    if (!looseQueued) serial(saveLoose);
    looseQueued = true;
  }
});

// ---------- 相同地址只开一份 ----------
// 新开的标签页载入网页时,如果本窗口同一个空间里已有同地址的标签页,就切过去并关掉新开的这个;
// 地址和某个还没打开的收藏/本空间固定项相同时,让它成为那个项的标签页。
// 只管新开的标签页(带 fresh 标记),已有标签页里的跳转不干预。

const NEW = KEY.fresh;

// 不查重的标签页。创建事件和「不查重」的请求谁先到不一定,两头都处理
const kept = new Set();
const keep = (tabId) => (kept.add(tabId), serial(() => chrome.storage.session.remove(NEW(tabId))));

chrome.tabs.onCreated.addListener((tab) => serial(() => kept.has(tab.id) || chrome.storage.session.set({ [NEW(tab.id)]: 1 })));

// 页面刚载入时常常自己再改一次地址(登录跳转回来、去掉多余的参数),所以第一次没查到重复的话,
// 这段时间内它自己改地址时再查
const SETTLE = 10000;

// auto:这次地址变化是页面自己引起的(跳转、改写地址),不是用户又去了别处
async function dedupe(nav, auto) {
  const address = addressOf(nav.url);
  // 新标签页之类的内部页面不算,等它真正载入网页时再查
  if (nav.frameId !== 0 || nav.documentLifecycle !== 'active' || !address) return;
  // 标记的值:1 = 还没载入过网页;其他 = 第一次载入网页的时间
  const since = (await chrome.storage.session.get(NEW(nav.tabId)))[NEW(nav.tabId)];
  if (!since) return;
  const first = since === 1;
  // 会话恢复、重新打开关闭的标签页、复制标签页都是 reload 类型,是用户有意要的,不拦
  const stop = first ? nav.transitionType === 'reload' : !auto || Date.now() > since + SETTLE;
  if (stop) return chrome.storage.session.remove(NEW(nav.tabId));
  if (first) await chrome.storage.session.set({ [NEW(nav.tabId)]: Date.now() });
  const tab = await chrome.tabs.get(nav.tabId).catch(() => null);
  if (!tab) return;
  // 空间是隔离的:只和同一个空间里的标签页、固定项比,外加所有空间共用的收藏夹。
  // 还没分到空间的(侧边栏没开着)按当前空间算
  const [{ state }, all] = await Promise.all([chrome.storage.local.get('state'), chrome.storage.session.get(null)]);
  const spaceOf = tabSpaces(state, all);
  const here = spaceOf.get(tab.id) ?? state?.activeSpaceId;
  const others = (await chrome.tabs.query({ windowId: tab.windowId })).filter((t) => {
    const space = spaceOf.get(t.id) ?? state?.activeSpaceId;
    return t.id !== tab.id && (space === here || space === ANY_SPACE);
  });
  let twin = others.find((t) => addressOf(t.url || '') === address);
  if (!twin) {
    // 没有打开着的同地址标签页,再看收藏/固定项
    const items = itemsAt(state, address, here);
    if (!items.length) return;
    const boundTo = (item) => all[KEY.bind(item.id)];
    const free = items.find(({ item }) => boundTo(item) == null);
    // 项已经开着,但那个标签页后来去了别的页面:切过去并打开这个地址
    twin = !free && others.find((t) => items.some(({ item }) => boundTo(item) === t.id));
    if (twin) await chrome.tabs.update(twin.id, { url: nav.url });
    else if (free) return adopt(tab, free.item);
    else return; // 项开在别的窗口里
  }
  await chrome.storage.session.remove(NEW(nav.tabId));
  // 后台打开的不抢焦点,只关掉重复的
  if (tab.active) await chrome.tabs.update(twin.id, { active: true });
  await chrome.tabs.remove(tab.id).catch(() => {});
  chrome.runtime.sendMessage({ [MSG.deduped]: { url: nav.url, windowId: tab.windowId, active: tab.active } }).catch(() => {});
}

// 收藏/固定项还没打开:让新标签页直接成为它的标签页,显示在收藏夹或固定标签里,而不是列表里多出一个
async function adopt(tab, item) {
  await chrome.storage.session.remove([NEW(tab.id), KEY.parent(tab.id)]);
  await chrome.storage.session.set({ [KEY.bind(item.id)]: tab.id });
  chrome.runtime.sendMessage({ [MSG.adopted]: { windowId: tab.windowId, tabId: tab.id, itemId: item.id } }).catch(() => {});
}

const REDIRECTS = ['client_redirect', 'server_redirect'];
chrome.webNavigation.onCommitted.addListener((nav) => serial(() => dedupe(nav, nav.transitionQualifiers.some((q) => REDIRECTS.includes(q)))));
// 页面用 history API 改写了自己的地址
chrome.webNavigation.onHistoryStateUpdated.addListener((nav) => serial(() => dedupe(nav, true)));

// 侧边栏的请求:keepTab 不查重这个标签页;openDup 撤销了查重,照原样再开一份。
// 只认本扩展自己的页面发来的(见 protocol.js 的 FROM),openDup 只开 http(s) 网页
const from = (sender, type) => fromOwnPage(sender, chrome.runtime.id, FROM[type]);
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.[MSG.keepTab] != null && from(sender, MSG.keepTab)) keep(msg[MSG.keepTab]);
  if (msg?.[MSG.openDup] && from(sender, MSG.openDup)) {
    const { url, windowId, active } = msg[MSG.openDup];
    if (isWebUrl(url)) chrome.tabs.create({ url, windowId, active }).then((tab) => keep(tab.id));
  }
});

// ---------- 空间 ↔ 标签页分组 ----------
// ---------- 足迹 ----------
// 每个窗口记下当前标签页和最近离开的几个,侧边栏据此在它们左边画越来越淡的竖条(见 logic.js 的 nextTrail)
// 刚关掉的标签页。判断「原来的当前标签页还在不在」不能用 tabs.get:休眠当前标签页时侧边栏先切走、马上休眠它,
// 休眠会换编号,等这里查的时候旧编号已经查不到了,会被当成关掉了而不留足迹(竖条消失又出现)。
// 关掉才会有 onRemoved,换编号没有,所以按这个记
const closedTabs = new Set();
chrome.tabs.onRemoved.addListener((tabId) => {
  closedTabs.add(tabId);
  setTimeout(() => closedTabs.delete(tabId), 60000);
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) =>
  serial(async () => {
    const key = KEY.trail(windowId);
    const rec = (await chrome.storage.session.get(key))[key];
    // 原来的当前标签页刚被关掉(关掉当前标签页时 Chrome 会切到别的),不给它留足迹
    const prevAlive = rec?.active == null || !closedTabs.has(rec.active);
    const now = Date.now();
    // 同时记下离开原来那个标签页的时间,侧边栏的落叶从这时算起
    const left = prevAlive && rec?.active != null && rec.active !== tabId ? { [KEY.seen(rec.active)]: now } : {};
    await chrome.storage.session.set({ [key]: nextTrail(rec, tabId, now, prevAlive), ...left });
  })
);
// 关掉的标签页从足迹里去掉;关掉的窗口整条删掉
chrome.tabs.onRemoved.addListener((tabId, { windowId, isWindowClosing }) =>
  serial(async () => {
    const key = KEY.trail(windowId);
    if (isWindowClosing) return chrome.storage.session.remove(key);
    const rec = (await chrome.storage.session.get(key))[key];
    if (rec?.trail.some((x) => x.id === tabId)) await chrome.storage.session.set({ [key]: { ...rec, trail: rec.trail.filter((x) => x.id !== tabId) } });
  })
);

startGroupSync(serial);

// 命令栏:快捷键(默认 ⌥T,Chrome 不让扩展用 ⌘T,可以在 chrome://extensions/shortcuts 改),或者侧边栏里点「新标签页」
chrome.commands.onCommand.addListener((command, tab) => command === 'open-command-bar' && toggleCommandBar(tab?.windowId));
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.[MSG.openCommand] != null && from(sender, MSG.openCommand)) toggleCommandBar(msg[MSG.openCommand]);
});
watchCommandBar();

// 今日标签自动归档
startArchive();
