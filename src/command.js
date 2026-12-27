// 命令栏(Arc 的 ⌘T):搜打开的标签页、固定项和收藏、历史记录、几个动作;输入网址直接打开,否则用默认搜索引擎搜。
// 它是后台打开的一个小窗口(src/cmdwindow.js)。地址里的 win 是在哪个窗口上打开的——这里的「当前窗口」是命令栏自己,
// 所以所有操作都对 win 那个窗口做。固定项、切空间这些要用那个窗口侧边栏里的状态,发消息让它执行(src/commands.js);
// 那个窗口没开侧边栏时,这里自己简单处理

import { faviconFor, h, icon } from './dom.js';
import { applyStaticText, setLangPref, t } from './i18n.js';
import { searchHistory } from './histsearch.js';
import { addressOf, CJK, isAway, isFolder, rankCommand, splitMatch, toUrl } from './logic.js';
import { ICONS_KEY, iconKey, pickIcon } from './icons.js';
import { hasPrefix, KEY, MSG, PREFIX } from './protocol.js';

const params = new URLSearchParams(location.search);
const me = await chrome.windows.getCurrent();
const origin = +params.get('win') || (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;

const [stored, session, allTabs, originWin] = await Promise.all([
  chrome.storage.local.get(['state', 'lang', 'archive', ICONS_KEY]),
  chrome.storage.session.get(null),
  chrome.tabs.query({ windowType: 'normal' }),
  chrome.windows.get(origin).catch(() => null),
]);
// 用户让 Perch 在无痕模式下运行时,上面拿到的是普通和无痕两边的全部标签页。命令栏只列和打开它的那个窗口同一边的:
// 普通窗口里不出现无痕窗口的标签页,反过来也一样。命令栏小窗口自己总是普通窗口,所以看的是 win 那个窗口;取不到时按普通窗口算
const sideTabs = allTabs.filter((x) => !!x.incognito === !!originWin?.incognito);
setLangPref(stored.lang);
applyStaticText();
const state = stored.state ?? { spaces: [], favorites: [] };
const active = state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0];
// 命令栏的底色跟着当前空间
if (active) document.documentElement.style.setProperty('--accent', active.color);

// 绑定到收藏/固定项的标签页不单独列(列它的收藏/固定项),免得同一个网页出现两次
const boundTabs = new Set(Object.entries(session).filter(([k]) => hasPrefix(k, PREFIX.bind)).map(([, v]) => v));
const spaceOfTab = new Map(Object.entries(session).filter(([k]) => hasPrefix(k, PREFIX.space)).map(([k, v]) => [+k.slice(2), v]));
const spaceName = (id) => state.spaces.find((s) => s.id === id)?.name;
const host = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
};

// 不随输入变的候选:标签页、收藏和固定项、动作
const tabRows = sideTabs
  .filter((x) => x.windowId !== me.id && !boundTabs.has(x.id))
  .map((x) => ({ ...x, title: session[KEY.hint(x.id)] ?? x.title }))
  .map((x) => ({ group: 'tab', texts: [x.title, x.url], recency: x.lastAccessed, title: x.title || x.url, sub: spaceName(spaceOfTab.get(x.id)) ?? host(x.url), hostSub: !spaceName(spaceOfTab.get(x.id)), img: x.favIconUrl && /^(https?|data):/.test(x.favIconUrl) ? x.favIconUrl : faviconFor(x.url), cmd: { action: 'tab', tabId: x.id, tabWindowId: x.windowId } }));
// 收藏、固定项的图标和侧边栏里选法一样(icons.js):绑定的标签页自己的 → 从 Arc 带过来的 → Chrome 存的。
// 绑定的标签页也只认同一边的:绑在另一边标签页上的,图标按没开着算,不露出那边的网页
const tabById = new Map(sideTabs.map((x) => [x.id, x]));
const arcIcons = stored[ICONS_KEY] ?? {};
const itemIcon = (item) => {
  const tab = tabById.get(session[KEY.bind(item.id)]);
  return pickIcon({ url: item.url, tab, away: !!tab && isAway(item.url, tab.url || tab.pendingUrl), arc: arcIcons[iconKey(item.url)] }, faviconFor);
};
const itemRow = (item, sub) => ({ group: 'item', texts: [item.alias, item.title, item.url], title: item.alias || item.title, sub, img: itemIcon(item), cmd: { action: 'item', itemId: item.id, url: item.url } });
const itemRows = [
  ...state.favorites.map((i) => itemRow(i, t('cmdFav'))),
  ...state.spaces.flatMap((s) => s.pinned.flatMap((x) => (isFolder(x) ? x.items.map((i) => itemRow(i, `${s.name} · ${x.name}`)) : [itemRow(x, s.name)]))),
];
const action = (label, cmd, extra = {}) => ({ group: 'action', texts: [label, ...(extra.keywords ?? [])], title: label, sub: extra.sub, ico: extra.ico ?? 'plus', cmd, ...extra });
const actionRows = [
  ...state.spaces
    .filter((s) => s.id !== active?.id)
    .map((s) => action(t('cmdSwitchTo', { name: s.name }), { action: 'space', spaceId: s.id }, { keywords: [s.name, 'space'], dot: s.color, emoji: s.emoji, sub: t('cmdSpace') })),
  action(t('newTab'), { action: 'newTab' }, { keywords: ['new tab'] }),
  action(t('newSpace'), { action: 'newSpace' }, { keywords: ['new space'] }),
  action(t('cmdClear'), { action: 'clear' }, { keywords: ['clear', 'tidy'], ico: 'closeBelow' }),
  action(t('cmdCopyUrl'), null, { keywords: ['copy url', 'link'], ico: 'external', local: copyUrl }),
];

