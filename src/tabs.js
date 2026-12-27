// 对标签页的操作:打开、关闭、撤销关闭、别名、移到别的空间、搜索栏回车。

import { $ } from './dom.js';
import { t } from './i18n.js';
import { canDiscard, isUnloaded, toUrl } from './logic.js';
import { KEY, MSG } from './protocol.js';
import { markSlept, render, schedule } from './render.js';
import { bind, followSpace, listedTabs, preview, query, replaceTabId, setFollowHeld, setQuery, setRenderHeld, setTabAlias, setTabParent, state, subtreeIds, tabAlias, tabParent, tabSpace, tabs, trail, windowId } from './store.js';
import { ask, closeSearch, pushUndo, toast } from './ui.js';

// 侧边栏里显示着的标签页(收藏、固定标签、标签页列表),按界面上的顺序
function shownTabIds() {
  return [...document.querySelectorAll('[data-kind="fav"], [data-kind="pin"], [data-kind="tab"]')]
    .filter((el) => !el.closest('.pane-ghost'))
    .map((el) => (el.dataset.kind === 'tab' ? +el.dataset.id : bind.get(el.dataset.id)))
    .filter((id) => id != null && tabs.some((x) => x.id === id));
}

// 在侧边栏里关掉当前标签页:先切回刚才所在的标签页(足迹里最近离开、还在侧边栏里显示、这次不关的那个),
// 而不是让 Chrome 跳到右边那个。比如在 A 里点开了 B,关掉 B 就回到 A;连着关就沿着足迹往回走。
// 足迹里没有合适的就照 Chrome 原来的规则。顶部标签栏和 Ctrl/⌘+W 关的不管:要等 Chrome 切完再切回来,会闪一下
export async function returnBeforeClose(ids) {
  // 直接问浏览器哪个是当前标签页:侧边栏里记的可能还没刷新
  const [active] = await chrome.tabs.query({ active: true, windowId });
  if (!active || !ids.has(active.id)) return;
  const shown = new Set(shownTabIds());
  const back = trail.map((x) => x.id).find((id) => !ids.has(id) && shown.has(id));
  if (back != null) await chrome.tabs.update(back, { active: true }).catch(() => {});
}

// 休眠当前标签页时先切到哪个:侧边栏里它下面最近的、不在这批里、醒着的标签页,下面没有就往上找(和关掉当前标签页的感觉一样)。
// 收藏、固定标签、标签页列表按界面上的顺序一起算
function nextTabAfter(tab, skip) {
  const ids = shownTabIds();
  const i = ids.indexOf(tab.id);
  const ok = (id) => id !== tab.id && !skip.has(id);
  // 先找醒着的(切到休眠的会把它唤醒、重新加载,白费);其他都在休眠时才退而求其次
  const awake = (id) => ok(id) && !isUnloaded(tabs.find((x) => x.id === id));
  const order = [...ids.slice(i + 1), ...ids.slice(0, Math.max(i, 0)).reverse()];
  return order.find(awake) ?? order.find(ok) ?? null;
}

// 休眠当前标签页前切到哪个:和关闭时一样,先回到刚才所在的标签页(足迹里最近离开、侧边栏里显示着、
// 不在这批里的,醒着的优先),没有再找侧边栏里它下面的
function switchTarget(tab, skip) {
  const shown = new Set(shownTabIds());
  const ok = (id) => id !== tab.id && !skip.has(id) && shown.has(id);
  const awake = (id) => ok(id) && !isUnloaded(tabs.find((x) => x.id === id));
  const back = trail.map((x) => x.id);
  return back.find(awake) ?? nextTabAfter(tab, skip) ?? back.find(ok) ?? null;
}

// 休眠:让 Chrome 回收这些标签页(页面从内存里卸掉,标签还在,点回去会重新加载)。
// Chrome 不能回收当前标签页:withActive 为真(用户点的就是它、多选里包括它、休眠整个文件夹)时先切走再休眠它;
// 否则(休眠整个空间)跳过当前标签页,不然就得切到别的空间去
export async function discardTabs(list, { withActive = false } = {}) {
  let n = 0;
  const active = withActive && list.find((x) => x.active && !isUnloaded(x));
  // 动效从点下去这一刻就开始(记下这一行现在的底色和阴影,从这里过渡到休眠的样子),
  // 不然切走、换编号、重画这几步会让整行先跳成别的样子再跳回来
  for (const tab of list) if (tab === active || canDiscard(tab)) markSlept(tab.id);
  if (active) {
    const next = switchTarget(active, new Set(list.map((x) => x.id)));
    if (next != null) {
      await chrome.tabs.update(next, { active: true }).catch(() => {});
      active.active = false;
    }
  }
  // 回收时 Chrome 会给标签页换编号:换完、把关系挪到新编号上之前先不重画,否则列表会跳一下
  setRenderHeld(true);
  try {
    for (const tab of list.filter(canDiscard)) {
      const done = await chrome.tabs.discard(tab.id).catch(() => null);
      if (!done) continue;
      n++;
      if (done.id !== tab.id) replaceTabId(done.id, tab.id);
    }
  } finally {
    setRenderHeld(false);
  }
  toast(n ? t('slept', { n }) : t('nothingToSleep'));
  schedule();
}

