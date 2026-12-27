// 后台:有两个以上空间时,让顶部标签栏和侧边栏保持一致。每个空间在每个窗口里对应一个标签页分组,
// 当前空间的分组展开、其他空间的折叠;收藏的标签页不进分组,放在最左边。
// 顺序以侧边栏为准(见 logic.js 的 buildLayout);在顶部标签栏里拖进别的分组 = 移到那个空间。
// 不是空间的分组(用户自己建的、别的扩展建的)不归本扩展管:
// 里面的标签页不拆分组、不改折叠,整组放在空间分组的最后面;侧边栏里照常显示在它们原来的空间里。
// 用户从分组里拿出来的标签页(取消分组、拖出来)记一个 l: 标记,以后不放回去:它仍属于原来的空间,排在空间的分组左边或右边。
// 又进了分组,标记就删掉。怎么分辨是用户拿的还是自己拿的,见 ours、regrouped。
//
// 只有一个空间时不碰标签栏:不挪标签页、不建也不拆分组、不改分组的名字颜色折叠。分组是用来分开几个空间的,
// 一个空间用不着;刚装上就把用户的标签页全归进一个分组、打乱顺序,用户取消了又放回去,是在帮倒忙。
// 这时只写内部记录:标签页属于哪个空间(以后多了空间,它们要留在原来的空间里),哪些是用户从分组里拿出来的,
// 哪个分组是空间的(以前版本归好的、浏览器恢复的;自动归档靠它分辨是不是别人的分组,见 archive.js)。
// 从几个空间变回一个时收尾一次,见 tidyGroups

import { buildLayout, groupColor, groupOwner, pinnedItems, urlOf } from './logic.js';
import { HAD_SPACES, hasPrefix, KEY, MSG, PREFIX, RESTORE, RESTORE_WINDOW, restoring } from './protocol.js';

// 新标签页(Chrome 自己的,和一些替换了新标签页的扩展用的地址)
const NEW_TAB = /^(chrome|edge):\/\/(newtab|new-tab-page)|^chrome-search:\/\/local-ntp/i;

// 这之前发生的移动、分组变化是自己引起的,不当作用户操作。只往后延,不缩短(侧边栏撤销关闭时要的时间可能更长)
let ownUntil = 0;
const own = (ms = 800) => (ownUntil = Math.max(ownUntil, Date.now() + ms));
const isOwn = () => Date.now() < ownUntil;

// tabId -> 上次同步时它所在的空间。分组和这个不一样、而记录的空间没变 = 用户把它拖进了别的分组
const lastSpace = new Map();

// 下面几样分辨标签页离开、进入分组是用户做的,还是自己排的时候造成的(事件里看不出来)。
// 不看 own() 的时间:那段时间里用户也可能真的在取消分组
// ours:自己正在挪、正在拆的标签页 -> 这一次的记号。放回分组了就拿掉;本来就不该在分组里的,等事件都来过再拿掉;
// 没能放回去的(用户正按着标签页拖,Chrome 不让改)留着:它在分组外面是自己造成的,下次同步照常放回去
const ours = new Map();
const hold = (ids) => {
  const mark = {};
  for (const id of ids) ours.set(id, mark);
};
const letGo = (ids) => ids.forEach((id) => ours.delete(id));
const SETTLE_MS = 3000;
const letGoLater = (ids) => {
  const marks = ids.map((id) => [id, ours.get(id)]);
  setTimeout(() => marks.forEach(([id, mark]) => mark && ours.get(id) === mark && ours.delete(id)), SETTLE_MS);
};
// 自己刚放进分组的标签页 -> 哪个分组(新建的、还不知道编号时是 null):它们进这个分组的事件不算用户放的
const placed = new Map();
// 用户刚拿出来、放进去,还没来得及记下的标签页 -> 排着几次。这时不排这个窗口:照旧的样子排会把用户刚做的改回去
const pending = new Map();
// 上次看到在分组里的标签页。现在不在了、又不是自己拿的、离开的事件还没到:用户刚拿出来
const grouped = new Set();
function interrupted(tabs) {
  if (tabs.some((t) => pending.has(t.id))) return true;
  const gone = tabs.filter((t) => t.groupId === -1 && grouped.has(t.id) && !ours.has(t.id));
  // 只等一次:事件来了自然会再排,万一没有事件,下一次就照常排
  for (const t of gone) grouped.delete(t.id);
  if (gone.length) resync();
  return gone.length > 0;
}
// 刚离开原来窗口的、刚被 Chrome 固定的标签页(这两样也会离开分组,不算取消分组) -> 时间
const detached = new Map();
const pinnedAt = new Map();
// 刚打开的标签页 -> 时间。Chrome 重新打开窗口时,标签页先建出来、再进分组,不是用户放进去的
const born = new Map();
const JUST_MS = 2000;
// 侧边栏在撤销关闭,到这个时间为止标签页进出分组都不算用户做的
let restoringUntil = 0;
export const undoingClose = () => Date.now() < restoringUntil;