// 自动归档关掉的(见 src/archive.js):输入了东西才列,点了在原来的空间重新打开
const archiveRows = (stored.archive ?? []).map((a) => ({ group: 'archive', texts: [a.title, a.url], recency: a.at, title: a.title || a.url, sub: `${t('cmdArchived')} · ${host(a.url)}`, img: a.icon && /^(https?|data):/.test(a.icon) ? a.icon : faviconFor(a.url), cmd: { action: 'archive', entry: a, url: a.url } }));

let history = [];
let rows = [];
let sel = 0;
// 输入框空着时按过上下键:回车打开选中的那一项;没按过就是开一个空白的新标签页(和 Arc 一样)
let moved = false;
let historySeq = 0;

const input = document.getElementById('q');
const list = document.getElementById('list');

function rowEl(r, i) {
  const lead = r.img
    ? h('img', { class: 'icon', src: r.img, alt: '', draggable: false })
    : r.emoji
      ? h('span', { class: 'emoji' }, r.emoji)
      : r.dot
        ? h('span', { class: 'dot', style: `background:${r.dot}` })
        : icon(r.ico ?? 'plus');
  // 结果里和搜索词一样的那一段加粗(第一行「打开 / 搜索」不标);右边写的是网站名、而标题里已经有它时,不再重复写(空间名照写)
  const hit = r.group && splitMatch(r.title, input.value);
  const sub = r.sub && !(r.hostSub && String(r.title).includes(r.sub)) ? r.sub : null;
  return h(
    'div',
    { class: 'row' + (i === sel ? ' sel' : ''), role: 'option', data: { i } },
    lead,
    h('span', { class: 'title' }, ...(hit ? [hit[0], h('mark', { class: CJK.test(hit[1]) && 'cjk' }, hit[1]), hit[2]] : [r.title])),
    sub && h('span', { class: 'sub' }, sub),
    h('span', { class: 'enter' }, '↵')
  );
}

// 比较两个网址是不是同一个网页:规范一下再比(github.com 和 github.com/、带不带 www. 算同一个);不是网页的返回 null
function sameAddress(u) {
  try {
    return addressOf(new URL(u).href)?.replace(/^(https?:\/\/)www\./i, '$1') ?? null;
  } catch {
    return null;
  }
}

function paint() {
  const q = input.value;
  const { top, groups } = rankCommand(q, [...tabRows, ...itemRows, ...history, ...archiveRows, ...actionRows]);
  // 「打开」(输入的像网址)或「搜索」那一行:搜索时有很匹配的结果,结果排第一、搜索排第二;
  // 输入的是网址时「打开」排第一,回车就打开输入的地址,不会去了另一个只是开头一样的网页
  const url = q.trim() && toUrl(q.trim());
  // 最佳匹配就是这个网址(开着的标签页、固定项、历史里的同一个地址)时,不再多列一行「打开」:回车选它就到那里。
  // chrome://、about: 这类没有网页地址(addressOf 为空),不算相同
  const address = sameAddress(url);
  const sameUrl = !!address && !!top && sameAddress(top.cmd?.url ?? top.texts?.[1]) === address;
  const first = q.trim() && !sameUrl ? [url ? { title: t('cmdOpen', { url }), ico: 'external', cmd: { action: 'url', url } } : { title: t('cmdSearch', { q: q.trim() }), ico: 'search', cmd: { action: 'search', text: q.trim() } }] : [];
  const heads = { tab: q.trim() ? t('cmdTabs') : t('cmdRecent'), item: t('cmdItems'), history: t('cmdHistory'), archive: t('cmdArchived'), action: t('cmdActions') };
  rows = [];
  const out = [];
  const push = (r) => (out.push(rowEl(r, rows.length)), rows.push(r));
  if (url) first.forEach(push);
  if (top) {
    out.push(h('div', { class: 'group' }, t('cmdTop')));
    push(top);
  }
  if (!url) first.forEach(push);
  for (const g of groups) {
    if (!g.list.length) continue;
    out.push(h('div', { class: 'group' }, heads[g.group]));
    g.list.forEach(push);
  }
  sel = Math.min(sel, Math.max(0, rows.length - 1));
  list.replaceChildren(...(out.length ? out : [h('div', { class: 'empty' }, t('cmdNothing'))]));
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}