// 开关自动回收:关掉后 Chrome 的「节省内存」不会回收这个标签页(适合音乐、聊天等要在后台一直运行的页面)。
// 这是 Chrome 记在标签页上的设置,浏览器重启后会恢复成允许
export async function toggleAutoDiscard(tab) {
  const keep = tab.autoDiscardable !== false;
  await chrome.tabs.update(tab.id, { autoDiscardable: !keep }).catch(() => {});
  toast(keep ? t('keepAwakeOn') : t('keepAwakeOff'));
  schedule();
}

// 扩展自己要开的标签页(固定项、撤销、导入):告诉后台不要按相同地址查重
export async function createTab(props) {
  const tab = await chrome.tabs.create(props);
  await chrome.runtime.sendMessage({ [MSG.keepTab]: tab.id }).catch(() => {});
  return tab;
}

export async function focusTab(tab) {
  await chrome.tabs.update(tab.id, { active: true });
  if (tab.windowId !== windowId) await chrome.windows.update(tab.windowId, { focused: true });
}

export async function editTabAlias(tabId) {
  const out = await ask(t('setAliasTitle'), [{ key: 'alias', label: t('alias'), value: tabAlias.get(tabId), placeholder: t('aliasClearHint'), optional: true }]);
  if (!out) return;
  await setTabAlias(tabId, out.alias);
  render();
}

// 连同子标签一起移到另一个空间,并脱离原来的父标签页
export async function moveTabToSpace(tabId, spaceId) {
  const ids = subtreeIds(tabId);
  ids.forEach((id) => tabSpace.set(id, spaceId));
  await chrome.storage.session.set(Object.fromEntries(ids.map((id) => [KEY.space(id), spaceId])));
  await setTabParent(tabId, null);
  render();
}

export function clearTabs() {
  const doomed = listedTabs().filter((t) => !t.active);
  closeWithUndo(doomed, t('cleared', { n: doomed.length }));
}

// 关闭一个标签页;它的子标签会跟着关,所以一起记下来以便撤销
export function closeTab(tab) {
  const kids = listedTabs().filter((t) => tabParent.get(t.id) === tab.id);
  const title = tabAlias.get(tab.id) || tab.title || tab.url;
  return closeWithUndo([tab, ...kids], kids.length ? t('closedTabWithKids', { title, n: kids.length }) : t('closedTab', { title }));
}

// 关闭一批标签页,并在提示条里提供撤销
export async function closeWithUndo(doomed, text) {
  if (!doomed.length) return;
  const ids = new Set(doomed.map((t) => t.id));
  const spaceId = state.activeSpaceId;
  // 用户从分组里拿出来过的(后台记的,见 groups.js):撤销时也要接回去
  const loose = await chrome.storage.session.get(doomed.map((t) => KEY.loose(t.id)));
  // 在用户自己的分组里的(有分组,后台没记成空间的):撤销时 Chrome 重建的就是用户的分组
  const spaceGroups = await chrome.storage.session.get(doomed.map((t) => KEY.group(t.groupId)));
  const saved = doomed
    .map((t) => ({ id: t.id, url: t.url, index: t.index, active: t.active, alias: tabAlias.get(t.id), parent: tabParent.get(t.id), loose: loose[KEY.loose(t.id)], foreign: t.groupId !== -1 && !spaceGroups[KEY.group(t.groupId)] }))
    .sort((a, b) => a.index - b.index);
  // 留下来的标签页如果挂在要关的父标签下,先脱离,免得被连带关闭
  const orphans = tabs.filter((t) => !ids.has(t.id) && ids.has(tabParent.get(t.id))).map((t) => ({ id: t.id, parent: tabParent.get(t.id) }));
  for (const o of orphans) await setTabParent(o.id, null);
  await returnBeforeClose(ids);
  await chrome.tabs.remove([...ids]).catch(() => {});
  pushUndo(text, () => reopenTabs(saved, orphans, spaceId));
}

let reopening = 0; // 正在做的撤销关闭有几个(连按几下 ⌘Z 会同时做)
// 撤销关闭:优先用浏览器的「最近关闭」恢复(保留历史记录和页面状态),找不到的按网址重新打开
async function reopenTabs(saved, orphans, spaceId) {
  // 恢复出来的是前台标签页,落进别的空间折叠着的分组时,Chrome 会先展开那个分组、把前台切到分组里别的标签页,再切到恢复出来的。
  // 以前侧边栏(跟着前台标签页)和后台(当成用户点开了分组)都会切到那个空间,最后又切回来,来回跳一下。
  // 恢复期间两边都不跟,恢复完再按最后的前台标签页定。后台那边:一个一个恢复,每个给 400 毫秒,放回原位、接回关系再留 800 毫秒;
  // 实际快得多,都做完了再说一声,不等满
  reopening++;
  setFollowHeld(true);
  await chrome.runtime.sendMessage({ [MSG.restoring]: 800 + saved.length * 400 }).catch(() => {});
  const focus = await restoreTabs(saved, orphans, spaceId).finally(() => {
    setFollowHeld(false);
    if (--reopening === 0) return chrome.runtime.sendMessage({ [MSG.restored]: true }).catch(() => {});
  });
  // 关掉的是前台标签页、它的空间又不是当前空间:跟过去(恢复时它已经是前台了,不会再有切换事件)
  if (focus != null) followSpace(focus);
  schedule();
}