// 标签页进了分组(groupId 不是 -1)或离开了分组。排在正在跑的同步后面,到时候再读一次,看它最后停在哪里
// 事件来的时间、那时固定着没有,现在就记下:前面可能排着好几秒的活
function regrouped(tabId, groupId, { windowId, pinned }, serial) {
  const left = groupId === -1;
  const at = Date.now();
  if (left) grouped.delete(tabId);
  if (undoingClose()) return;
  if (left ? ours.has(tabId) : [null, groupId].includes(placed.get(tabId))) return;
  placed.delete(tabId);
  pending.set(tabId, (pending.get(tabId) ?? 0) + 1);
  const done = () => {
    const n = pending.get(tabId) - 1;
    n > 0 ? pending.set(tabId, n) : pending.delete(tabId);
  };
  let waiting = false;
  serial(async () => {
    try {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return;
      if (tab.groupId !== -1) {
        if (left) return;
        ours.delete(tabId);
        if (!(await newOwner(tabId, tab.groupId, at))) return await chrome.storage.session.remove(KEY.loose(tabId));
        // 放进了别的空间的分组:过一会儿还在里面才算。用户拖着标签页经过一个分组时,Chrome 会边拖边改它的分组
        waiting = true;
        setTimeout(() => serial(() => settleIn(tabId, tab.groupId, at).finally(() => (done(), resync()))), STAY_MS);
        return;
      }
      // Chrome 固定、拖到别的窗口也会离开分组,不是取消分组
      const near = (times) => Math.abs((times.get(tabId) ?? 0) - at) < JUST_MS;
      if (!left || pinned || tab.pinned || tab.windowId !== windowId || near(detached) || near(pinnedAt)) return;
      await chrome.storage.session.set({ [KEY.loose(tabId)]: 1 });
    } finally {
      if (!waiting) done();
    }
  });
}

// 用户把标签页放进了别的空间的分组:返回那个空间,不是这种情况返回 null。
// 归属在这里就改,不等同步时拿 lastSpace 比:后台闲着被回收以后 lastSpace 是空的,会把它放回原来的空间。
// 浏览器还在恢复标签页、刚打开的标签页、刚认出来的分组:进分组是 Chrome 做的,不改归属
const STAY_MS = 300;
async function newOwner(tabId, groupId, at) {
  const [{ state }, all] = await Promise.all([chrome.storage.local.get('state'), chrome.storage.session.get(null)]);
  const [cur, owner] = [all[KEY.space(tabId)], all[KEY.group(groupId)]];
  if (restoring(all[RESTORE]) || at < (born.get(tabId) ?? -Infinity) + JUST_MS || at < (learned.get(groupId) ?? -Infinity) + 1000) return null;
  // 绑着收藏、固定项的跟着项走,会被放回去
  if (Object.keys(all).some((k) => hasPrefix(k, PREFIX.bind) && all[k] === tabId)) return null;
  return cur && owner !== cur && state?.spaces.some((s) => s.id === owner) ? owner : null;
}
async function settleIn(tabId, groupId, at) {
  // 等的时候又进出过:由最后那一次来定
  if (pending.get(tabId) > 1) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.groupId !== groupId) return;
  const owner = await newOwner(tabId, groupId, at);
  if (owner) await chrome.storage.session.set({ [KEY.space(tabId)]: owner });
  await chrome.storage.session.remove([KEY.loose(tabId), ...(owner ? [KEY.parent(tabId)] : [])]);
}