// 历史记录要等查询结果:输入两个字以上才查,停一下再查;已经开着的、已经是收藏/固定项的不列
let historyTimer;
function loadHistory() {
  clearTimeout(historyTimer);
  const q = input.value.trim();
  if (q.length < 2) return (history = []);
  const mine = ++historySeq;
  historyTimer = setTimeout(async () => {
    const found = await searchHistory(q, { startTime: Date.now() - 30 * 86400000, maxResults: 30 });
    if (mine !== historySeq) return;
    const known = new Set([...sideTabs.map((x) => addressOf(x.url) ?? x.url), ...itemRows.map((r) => addressOf(r.cmd.url) ?? r.cmd.url)]);
    history = found
      .filter((x) => x.url && !known.has(addressOf(x.url) ?? x.url))
      .map((x) => ({ group: 'history', texts: [x.title, x.url], recency: x.lastVisitTime, title: x.title || x.url, sub: host(x.url), hostSub: true, img: faviconFor(x.url), cmd: { action: 'url', url: x.url } }));
    paint();
  }, 120);
}

async function run(r) {
  if (!r) return;
  try {
    if (r.local) await r.local();
    else {
      const d = { windowId: origin, ...r.cmd };
      const handled = await chrome.runtime.sendMessage({ [MSG.command]: d }).catch(() => undefined);
      if (!handled) await fallback(d);
    }
  } catch (e) {
    console.error(e);
  } finally {
    // 切到别的窗口里的标签页:焦点留在那个窗口,不拉回原来的窗口
    close(r.cmd?.action !== 'tab' || r.cmd.tabWindowId === origin);
  }
}

// 那个窗口没开侧边栏:自己简单处理
async function fallback(d) {
  const windowId = origin;
  if (d.action === 'tab') {
    await chrome.tabs.update(d.tabId, { active: true }).catch(() => {});
    await chrome.windows.update(d.tabWindowId, { focused: true }).catch(() => {});
  } else if (d.action === 'item' || d.action === 'url') await chrome.tabs.create({ url: d.url, windowId });
  else if (d.action === 'archive') {
    await chrome.tabs.create({ url: d.url, windowId });
    const { archive = [] } = await chrome.storage.local.get('archive');
    const i = archive.findIndex((a) => a.url === d.entry.url && a.at === d.entry.at);
    if (i >= 0) archive.splice(i, 1);
    await chrome.storage.local.set({ archive });
  }
  else if (d.action === 'newTab') await chrome.tabs.create({ windowId });
  else if (d.action === 'search') {
    const tab = await chrome.tabs.create({ windowId });
    await chrome.search.query({ text: d.text, tabId: tab.id });
  } else if (d.action === 'space') {
    // 后台会跟着把标签页分组折叠、展开
    await chrome.storage.local.set({ state: { ...state, activeSpaceId: d.spaceId } });
  }
}

async function copyUrl() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: origin });
  if (tab?.url) await navigator.clipboard.writeText(tab.url).catch(() => {});
}

// 关上:焦点还给原来的窗口(refocus 为假时不还)。命令栏是小窗口就关窗口;当成普通标签页打开时(测试)关这个标签页
async function close(refocus = true) {
  if (refocus) await chrome.windows.update(origin, { focused: true }).catch(() => {});
  if (me.type === 'popup') chrome.windows.remove(me.id).catch(() => {});
  else window.close();
}

input.addEventListener('input', () => {
  sel = 0;
  moved = false;
  loadHistory();
  paint();
});
input.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) (sel = Math.min(rows.length - 1, sel + 1)), (moved = true);
  else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) (sel = Math.max(0, sel - 1)), (moved = true);
  else if (e.key === 'Enter') return e.preventDefault(), run(input.value.trim() || moved ? rows[sel] : { cmd: { action: 'newTab' } });
  else if (e.key === 'Escape') return e.preventDefault(), close();
  else return;
  e.preventDefault();
  paint();
});
list.addEventListener('mousemove', (e) => {
  const i = e.target.closest('.row')?.dataset.i;
  if (i == null || +i === sel) return;
  sel = +i;
  for (const el of list.querySelectorAll('.row')) el.classList.toggle('sel', +el.dataset.i === sel);
});
list.addEventListener('click', (e) => {
  const i = e.target.closest('.row')?.dataset.i;
  if (i != null) run(rows[+i]);
});
paint();
input.focus();