// 恢复关掉的标签页,接回空间、别名、父子关系,切回该在前台的那个;返回它
async function restoreTabs(saved, orphans, spaceId) {
  // 关掉之后它所在的空间被删了:和删空间时并过去的标签页一样,归到当前空间(横扫预览途中算原来的,同 adoptOrphans)
  const sid = state.spaces.some((s) => s.id === spaceId) ? spaceId : (preview?.from ?? state.activeSpaceId);
  // 这时原来的位置也没意义了,而且可能夹在别的空间的折叠分组中间:放回去会进那个分组,Chrome 为了露出当前标签页把分组展开,
  // 后台当成用户点开了那个空间、切过去。所以不放回原位,由后台放进当前空间的分组
  const backToIndex = sid === spaceId;
  const [current] = await chrome.tabs.query({ active: true, windowId });
  const groupsBefore = new Set((await chrome.tabGroups.query({})).map((g) => g.id));
  const recent = (await chrome.sessions.getRecentlyClosed().catch(() => [])).filter((s) => s.tab);
  const idMap = new Map();
  let focus = current?.id;
  for (const s of saved) {
    const i = recent.findIndex((r) => r.tab.url === s.url);
    let tab = i < 0 ? null : (await chrome.sessions.restore(recent.splice(i, 1)[0].tab.sessionId).catch(() => null))?.tab;
    tab ??= await createTab({ url: s.url, windowId, active: false, ...(backToIndex && { index: s.index }) }).catch(() => null);
    if (!tab) continue;
    idMap.set(s.id, tab.id);
    // 原来在用户自己的分组里:Chrome 给它重建的分组马上记成用户的(g: 为空字符串),和空间同名也不会被后台认成空间的
    if (s.foreign) {
      const { groupId } = await chrome.tabs.get(tab.id).catch(() => ({ groupId: -1 }));
      if (groupId !== -1 && !groupsBefore.has(groupId)) await chrome.storage.session.set({ [KEY.group(groupId)]: '' });
    }
    if (s.active) focus = tab.id;
  }
  // 放回原来的位置(从前往后依次归位)
  if (backToIndex) {
    for (const s of saved) {
      if (idMap.has(s.id)) await chrome.tabs.move(idMap.get(s.id), { index: s.index }).catch(() => {});
    }
  }
  // 它原来的分组已经没了(空间删了,或者关掉的是分组里最后一个)时,Chrome 恢复会照关掉时的样子再建一个同名分组把它放进去。
  // 空间删了或改了名时,后台认不出这个分组,当成别人的分组不管,标签栏里就多出一个孤零零的旧分组。
  // 拿出来,由后台放进它所在空间的分组。恢复前就有的分组(比如别人的分组)不动。
  // 原来在用户自己的分组里的不拿出来:新建的就是用户那个分组,拿出来就没了。
  // 只有一个空间、而且还是原来那个时,后台不管分组(见 groups.js),也不拿
  const keepGroup = backToIndex && state.spaces.length === 1;
  for (const s of keepGroup ? [] : saved) {
    const tab = !s.foreign && idMap.has(s.id) && (await chrome.tabs.get(idMap.get(s.id)).catch(() => null));
    if (tab && tab.groupId !== -1 && !groupsBefore.has(tab.groupId)) await chrome.tabs.ungroup(tab.id).catch(() => {});
  }
  // 空间、别名、父子关系接回去
  const set = {};
  for (const s of saved) {
    const id = idMap.get(s.id);
    if (id == null) continue;
    set[KEY.space(id)] = sid;
    tabSpace.set(id, sid);
    if (s.alias) set[KEY.alias(id)] = s.alias;
    if (s.loose) set[KEY.loose(id)] = 1;
    const parent = idMap.get(s.parent) ?? (tabs.some((t) => t.id === s.parent) ? s.parent : null);
    if (parent != null) set[KEY.parent(id)] = parent;
  }
  for (const o of orphans) if (idMap.has(o.parent)) set[KEY.parent(o.id)] = idMap.get(o.parent);
  await chrome.storage.session.set(set);
  if (focus != null) await chrome.tabs.update(focus, { active: true }).catch(() => {});
  return focus;
}

// 搜索栏回车:跳到第一个匹配项;没有匹配(或 force)时打开网址或搜索
export async function submitSearch(force) {
  const q = query.trim();
  if (!q) return;
  const first = !force && ($('#tabs [data-kind]') || $('#pins [data-kind]') || $('#favs [data-kind]'));
  if (first) first.click();
  else if (toUrl(q)) await chrome.tabs.create({ url: toUrl(q), windowId });
  else await chrome.search.query({ text: q, disposition: 'NEW_TAB' });
  $('#search').value = '';
  setQuery('');
  render();
  closeSearch();
}