// 连续多次同步都没能排好(比如浏览器不按预期移动),先停一会儿,免得来回挪个不停
let busyRuns = 0;
let pausedUntil = 0;
// 安排一次同步(startGroupSync 里设置)。暂停期间的变化都被跳过了,暂停结束时要靠它再排一次
let resync = () => {};

// 从几个空间变回一个(删了空间、撤销了导入、恢复到导入之前):没了的空间的分组原地解散(标签页都留在原位),
// 留下的空间的分组展开,名字、颜色改成这个空间现在的——折叠是因为当时的当前空间是别的;撤销从 Arc 导入以后分组还挂着
// Arc 的名字,而会话存储清空以后(扩展更新、浏览器重启)分组是按名字认的,对不上就被当成别人的分组。
// 只在变回一个的那一次做(看 HAD_SPACES),之后用户自己折叠、空间改名改色都不动分组。
// 只动自己建的分组(groups、deadGroups 里都是有 o: 记录的),拿不准是谁建的一概不动。
// 返回有没有全做成:用户正按着标签页拖的时候 Chrome 不让改,下次同步再来
async function tidyGroups(space, tabs, groups, deadGroups) {
  own();
  const loose = tabs.filter((t) => deadGroups.has(t.groupId)).map((t) => t.id);
  const want = { title: space.name, color: groupColor(space.color), collapsed: false };
  const off = (g) => g.title !== want.title || g.color !== want.color || g.collapsed;
  const jobs = groups.filter(off).map((g) => chrome.tabGroups.update(g.id, want));
  if (loose.length) {
    hold(loose);
    jobs.push(chrome.tabs.ungroup(loose).finally(() => letGoLater(loose)));
  }
  return (await Promise.allSettled(jobs)).every((x) => x.status === 'fulfilled');
}

// tidy:只有一个空间、而且刚从几个空间变回来,要收尾。返回还要不要再来一次(没排好,或者收尾没做成)
async function syncWindow(windowId, state, all, tidy) {
  const set = {};
  const remove = [];
  const allTabs = await chrome.tabs.query({ windowId });
  // 用户刚动过、还没记下:记下以后会再排一次
  if (interrupted(allTabs)) return !!tidy;
  for (const t of allTabs) if (t.groupId !== -1) grouped.add(t.id);
  const nativePinned = allTabs.filter((t) => t.pinned).length;
  const groups = await chrome.tabGroups.query({ windowId });

  // 分组 -> 空间:记过的(见 protocol.js 的 group、made;浏览器重启后分组 id 会变,由 background.js 的 restoreStep 按快照接回来);
  // 没记过的,和某个空间同名就算那个空间的(Chrome 重新打开关掉的窗口、书签栏上存着的分组),但不算自己建的;
  // 都不是就记成用户的,以后改名、新建了同名的空间也不改判。还在等标签页恢复时、恢复出来的分组名字还没到时(unsure),先不下这个结论
  // 同一个空间有好几个分组(比如重启后新标签页先建了一个,恢复上次的标签页时又冒出一个同名的)也都算它的,
  // 只留第一个,其余分组里的标签页会被挪进第一个,空了的分组浏览器自己会删掉
  const spaceIds = new Set(state.spaces.map((s) => s.id));
  const groupSpace = new Map();
  // 原来是某个空间的分组、那个空间已经没了(删了空间、撤销了导入):不算别人的分组,里面的标签页照常管,
  // 会被挪进它们现在所在空间的分组,空了的分组浏览器自己会删(只剩一个空间时不挪,由 tidyGroups 解散)
  const deadGroups = new Set();
  const r = all[RESTORE];
  const waiting = (g) => restoring(r) || (Date.now() < r.boot + RESTORE_WINDOW && r.unsure?.includes(g.id));
  for (const g of groups) {
    let sid = all[KEY.group(g.id)] ?? state.spaces.find((s) => s.name === g.title)?.id ?? (waiting(g) ? null : '');
    // 空间没了:只有自己建的才接着管,不是自己建的这一遍当成用户的。记录留着:空间可能撤销回来
    if (sid && !spaceIds.has(sid) && !all[KEY.made(g.id)]) sid = '';
    if (spaceIds.has(sid)) {
      groupSpace.set(g.id, sid);
      if (all[KEY.group(g.id)] !== sid) set[KEY.group(g.id)] = sid;
    } else if (sid) deadGroups.add(g.id);
    else if (sid === '' && all[KEY.group(g.id)] == null) set[KEY.group(g.id)] = '';
  }
  // 要管的标签页:不是原生固定的,也不在别人的分组里
  const foreign = (t) => t.groupId !== -1 && !groupSpace.has(t.groupId) && !deadGroups.has(t.groupId);
  const tabs = allTabs.filter((t) => !t.pinned && !foreign(t));

  // 绑定到收藏/固定项的标签页
  const itemIds = new Set([...state.favorites, ...state.spaces.flatMap(pinnedItems)].map((i) => i.id));
  const bound = new Set(Object.entries(all).filter(([k]) => hasPrefix(k, PREFIX.bind) && itemIds.has(k.slice(2))).map(([, v]) => v));
  for (const t of tabs) {
    const inGroup = groupSpace.get(t.groupId);
    const cur = all[KEY.space(t.id)];
    if (bound.has(t.id)) continue; // 收藏和固定项的标签页跟着项走,拖到哪里都会被放回去
    if (!spaceIds.has(cur)) {
      // 还没有空间(或空间已删除):在某个空间的分组里就归它(比如重启后浏览器恢复的分组),否则归当前空间
      set[KEY.space(t.id)] = inGroup ?? state.activeSpaceId;
    } else if (inGroup && inGroup !== cur && lastSpace.get(t.id) === cur) {
      // 用户在顶部标签栏里把它拖进了别的空间的分组
      set[KEY.space(t.id)] = inGroup;
      remove.push(KEY.parent(t.id));
    }
  }
  const saveRecords = async () => {
    if (Object.keys(set).length) await chrome.storage.session.set(set);
    if (remove.length) await chrome.storage.session.remove(remove);
    for (const t of tabs) if (!bound.has(t.id)) lastSpace.set(t.id, all[KEY.space(t.id)]);
  };
  Object.assign(all, set);
  for (const k of remove) delete all[k];

  // 只有一个空间:到这里为止,标签栏不碰。归属先存好再收尾,解散到一半后台被回收也不会丢
  if (state.spaces.length === 1) {
    await saveRecords();
    const made = groups.filter((g) => groupSpace.has(g.id) && all[KEY.made(g.id)]);
    return tidy && !(await tidyGroups(state.spaces[0], tabs, made, deadGroups));
  }

  const groupOfSpace = new Map();
  for (const [g, s] of groupSpace) if (!groupOfSpace.has(s)) groupOfSpace.set(s, g);
  const layout = buildLayout(state, all, tabs, groupOfSpace);
  const order = layout.flatMap((c) => c.ids);
  const byId = new Map(tabs.map((t) => [t.id, t]));
  // 空间的标签页放进空间的分组,哪怕窗口里只有一个空间的标签页(收藏的标签页不进分组)。
  // 只是这个空间还没有分组、而它的标签页全是新标签页时先不建:Chrome 会把每个分组都存到书签栏上,
  // 每次打开浏览器(启动时打开新标签页)、临时开个空窗口都建一个的话,书签栏上的同名分组就越积越多。
  // 打开了真正的网页(或者恢复了上次的标签页)再建
  const isNewTab = (id) => NEW_TAB.test(byId.get(id).url || byId.get(id).pendingUrl || '');
  // 用户拿出来的(c.out)不进分组
  const wantGroup = (c) => (c.spaceId == null || c.out ? -1 : (groupOfSpace.get(c.spaceId) ?? (c.ids.every(isNewTab) ? -1 : undefined)));
  // 排好了 = 要管的标签页按顺序排在前面,别人的分组整组在最后面
  const strip = allTabs.filter((t) => !t.pinned).map((t) => t.id);
  const settled =
    strip.slice(0, order.length).join() === order.join() &&
    layout.every((c) => c.ids.every((id) => byId.get(id).groupId === (wantGroup(c) ?? NaN)));

  if (!settled) {
    own(2000);
    // 先把分组不对的拿出来,再从左到右一块块放好、分好组。别人的分组会被挤到最后面,但不会被拆开
    const wrong = layout.flatMap((c) => c.ids.filter((id) => byId.get(id).groupId !== -1 && byId.get(id).groupId !== wantGroup(c)));
    if (wrong.length) {
      hold(wrong);
      await chrome.tabs.ungroup(wrong).catch(() => {});
    }
    let index = nativePinned;
    for (const c of layout) {
      // 这一块已经在位、分组也对的不动它:别的空间变了不用把它也重排一遍,用户这时正在动它也不会被改回去
      const now = await chrome.tabs.query({ windowId });
      const there = now.slice(index, index + c.ids.length);
      // 排到一半用户拿出、放进了标签页:停下,记下以后会再排一次
      if (interrupted(now.filter((t) => c.ids.includes(t.id)))) {
        await saveRecords();
        return false;
      }
      const want = wantGroup(c);
      index += c.ids.length;
      if (there.length === c.ids.length && there.every((t, i) => t.id === c.ids[i] && t.groupId === want)) {
        want === -1 ? letGoLater(c.ids) : letGo(c.ids);
        continue;
      }
      hold(c.ids);
      await chrome.tabs.move(c.ids, { index: index - c.ids.length }).catch(() => {});
      if (want === -1) {
        await chrome.tabs.ungroup(c.ids).catch(() => {});
        letGoLater(c.ids);
      } else {
        const existing = groupOfSpace.get(c.spaceId);
        const alive = existing != null && (await chrome.tabGroups.get(existing).catch(() => null));
        for (const t of c.ids) placed.set(t, alive ? existing : null);
        setTimeout(() => c.ids.forEach((t) => placed.delete(t)), SETTLE_MS);
        const id = await chrome.tabs
          .group(alive ? { tabIds: c.ids, groupId: existing } : { tabIds: c.ids, createProperties: { windowId } })
          .catch(() => null);
        if (id == null) {
          // 没放进去:本来就在分组里、没被拿出来的不用留着记号
          const now = await chrome.tabs.query({ windowId });
          letGo(now.filter((t) => t.groupId !== -1 && c.ids.includes(t.id)).map((t) => t.id));
        } else {
          letGo(c.ids);
          for (const t of c.ids) {
            grouped.add(t);
            if (placed.has(t)) placed.set(t, id);
          }
          groupOfSpace.set(c.spaceId, id);
          // 新建的马上记下是自己建的:后台随时可能被回收,来不及记的话这个分组就成了用户的
          if (!alive) await chrome.storage.session.set({ [KEY.group(id)]: c.spaceId, [KEY.made(id)]: 1 });
        }
      }
    }
    own();
  }

  // 分组的名字、颜色、折叠状态跟着空间走
  for (const space of state.spaces) {
    const id = groupOfSpace.get(space.id);
    if (id == null) continue;
    const g = await chrome.tabGroups.get(id).catch(() => null);
    if (!g) continue;
    const want = { title: space.name, color: groupColor(space.color), collapsed: space.id !== state.activeSpaceId };
    if (g.title !== want.title || g.color !== want.color || g.collapsed !== want.collapsed) {
      own();
      // 含有当前标签页的分组浏览器不让折叠,等切到别的标签页后下次再折
      await chrome.tabGroups.update(id, want).catch(() => chrome.tabGroups.update(id, { title: want.title, color: want.color }).catch(() => {}));
    }
  }

  await saveRecords();
  return !settled;
}

async function syncAll() {
  if (Date.now() < pausedUntil) return;
  const [{ state }, all] = await Promise.all([chrome.storage.local.get('state'), chrome.storage.session.get(null)]);
  if (!state?.spaces?.length) return;
  const many = state.spaces.length > 1;
  if (many && !all[HAD_SPACES]) await chrome.storage.session.set({ [HAD_SPACES]: 1 });
  const tidy = !many && !!all[HAD_SPACES];
  let moved = false;
  for (const w of await chrome.windows.getAll({ windowTypes: ['normal'] })) moved = (await syncWindow(w.id, state, all, tidy)) || moved;
  // 所有窗口都收完尾才删标记
  if (tidy && !moved) await chrome.storage.session.remove(HAD_SPACES);
  busyRuns = many && moved ? busyRuns + 1 : 0;
  if (busyRuns >= 5) {
    console.warn('Perch: 标签页分组多次没能排好,暂停 10 秒');
    pausedUntil = Date.now() + 10000;
    busyRuns = 0;
    // 比如一下恢复几十个标签页:一个个建出来、休眠时又一个个换编号,很容易连着几次没排好。
    // 暂停期间的变化都跳过了,结束时不再排一次的话,要等下一次标签页变化才会分组
    setTimeout(() => resync(), 10050);
  }
}

// 用户在顶部标签栏里拖动了标签页:拖离父标签页(左边不是父标签或兄弟标签)就不再是子标签
async function userMoved(tabId, { windowId, toIndex }) {
  const parent = (await chrome.storage.session.get(KEY.parent(tabId)))[KEY.parent(tabId)];
  if (parent == null) return;
  // 拖到了最左边(toIndex 为 0):左边没有标签页,当然也就离开了父标签页。index 不能传负数,否则 tabs.query 会报错
  const [left] = toIndex > 0 ? await chrome.tabs.query({ windowId, index: toIndex - 1 }) : [];
  const leftParent = left && (await chrome.storage.session.get(KEY.parent(left.id)))[KEY.parent(left.id)];
  if (left?.id !== parent && leftParent !== parent) await chrome.storage.session.remove(KEY.parent(tabId));
}

// 重启后刚按快照认出来的分组 -> 认出来的时间
const learned = new Map();

// 用户在顶部标签栏里展开了别的空间的分组:切到那个空间。at 是事件来的时间:
// Chrome 恢复分组时也会报一串“没折叠”,那时还不知道是谁的分组;排到这里时已经认出来了的话,不能当成用户点开的
async function userExpanded(group, at) {
  if (at < (learned.get(group.id) ?? -Infinity) + 1000) return;
  const { state } = await chrome.storage.local.get('state');
  const sid = (await chrome.storage.session.get(KEY.group(group.id)))[KEY.group(group.id)];
  if (!state || !sid || sid === state.activeSpaceId || !state.spaces.some((s) => s.id === sid)) return;
  state.activeSpaceId = sid;
  await chrome.storage.local.set({ state });
  const [recent] = (await chrome.tabs.query({ groupId: group.id })).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  if (recent) await chrome.tabs.update(recent.id, { active: true });
}

// 没有快照可以对(第一次装上、快照还没存过):现在已有的分组都记成用户的,哪怕和空间同名。
// 这次启动以后自己建的除外;同步先跑了、按名字认成空间的也改回来
export async function disownGroups() {
  const all = await chrome.storage.session.get(null);
  const before = (await chrome.tabGroups.query({})).filter((g) => !all[KEY.made(g.id)]);
  if (before.length) await chrome.storage.session.set(Object.fromEntries(before.map((g) => [KEY.group(g.id), ''])));
}

// 重启、更新后把「分组是谁的」也接回来(background.js 的 restoreStep 用):看对上了快照的标签页现在在哪个分组里,按它们原来在谁的分组里算(见 logic.js 的 groupOwner)。
// 每个标签页只算它恢复出来以后第一次进的那个分组:后来用户又挪去了别的分组,不能拿原来的说法算
// r 是恢复进度(seats、judged 记在里面),tabs 是现在所有的标签页;返回要存的记录,没有新的返回 null
export async function ownGroups(r, tabs, spaces) {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const seats = (r.seats ??= {}); // 快照下标 → 分组
  const judged = (r.judged ??= {}); // 在这里判过的分组
  const changed = new Set();
  for (const [pos, id] of Object.entries(r.claimed)) {
    const g = byId.get(id)?.groupId ?? -1;
    if (pos in seats || g === -1) continue;
    seats[pos] = g;
    changed.add(g);
  }
  // 上次看的时候名字还没到的,再看一次
  for (const id of r.unsure ?? []) changed.add(id);
  if (!changed.size) return null;
  const set = {};
  r.unsure = [];
  const [groups, all] = await Promise.all([chrome.tabGroups.query({}), chrome.storage.session.get(null)]);
  for (const id of changed) {
    const group = groups.find((g) => g.id === id);
    // 后台这次启动以后自己新建的,本来就知道
    if (!group || (!judged[id] && all[KEY.made(id)])) continue;
    const entries = Object.keys(seats).filter((pos) => seats[pos] === id).map((pos) => r.tabs[pos]);
    // Chrome 先恢复分组、后给名字:没有名字对不了,等名字来了再看(tabGroups.onUpdated)
    if (!group.title && entries.some((e) => e.g != null)) {
      r.unsure.push(id);
      continue;
    }
    const ids = new Set(Object.values(r.claimed));
    const strangers = tabs.filter((t) => t.groupId === id && !ids.has(t.id) && !NEW_TAB.test(urlOf(t))).length;
    const owner = groupOwner(entries, { old: r.old, strangers, group, spaces });
    if (!owner) continue;
    judged[id] = 1;
    learned.set(id, Date.now());
    set[KEY.group(id)] = owner.space;
    set[KEY.made(id)] = owner.made ? 1 : 0;
  }
  return set;
}

export function startGroupSync(serial) {
  let timer;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => serial(syncAll), 150);
  };
  resync = schedule;
  for (const ev of ['onCreated', 'onRemoved', 'onAttached', 'onDetached', 'onActivated']) chrome.tabs[ev].addListener(schedule);
  // 标签页进出了分组:分辨是不是用户做的,是的话记下或删掉标记
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => 'groupId' in info && regrouped(tabId, info.groupId, tab, serial));
  chrome.tabs.onUpdated.addListener((tabId, info) => info.pinned && pinnedAt.set(tabId, Date.now()));
  chrome.tabs.onCreated.addListener((tab) => tab && born.set(tab.id, Date.now()));
  chrome.tabs.onDetached.addListener((tabId) => detached.set(tabId, Date.now()));
  chrome.tabs.onRemoved.addListener((tabId) => [ours, placed, grouped, detached, pinnedAt, born].forEach((m) => m.delete(tabId)));
  // 网址变了也要排:只有新标签页时没建分组,打开了真正的网页就该建了
  chrome.tabs.onUpdated.addListener((_, info) => ('groupId' in info || 'pinned' in info || 'url' in info) && schedule());
  chrome.tabs.onMoved.addListener((tabId, info) => {
    if (!isOwn()) serial(() => userMoved(tabId, info));
    schedule();
  });
  chrome.tabGroups.onUpdated.addListener((group) => {
    const at = Date.now();
    if (!isOwn() && !group.collapsed) serial(() => userExpanded(group, at));
    schedule();
  });
  // 整组挪到别的窗口也会报这个,编号不变:等一会儿再看,真的没了才删记录
  chrome.tabGroups.onRemoved.addListener(({ id }) =>
    setTimeout(
      () =>
        serial(async () => {
          if (!(await chrome.tabGroups.get(id).catch(() => null))) await chrome.storage.session.remove([KEY.group(id), KEY.made(id)]);
        }),
      1000
    )
  );
  // 侧边栏撤销关闭前先说一声:恢复出来的标签页是前台标签页,落进别的空间折叠着的分组时 Chrome 会自动展开那个分组,
  // 不是用户点开的,别切空间(要不要切由侧边栏定)。代价是这一小段时间里用户真去点开分组也不算。
  // 做完了它再说一声(restored):留半秒等恢复引起的事件都到,之后用户取消分组就算数
  // 监听函数不能写成 async(见 events.js 命令栏那条)
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.[MSG.restored]) restoringUntil = Math.min(restoringUntil, Date.now() + 500);
    if (msg?.[MSG.restoring] == null) return;
    own(msg[MSG.restoring]);
    restoringUntil = Math.max(restoringUntil, Date.now() + msg[MSG.restoring]);
    reply(true);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    // 空间设置、空间归属、绑定、父子关系变了都要重排;分组记录和查重标记的变化不用
    const keys = Object.keys(changes);
    const relevant = [PREFIX.space, PREFIX.bind, PREFIX.parent, PREFIX.loose];
    if ((area === 'local' && changes.state) || (area === 'session' && keys.some((k) => relevant.some((p) => hasPrefix(k, p))))) schedule();
  });
  schedule();
  // 等标签页恢复的那段时间里没下结论的分组,过了以后再看一遍
  setTimeout(schedule, RESTORE_WINDOW + 1500);
}
