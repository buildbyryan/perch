// 把状态画到页面上。状态变了就整体重画,没有局部更新。

import { $, faviconFor, h, icon, tabIcon } from './dom.js';
import { arcIcons, forgetIcons } from './arcicons.js';
import { iconKey, itemIconSources, shouldForget } from './icons.js';
import { setItemIcon } from './favretry.js';
import { favColumns, isAway, isFolder, isUnloaded, pinnedItems, sleptFor, stripMotionStyles, TRAIL_SHOW, TRAIL_TTL, trailLeft } from './logic.js';
import { currentLang, formatDuration, t } from './i18n.js';
import { applyCursor } from './keys.js';
import { refreshLeaves } from './leaves.js';
import { refreshHistory } from './history.js';
import { recentMenu, settingsMenu } from './menus.js';
import { addSpace } from './spaces.js';
import { beginSlide, currentSlide, growHeight, layoutRect, LIST_MS, offsetVelocity, placeSpaceMark, playSlide, reduceMotion, revealIn, revealing, slideIn, spaceMark, SPRING, stretchIn, syncSpaceMark } from './motion.js';
import { activeSpace, bind, dragging, INPAGE, matches, passive, pressing, query, refreshTabs, renderHeld, renderPending, setRenderPending, state, tabAlias, tabReplacedHooks, tabSlept, tabs, trail, visibleTabs } from './store.js';

// 开了保持唤醒(不会被 Chrome 自动回收)的标签页:一把小锁,悬停说明是什么意思
const keepAlive = (tab, cls) => tab?.autoDiscardable === false && h('span', { class: cls, title: t('keepAwakeTip') }, icon('lock'));

// 行右侧的「休眠」按钮,和关闭按钮一样只在鼠标移上去时出现
const freeButton = () => h('button', { class: 'btn x', title: t('sleep'), data: { act: 'discard' } }, icon('sleep'));

// 标签页列表里休眠的标签页:行尾显示休眠了多久(收藏和固定标签不显示),鼠标提示里写完整的时间。重启后还没加载的没有记录,只提示「还没加载」
const sleptAt = (tab) => (isUnloaded(tab) ? tabSlept.get(tab.id) : undefined);
const sleptLabel = (tab) => {
  const since = sleptAt(tab);
  return since != null && h('span', { class: 'slept', data: { since } }, formatDuration(sleptFor(since)));
};
function sleptTip(tab) {
  if (!isUnloaded(tab)) return '';
  const since = sleptAt(tab);
  if (since == null) return '\n' + t('notLoadedTip');
  const at = new Date(since).toLocaleString(currentLang() === 'zh' ? 'zh-CN' : 'en', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return '\n' + t('sleptTip', { duration: formatDuration(sleptFor(since)), at });
}

// 足迹:最近离开的几个标签页左边(收藏是底部)画一道主题色的线,每个各自倒计时 10 分钟,
// 线从两头往中间缩短、同时变淡,到 0 消失。缩短是一段 10 分钟的 CSS 动画(fp-life),
// 用负的 animation-delay(--fp-age)从「已经离开多久」接着播,所以重画后也连贯,不用定时去改。
// 另外两段短动效:新出现的从中间长出来(fp-grow),切回去或被挤掉的从当前长度缩短淡出(fp-out)。
// 切标签页时列表会连着重画好几次,这两段从哪儿开始记在这里,重画后接着播,不会从头来或被掐断
const trailShown = new Map(); // tabId -> { at, start }:at 离开的时间,start 开始长出来的时间
const trailOut = new Map(); // tabId -> { left, start }:正在缩短淡出的,left 是开始缩时还剩多少
let trailTimer;
const GROW_MS = 450;
// 标签页换了编号(休眠时 Chrome 会换):足迹的动画进度跟过去,不然会当成新足迹重新长一遍
tabReplacedHooks.push((added, removed) => {
  for (const map of [trailShown, trailOut]) {
    if (map.has(removed)) map.set(added, map.get(removed));
    map.delete(removed);
  }
});
const OUT_MS = 300;
// 切空间时滑走的旧内容(幻影)里的元素不算:足迹、休眠动效都不加也不去掉,它保持复制时的样子滑走就好
const live = (sel) => [...document.querySelectorAll(sel)].filter((el) => !el.closest('.pane-ghost'));
const trailEls = (itemOf, tabId) => {
  const item = itemOf.get(tabId);
  return live(item ? `[data-kind="pin"][data-id="${item}"], [data-kind="fav"][data-id="${item}"]` : `[data-kind="tab"][data-id="${tabId}"]`);
};
// 休眠动效:点下去那一刻起,这一行从当时的样子(悬停的底色,或者当前标签页的白卡片和阴影)
// 慢慢过渡到休眠的样子;图标缩一下再变淡、标题变暗,旁边飘起一个「z」。
// 中间会切走、换编号、连着重画好几次,开始时间和起始样子记在这里,重画后用负的 animation-delay 接着播
const sleepAnim = new Map(); // tabId -> { start, bg, shadow }
const SLEEP_MS = 900;
export function markSlept(tabId) {
  const el = trailEls(new Map([...bind].map(([itemId, id]) => [id, itemId])), tabId)[0];
  const cs = el && getComputedStyle(el);
  sleepAnim.set(tabId, { start: Date.now(), bg: cs?.backgroundColor ?? 'transparent', shadow: cs?.boxShadow ?? 'none' });
  refreshSleepAnim();
  // 播完把类名去掉(之后没有重画的话也要去)
  setTimeout(refreshSleepAnim, SLEEP_MS + 50);
}
tabReplacedHooks.push((added, removed) => {
  if (sleepAnim.has(removed)) sleepAnim.set(added, sleepAnim.get(removed));
  sleepAnim.delete(removed);
});
function refreshSleepAnim() {
  for (const el of live('.just-slept')) el.classList.remove('just-slept');
  const now = Date.now();
  const itemOf = new Map([...bind].map(([itemId, tabId]) => [tabId, itemId]));
  for (const [id, a] of sleepAnim) {
    if (now - a.start >= SLEEP_MS) {
      sleepAnim.delete(id);
      continue;
    }
    for (const el of trailEls(itemOf, id)) {
      el.classList.add('just-slept');
      el.style.setProperty('--sleep-delay', `${a.start - now}ms`);
      el.style.setProperty('--sleep-bg', a.bg);
      el.style.setProperty('--sleep-shadow', a.shadow);
    }
  }
}

// 点了开在别的窗口里的收藏/固定标签:这一项往右冲一下再弹回,小窗口标记往右滑并变成主题色,表示「去另一个窗口了」。
// 焦点会跳去别的窗口、本窗口可能紧接着重画,开始时间记在这里,重画后接着播
const jumpAnim = new Map(); // itemId -> 开始时间
const JUMP_MS = 500;
// 跳完之后、鼠标动之前,这一项保持点下去时的悬停样子:焦点去了别的窗口,本窗口的悬停判断不一定还在,
// 不定住的话鼠标没动减号也会消失
const holdHover = new Set();
// 内容在鼠标底下动(比如这次往右冲)时浏览器也会补发一个位置没变的 mousemove,不算
let lastMouse = null;
addEventListener('mousemove', (e) => {
  const moved = !lastMouse || Math.hypot(e.screenX - lastMouse.x, e.screenY - lastMouse.y) > 2;
  lastMouse = { x: e.screenX, y: e.screenY };
  if (!holdHover.size || !moved) return;
  holdHover.clear();
  for (const el of document.querySelectorAll('.hold-hover')) el.classList.remove('hold-hover');
});
export function markJump(itemId, e) {
  // 记下点的位置:之后鼠标离开这里才算动了
  if (e) lastMouse = { x: e.screenX, y: e.screenY };
  jumpAnim.set(itemId, Date.now());
  holdHover.add(itemId);
  refreshJumpAnim();
  setTimeout(refreshJumpAnim, JUMP_MS + 50);
}
function refreshJumpAnim() {
  for (const el of document.querySelectorAll('.jumping, .hold-hover')) el.classList.remove('jumping', 'hold-hover');
  for (const id of holdHover) for (const el of document.querySelectorAll(`[data-kind="pin"][data-id="${id}"], [data-kind="fav"][data-id="${id}"]`)) el.classList.add('hold-hover');
  const now = Date.now();
  for (const [id, start] of jumpAnim) {
    if (now - start >= JUMP_MS) {
      jumpAnim.delete(id);
      continue;
    }
    for (const el of document.querySelectorAll(`[data-kind="pin"][data-id="${id}"], [data-kind="fav"][data-id="${id}"]`)) {
      el.classList.add('jumping');
      el.style.setProperty('--jump-delay', `${start - now}ms`);
    }
  }
}

export function refreshTrail() {
  for (const el of live('.fp, .fp-out')) el.classList.remove('fp', 'fp-grow', 'fp-out');
  const now = Date.now();
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const itemOf = new Map([...bind].map(([itemId, tabId]) => [tabId, itemId]));
  const next = new Map();
  // 最近离开、还开着、10 分钟以内的,取 TRAIL_SHOW 个
  for (const x of trail.filter((x) => byId.has(x.id) && !byId.get(x.id).active && now - x.at < TRAIL_TTL).slice(0, TRAIL_SHOW)) next.set(x.id, x.at);
  for (const [id, at] of next) {
    let s = trailShown.get(id);
    if (!s || s.at !== at) s = { at, start: trailOut.has(id) ? -Infinity : now };
    trailShown.set(id, s);
    trailOut.delete(id);
    for (const el of trailEls(itemOf, id)) {
      el.classList.add('fp');
      if (now - s.start < GROW_MS) el.classList.add('fp-grow');
      el.style.setProperty('--fp-age', `${at - now}ms`);
      el.style.setProperty('--fp-delay', `${Math.max(s.start, now - GROW_MS) - now}ms`);
    }
  }
  for (const [id, s] of trailShown) {
    if (next.has(id)) continue;
    trailShown.delete(id);
    trailOut.set(id, { left: trailLeft(s.at, now), start: now });
  }
  // 到点了就淡出,不等每分钟那次刷新
  clearTimeout(trailTimer);
  const due = Math.min(...[...trailShown.values()].map((x) => x.at + TRAIL_TTL));
  if (due < Infinity) trailTimer = setTimeout(refreshTrail, due - now + 50);
  for (const [id, x] of trailOut) {
    if (now - x.start >= OUT_MS) {
      trailOut.delete(id);
      continue;
    }
    for (const el of trailEls(itemOf, id)) {
      el.classList.add('fp-out');
      el.style.setProperty('--fp-left', x.left.toFixed(3));
      el.style.setProperty('--fp-delay', `${x.start - now}ms`);
    }
  }
}

// 只更新行尾「休眠了多久」的文字,不整体重画(标签页很多时整体重画要几十毫秒)
export function refreshSleptLabels() {
  for (const el of document.querySelectorAll('.slept')) el.textContent = formatDuration(sleptFor(+el.dataset.since));
}

// 上次画出来的是哪个空间:这次画的不是它,就是切了空间,整个侧边栏左右滑过去(见 motion.js 的 beginSlide)。
// 不管从哪里切的(点圆点、拖到圆点上、在顶部标签栏点了别的空间的标签页)都走这里
let shownSpaceId = null;
// 每个空间各记各的滚动位置(和 Arc 一样),切回来时回到原来看的地方
const scrollOf = new Map();
// 画但不滑动:手势撤掉预览、退回原空间时用(见 swipe.js)。画完调 done。
// 重画被推迟了(比如正按着鼠标)就返回 false:「不滑动」留给紧接着的那次补画,补画完再调 done
let silent = false;
let afterQuiet = null;
// 悬浮条(src/inpage.js):别的网页里那份侧边栏滚动了,这里记上,切到那个空间时用
export const setScrollOf = (spaceId, top) => scrollOf.set(spaceId, top);
export const shownSpace = () => shownSpaceId;
export function renderQuiet(done) {
  silent = true;
  afterQuiet = done ?? null;
  render();
  return !renderPending;
}

export function render() {
  // 拖拽过程中、鼠标按着的时候重画会打断拖拽或吞掉点击,等松手后再画
  if (dragging || renderHeld || pressing) {
    setRenderPending(true);
    return;
  }
  setRenderPending(false);
  // 悬浮条:后台标签页里的那份不画(每个网页一份,都在同一个扩展进程里,每份都画会让一次标签页变化占掉几百毫秒 CPU),
  // 记一下欠着,切过来时再读一遍标签页并画(见文件末尾)
  if (INPAGE && document.hidden) {
    hiddenDirty = true;
    return;
  }
  const space = activeSpace();
  // 列表过渡:重画前先记下各项现在的位置(见下面的 measureList)。切空间、静默重画、搜索中、刚打开时不做;
  // 侧边栏看不见时(窗口最小化、被别的窗口挡住,别的窗口改了收藏、固定项时这里也会重画)也不做,免得回来时一起播
  const queryChanged = query !== lastQuery;
  lastQuery = query;
  measureList(!listShown || silent || shownSpaceId !== space.id || !!currentSlide() || !!query || queryChanged || reduceMotion() || document.hidden);
  const tabById = new Map(tabs.map((t) => [t.id, t]));
  const spaceRef = (s) => ({ id: s.id, color: s.color, index: state.spaces.indexOf(s) });
  const from = shownSpaceId && shownSpaceId !== space.id && state.spaces.find((s) => s.id === shownSpaceId);
  if (from) scrollOf.set(from.id, $('#scroll').scrollTop);
  // 看不见的时候不播切空间的滑动,免得切回来时补播一遍
  const slide = from && !silent && !document.hidden ? beginSlide(spaceRef(from), spaceRef(space)) : null;
  const quietDone = silent ? afterQuiet : null;
  silent = false;
  afterQuiet = null;
  const switched = shownSpaceId !== space.id;
  shownSpaceId = space.id;
  // 正在滑的时候底色由滑动的进度决定
  if (!currentSlide()) document.documentElement.style.setProperty('--accent', space.color);
  $('#space-name').textContent = space.name;
  // 空间有 emoji 时,名字前面显示 emoji(和 Arc 一样),没有就是空间颜色的圆点
  const pinsToggle = $('#pane #pins-toggle-area');
  pinsToggle.dataset.emoji = space.emoji ?? '';
  $('#space-private').hidden = !space.noHistory;

  // 固定项离开了固定网址时,斜杠后面显示什么:现在是当前网页的标题(没有标题时是网址)。
  // 斜杠后面显示的内容只由下面这一行决定(换成 item.alias || item.title 就是显示固定时的名字)
  const awayLabel = (item, tab) => tab.title || tab.url;
  const itemEl = (item, kind, inFolder) => {
    const open = bind.has(item.id);
    const tab = tabById.get(bind.get(item.id));
    // 休眠了的(包括重启后还没加载的)和下面的标签页一样变淡
    const cls = [kind === 'fav' ? 'tile' : 'row', open && 'open', tab?.active && 'active', tab && isUnloaded(tab) && 'discarded'].filter(Boolean).join(' ');
    // 移到收藏后仍按同样的顺序用图标。网站给的地址实际能显示,再删除带过来的旧图标。
    const key = iconKey(item.url);
    const arc = arcIcons[key];
    const tabAway = !!tab && isAway(item.url, tab.url || tab.pendingUrl);
    const img = h('img', { class: 'icon', alt: '', draggable: false });
    const sources = itemIconSources({ url: item.url, tab, away: tabAway, arc }, faviconFor);
    setItemIcon(img, sources);
    if (arc && shouldForget(tab, tabAway)) {
      const first = img.src;
      img.addEventListener('load', () => {
        if (img.isConnected && img.src === first && img.naturalWidth && !passive() && arcIcons[key] === arc) forgetIcons([key]);
      }, { once: true });
    }
    const tip = item.alias ? `${item.alias} · ${item.title}` : item.title;
    // 绑定的标签页正在发声或已静音:收藏在图标右上角显示小喇叭,固定标签在行右侧显示喇叭按钮,点了切换静音
    const muted = tab?.mutedInfo?.muted;
    const sound = (tab?.audible || muted) && h('button', { class: (kind === 'fav' ? 'tile-sound' : 'btn') + (tab.audible && !muted ? ' playing' : ''), title: muted ? t('unmute') : t('mute'), data: { act: 'mute' } }, icon(muted ? 'muted' : 'sound'));
    // 开了保持唤醒:收藏在图标右下角、固定标签在标题右边显示一把小锁
    const keep = keepAlive(tab, kind === 'fav' ? 'tile-keep' : 'keep');
    // 休眠:鼠标移上去时出现在关闭按钮左边;当前标签页和已经不在内存里的不显示
    const free = tab && !isUnloaded(tab) && freeButton();
    // 开着的收藏或固定标签点进了别的页面
    const away = tab && isAway(item.url, tab.url || tab.pendingUrl);
    // 绑定的标签页开在别的窗口里(本窗口的列表里找不到它):点了会跳到那个窗口,先标出来
    const elsewhere = open && !tab && h('span', { class: kind === 'fav' ? 'tile-elsewhere' : 'elsewhere' }, icon('windows'));
    // 文件夹里的固定标签多一个「移出文件夹」,和子标签的「移出为顶级标签页」一样放在最左边:移出、休眠、关闭
    const unfold = inFolder && h('button', { class: 'btn x', title: t('moveOutOfFolder'), data: { act: 'unfold' } }, icon('outdent'));
    if (kind === 'fav') {
      // 开着的收藏:鼠标移上去时右上角出现小关闭按钮(只关标签页,收藏还在);它会盖住发声的小喇叭。
      // 点进了别的页面时和固定标签一样,先回家再关:这个按钮换成回到收藏地址,图标是当前页面的
      const close = away
        ? h('button', { class: 'tile-close back', title: t('backToFav'), data: { act: 'back' } }, icon('back'))
        : open && h('button', { class: 'tile-close', title: t('close'), data: { act: 'close' } }, icon('close'));
      const title = away ? t('favAwayTip', { name: item.alias || item.title, current: tab.title || tab.url, fav: item.url }) : tip;
      return h('div', { class: (away ? cls + ' away' : cls) + (elsewhere ? ' elsewhere-item' : ''), draggable: true, title: elsewhere ? `${title}\n${t('inOtherWindow')}` : title, data: { kind, id: item.id } }, img, sound, keep, elsewhere, close);
    }
    // 固定标签点进了别的页面:和 Arc 一样(帮助中心《Why is There a Slash Next to My Pinned Tab's Name》),
    // 网站图标后面一条淡色斜杠,斜杠后面是 awayLabel;点网站图标回到固定网址(图标包在 data-act="back" 的按钮里),点这一行别处照旧切过去。
    // 右边和开着的固定项一样:鼠标移上去出现休眠和「−」(关闭标签页、保留固定)
    if (away) {
      return h(
        'div',
        { class: cls + ' away', draggable: true, title: t('awayTip', { current: tab.url, pinned: item.url }), style: inFolder ? '--depth:1' : null, data: { kind, id: item.id } },
        h('button', { class: 'back-icon', title: t('backToPinned'), data: { act: 'back' } }, img),
        h('span', { class: 'slash' }, '/'),
        h('span', { class: 'title' }, awayLabel(item, tab)),
        keep,
        sound,
        unfold,
        free,
        h('button', { class: 'btn x', title: t('close'), data: { act: 'close' } }, icon('minus'))
      );
    }
    return h(
      'div',
      { class: elsewhere ? cls + ' elsewhere-item' : cls, draggable: true, title: elsewhere ? `${item.url}\n${t('inOtherWindow')}` : item.url, style: inFolder ? '--depth:1' : null, data: { kind, id: item.id } },
      img,
      item.alias && h('span', { class: 'alias' }, item.alias),
      h('span', { class: 'title' }, item.title),
      elsewhere,
      keep,
      sound,
      unfold,
      free,
      // 开着时「−」关闭标签页、保留固定;没开时换成取消固定
      open
        ? h('button', { class: 'btn x', title: t('close'), data: { act: 'close' } }, icon('minus'))
        : h('button', { class: 'btn x', title: t('unpin'), data: { act: 'unpin' } }, icon('unpin'))
    );
  };

  const favs = state.favorites.filter((i) => matches(i.alias, i.title, i.url)).map((i) => itemEl(i, 'fav'));
  $('#favs').replaceChildren(...(favs.length || query ? favs : [h('div', { class: 'hint' }, t('favsHint'))]));

  const pinTab = (i) => tabById.get(bind.get(i.id));
  const pinMatch = (i) => matches(i.alias, i.title, i.url, pinTab(i)?.title, pinTab(i)?.url);
  const folderEl = (f, showCount) => {
    const openKids = f.items.filter((i) => bind.has(i.id)).length;
    return h(
      'div',
      { class: 'row folder' + (f.open ? ' expanded' : ''), draggable: true, title: f.noHistory ? t('folderNoHistoryTip') : f.name, data: { kind: 'folder', id: f.id } },
      icon(f.open ? 'folderRowOpen' : 'folderRow'),
      h('span', { class: 'title' }, f.name),
      f.noHistory && h('span', { class: 'private', title: t('noHistoryIconTip') }, icon('eyeOff')),
      // 折叠时显示里面有几项,开着几项
      showCount && f.items.length > 0 && h('span', { class: 'count' }, openKids ? `${openKids}/${f.items.length}` : `${f.items.length}`)
    );
  };
  const pins = space.pinned.flatMap((x) => {
    if (!isFolder(x)) return pinMatch(x) ? [itemEl(x, 'pin')] : [];
    // 搜索时:文件夹名匹配就整个显示,否则只显示匹配的项;没有任何匹配就不显示
    const kids = query && !matches(x.name) ? x.items.filter(pinMatch) : x.items;
    if (query && !kids.length) return [];
    if (!x.open && !query) return [folderEl(x, true)];
    return [folderEl(x, false), ...kids.map((i) => itemEl(i, 'pin', true)), !kids.length && h('div', { class: 'folder-empty' }, t('folderEmpty'))].filter(Boolean);
  });
  $('#pins').replaceChildren(...(pins.length || query ? pins : [h('div', { class: 'hint' }, t('pinsHint'))]));
  // 每个空间单独记住折叠状态。只藏列表,不改变当前标签或绑定。搜索和拖拽时临时展开。
  const collapsed = !!space.pinsCollapsed && !query;
  $('#pins').classList.toggle('pins-collapsed', collapsed);
  pinsToggle.setAttribute('aria-expanded', String(!collapsed));
  pinsToggle.disabled = !!query;
  // 折叠时空间名后面标着里面开着几个标签页(一个都没开就不标)
  const openPins = pinnedItems(space).filter((i) => bind.has(i.id)).length;
  $('#pins-count').hidden = !collapsed || !openPins;
  $('#pins-count').textContent = `· ${openPins}`;

  // 选中了不止一个(多选)时,当前标签页也标成选中:它本来就在多选里
  const multi = tabs.filter((x) => x.highlighted).length > 1;
  $('#tabs').replaceChildren(
    ...visibleTabs().map(({ tab, depth }) => {
      const muted = tab.mutedInfo?.muted;
      const cls = ['row', tab.active && 'active', multi && tab.highlighted && 'selected', isUnloaded(tab) && 'discarded', tab.status === 'loading' && 'loading'].filter(Boolean).join(' ');
      return h(
        'div',
        { class: cls, draggable: true, title: tab.url + sleptTip(tab), style: depth ? '--depth:1' : null, data: { kind: 'tab', id: tab.id } },
        h('img', { class: 'icon', src: tabIcon(tab), alt: '', draggable: false }),
        tabAlias.has(tab.id) && h('span', { class: 'alias' }, tabAlias.get(tab.id)),
        h('span', { class: 'title' }, tab.title || tab.url || t('newTab')),
        sleptLabel(tab),
        keepAlive(tab, 'keep'),
        (tab.audible || muted) && h('button', { class: 'btn' + (tab.audible && !muted ? ' playing' : ''), title: muted ? t('unmute') : t('mute'), data: { act: 'mute' } }, icon(muted ? 'muted' : 'sound')),
        // 子标签多一个「移出为顶级标签页」;按钮顺序:移出、休眠、关闭,都只在鼠标移上去时出现
        depth > 0 && h('button', { class: 'btn x', title: t('unnest'), data: { act: 'unnest' } }, icon('outdent')),
        !isUnloaded(tab) && freeButton(),
        h('button', { class: 'btn x', title: t('close'), data: { act: 'close' } }, icon('close'))
      );
    })
  );

  $('#spaces').replaceChildren(
    // 当前空间的标记放在最前面,画在圆点下面(见 motion.js)
    spaceMark(),
    ...state.spaces.map((s) =>
      h(
        'button',
        { class: 'space-dot' + (s.id === space.id ? ' on' : ''), 'aria-label': s.name, style: `--c:${s.color}`, data: { space: s.id, name: s.name } },
        // 从 Arc 导入的空间带 emoji 图标(和 Arc 底部一样显示它),其余是空间颜色的小圆点
        s.emoji ? h('i', { class: 'emoji' }, s.emoji) : h('i', { style: `color:${s.color}` })
      )
    ),
    h('button', { class: 'space-dot', 'aria-label': t('newSpace'), data: { name: t('newSpace') }, onclick: addSpace }, icon('plus')),
    h('button', { class: 'space-dot recent', 'aria-label': t('recentlyClosed'), data: { name: t('recentlyClosed') }, onclick: recentMenu }, icon('recent')),
    h('button', { class: 'space-dot settings', 'aria-label': t('settings'), data: { name: t('settings') }, onclick: settingsMenu }, icon('sliders'))
  );
  syncSpaceMark();
  refreshTrail();
  refreshSleepAnim();
  refreshJumpAnim();
  refreshLeaves();
  refreshHistory();
  applyCursor();
  saveSnapshot();
  lastBind = new Map(bind);
  listShown = true;
  measureLater(switched ? scrollOf.get(space.id) ?? 0 : null);
  // 快速连点时接着上一次的速度滑,比起步速度快就用它的
  if (slide && !slide.manual) playSlide(slide, 1, Math.max(slide.kick, slide.p.velocity));
  quietDone?.();
}

// 要量尺寸、设滚动位置的(收藏夹每行几个、切空间后的滚动位置、列表两头的渐隐)放到下一帧开头一起做:
// 重画时当场去量,会逼浏览器把整页立刻再排一遍版,标签页多了会卡。下一帧开头做,和浏览器本来就要做的那次排版合在一起,
// 而且还没画到屏幕上,看不出先后
let measureQueued = false;
let pendingScroll = null;
function measureLater(scroll) {
  if (scroll != null) pendingScroll = scroll;
  if (measureQueued) return;
  measureQueued = true;
  requestAnimationFrame(() => {
    measureQueued = false;
    if (pendingScroll != null) $('#scroll').scrollTop = pendingScroll;
    pendingScroll = null;
    layoutFavs();
    placeSpaceMark();
    updateScrollFades();
    settleList();
  });
}

// ---------- 列表过渡 ----------
// 收藏、固定项、标签页列表每次都是整体重画(新元素换掉旧元素)。这里让变化动起来,和 Arc 一样:
//   - 还在的项(按 data-kind + data-id 对上)从重画前看到的位置用弹簧滑到新位置;正在滑的接着原来的速度
//   - 换了区域的(标签页固定成固定项、取消固定、加进收藏):按它对应的标签页对上,从原来那一项的位置飞过去
//   - 新出现的(新开的标签页、展开的文件夹里的项)淡入
// 重画前的位置在 render 一开头读(这时布局还是干净的,不多排一次版);重画后的位置放到 measureLater 那一帧里读
// (收藏格的列数在那里才定)。一帧里重画好几次时,留第一次重画前的位置
let listBefore = null;
// 列表上面的东西一下子变了高度(顶部提示条第一次直接出现,见 dom.js 的 setNoticeNow):已经记下的重画前位置作废,这次重画直接到位。
// 不然下一帧会把空间名、分隔线、New Tab 这些从提示条出现之前的位置往下滑,压在占位框上,空间名被裁掉
export const forgetListPositions = () => void (listBefore = null);
let listShown = false;
let lastQuery = '';
// 上一次画的时候收藏/固定项绑着哪个标签页:取消固定后它已经不在 bind 里了,还要知道它原来是哪个标签页
let lastBind = new Map();
// 正在收起的行:{ el, zone, next: 原来排在它后面的项, start }。收起用 LIST_MS.leave 毫秒(motion.js,也写进 CSS 的 .row.leave)
let leavingRows = [];
// 正在长出来的项:key -> 开始的时间。用 LIST_MS.enter 毫秒(motion.js,也写进 CSS 的 .enter);一次冒出来太多(比如恢复上次的一大批)就不做
const entering = new Map();
const MAX_ENTER = 12;
// 收起、长出来都按页面的动画时钟算(和 CSS 动画同一个钟),不按墙上的时间:抓帧时把动画放慢,两边也还对得上
const animNow = () => +(document.timeline.currentTime ?? performance.now());
const listItems = () => [...$('#favs').children, ...$('#pane').querySelector('#pins').children, ...$('#pane').querySelector('#tabs').children].filter((el) => el.dataset.id);
// 不重画、一直是同一个元素的:空间名那一行,固定项和标签页之间的分隔线、「新标签页」等。上面的项多了一行时它们也要跟着滑,不然会先跳下去、压在还没滑下去的行上
const staticItems = () => [$('#pane .space-head'), ...[...$('#scroll').children].filter((el) => el.id !== 'pins' && el.id !== 'tabs')];
const keyOf = (el) => `${el.dataset.kind}:${el.dataset.id}`;
const tabOfItem = (el, binds) => (el.dataset.kind === 'tab' ? +el.dataset.id : binds.get(el.dataset.id));
const onScreen = (r) => r.width > 0 && r.bottom > 0 && r.top < innerHeight;
// 标签页换了编号(休眠时 Chrome 会换):重画前量位置时页面上还是旧编号,对比时换成新编号,
// 不然这一行会被当成关掉一行、新开一行(原处收起,下面再长出来一行,看着有一下两行)
// 只在页面已经换成新编号(现在画着新编号、没有旧编号)的那次对比里换;换编号之前已经排好的对比,页面上还是旧编号,
// 照常对上就好,不能动。换过了或过了几秒就删掉。正在长出来、正在收起的行记的也是旧编号,一起换
const replacedTabs = new Map(); // 旧编号 -> { added: 新编号, at }
tabReplacedHooks.push((added, removed) => {
  // 两次重画之间又换了一次:更早的旧编号直接接到最新的
  for (const x of replacedTabs.values()) if (x.added === removed) x.added = added;
  replacedTabs.set(removed, { added, at: Date.now() });
});
function renameReplaced(items, order, dragged, drawn) {
  for (const [old, { added, at }] of replacedTabs) {
    const k = `tab:${old}`;
    const to = `tab:${added}`;
    if (drawn.has(k) || !drawn.has(to)) {
      if (Date.now() - at > 5000) replacedTabs.delete(old);
      continue;
    }
    const b = items.get(k);
    if (b) (items.delete(k), items.set(to, b));
    for (const keys of [...Object.values(order), ...leavingRows.map((x) => x.next)]) {
      const i = keys.indexOf(k);
      if (i >= 0) keys[i] = to;
    }
    for (const x of items.values()) if (x.tab === old) x.tab = added;
    if (dragged.tabs.delete(old)) dragged.tabs.add(added);
    if (entering.has(k)) (entering.set(to, entering.get(k)), entering.delete(k));
    replacedTabs.delete(old);
  }
}

function measureList(skip) {
  if (skip) return void (listBefore = null);
  if (listBefore) return;
  // favsH:收藏区看到的高度(正在变高变矮时是现在的高度),多一行、少一行时从这个高度长过去,见 settleList
  listBefore = { at: performance.now(), items: new Map(), order: { pins: [], tabs: [] }, statics: new Map(), dragged: { ids: new Set(), tabs: new Set() }, leaving: new Map(), favsH: $('#favs').getBoundingClientRect().height };
  // 正在收起的行也记下位置:上面多一行、少一行时它跟着滑,不会一下子跳过去
  for (const x of leavingRows) {
    const r = x.el.isConnected && x.el.getBoundingClientRect();
    if (r?.width) listBefore.leaving.set(x.el, { left: r.left, top: r.top, h: r.height });
  }
  for (const el of staticItems()) {
    const r = el.getBoundingClientRect();
    const v = offsetVelocity(el);
    if (r.height) listBefore.statics.set(el, { left: r.left, top: r.top, vx: v?.x ?? 0, vy: v?.y ?? 0 });
  }
  for (const el of listItems()) {
    // 拖拽刚放下(drag.js 的 finish 重画时占位、带着走的项、多选一起拖的项都还在):记下是哪几项,放下后它们不再飞、不再长出来
    if (el.classList.contains('placeholder') || el.classList.contains('carried') || el.classList.contains('dragging')) {
      listBefore.dragged.ids.add(el.dataset.id);
      const tab = tabOfItem(el, lastBind);
      if (tab != null) listBefore.dragged.tabs.add(tab);
    }
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const v = offsetVelocity(el);
    const zone = el.parentNode.id === 'favs' ? null : el.parentNode.id;
    const key = keyOf(el);
    // 固定项和标签页的行记下排第几、元素本身:不见了时放回原处收起(见 settleList)
    if (zone) listBefore.order[zone].push(key);
    listBefore.items.set(key, { left: r.left, top: r.top, w: r.width, h: r.height, vx: v?.x ?? 0, vy: v?.y ?? 0, tab: tabOfItem(el, lastBind), shown: onScreen(r), zone, idx: zone && listBefore.order[zone].length - 1, el, flying: el.classList.contains('flying') });
  }
}

function settleList() {
  // 量完位置后侧边栏被藏起来了,这一帧等到重新看见才来:那时的变化早就过去了,直接到位
  const before = performance.now() - listBefore?.at < 500 ? listBefore.items : null;
  const { order, statics, dragged, leaving: wasLeaving, favsH } = listBefore ?? {};
  listBefore = null;
  if (before && replacedTabs.size) renameReplaced(before, order, dragged, new Set(listItems().map(keyOf)));
  if (!before) return void growHeight($('#favs'));
  // 刚拖拽放下的这次重画(收掉拖动时让出来的空位等)跟拖拽的快慢走(SPRING.reflow),不按点击后的列表过渡放慢
  const cfg = dragged.ids.size || dragged.tabs.size ? SPRING.reflow : SPRING.list;
  // 收藏格多了一行或少了一行:收藏区的高度从原来的长过去,下面的内容跟着平滑挪动。要在量其他项的位置之前设上:
  // 下面各项还在原来的位置,不用另外滑;不然它们被放回原来的位置再往下滑,那个位置正好被收藏区挡住(侧边栏内容区裁掉了上面),先消失再被切成半截出来
  growHeight($('#favs'), favsH, cfg);
  const els = listItems();
  const byKey = new Map(els.map((el) => [keyOf(el), el]));
  // 这次没画出来的项,按它对应的标签页记下:换了区域的新项从这里飞过去
  const gone = new Map();
  for (const [k, b] of before) if (!byKey.has(k) && b.tab != null) gone.set(b.tab, b);
  // 先定每个新项从哪里来(要在放回收起的行之前,那时还不用量位置)
  const from = new Map();
  const claimed = new Set();
  const dropped = new Set();
  for (const el of els) {
    const own = before.get(keyOf(el));
    const tab = tabOfItem(el, bind);
    // 已经画着的项这次绑上了别的标签页(比如新开的网页和一个没打开的固定项地址相同,被它认领),而那个标签页原来那一行不见了:也从那一行飞过去
    const moved = tab != null && (!own || own.tab !== tab) && gone.get(tab);
    if (moved) claimed.add(tab);
    // 拖拽放下的项:拿起来的卡片已经落到位置上(或在目标处淡掉了)。还在原来区域的照常对齐(位移本来就接近 0),
    // 换了区域、换了 key 的(放进文件夹、变成收藏)原地出现,不再飞一遍、也不长出来
    if (dragged.ids.has(el.dataset.id) || (tab != null && dragged.tabs.has(tab))) {
      dropped.add(el);
      from.set(el, moved ? null : own);
    } else from.set(el, moved ? { ...moved, flying: true } : own);
  }
  // 不见了、也没飞到别处的行(关掉的标签页、收起的文件夹里的项、移到别的空间的):把原来那一行放回原处,
  // 缩成 0 高再拿掉,下面的行跟着平滑上移。它没有 data-kind / data-id、不接鼠标,别的代码不会把它当成真的行。
  // 关一个标签页常常接连重画好几次,每次都会把正在收起的行清掉:这里放回原处,按开始的时间接着收
  const now = animNow();
  const place = (x) => {
    const zone = $('#pane').querySelector(`#${x.zone}`);
    zone.insertBefore(x.el, x.next.map((k) => byKey.get(k)).find((el) => el?.parentNode === zone) ?? null);
  };
  leavingRows = leavingRows.filter((x) => now - x.start < LIST_MS.leave);
  for (const x of leavingRows) {
    if (x.el.isConnected) continue;
    x.el.style.animationDelay = `${x.start - now}ms`;
    place(x);
  }
  const leaving = [];
  for (const [k, b] of before) {
    if (byKey.has(k) || !b.zone || !b.shown || (b.tab != null && claimed.has(b.tab))) continue;
    const el = b.el;
    el.classList.remove('enter');
    el.style.animationDelay = '';
    el.removeAttribute('data-kind');
    el.removeAttribute('data-id');
    el.inert = true;
    el.style.height = `${b.h}px`;
    const x = { el, zone: b.zone, next: order[b.zone].slice(b.idx + 1), start: now };
    place(x);
    leavingRows.push(x);
    leaving.push([el, b]);
  }
  // 新出现的行从 0 高长出来、把下面的行推开(收藏格里的淡入),和收起正好反过来,不会和还没让开的行叠在一起。
  // 要在量位置之前加上:下面的行按「还没长出来」时的位置算,不会再多滑一段。长到一半又重画的,按开始的时间接着长
  for (const [k, t0] of entering) if (now - t0 >= LIST_MS.enter) entering.delete(k);
  // 只算看得见的:固定区收起时藏起来的行(display: none)量不到位置,每次都像新出现的,不能算
  const fresh = els.filter((el) => !from.get(el) && !dropped.has(el) && el.offsetParent);
  // 一次冒出来太多(恢复上次的一大批、展开很大的文件夹):不长出来,排在它们后面的也直接到位,不从旧位置滑过新行
  const bulk = fresh.length > MAX_ENTER;
  if (!bulk) for (const el of fresh) entering.set(keyOf(el), now);
  // 新出现的收藏格:旁边的格子正在变窄让位,它从让出来的那一边露出来(见 motion.js 的 revealIn),不和还没让开的格子叠在一起
  if (!bulk) for (const el of fresh) if (el.parentNode.id === 'favs' && el.classList.contains('tile')) revealIn(el, revealSide(el), keyOf(el), cfg);
  for (const el of els) {
    const t0 = entering.get(keyOf(el));
    if (t0 == null) continue;
    el.style.animationDelay = `${t0 - now}ms`;
    el.classList.add('enter');
    const done = (e) => {
      if (e.target !== el || !e.animationName.startsWith('enter')) return;
      el.classList.remove('enter');
      el.style.animationDelay = '';
      el.removeEventListener('animationend', done);
    };
    el.addEventListener('animationend', done);
  }
  // 正在长出来、正在收起的行,从「重画前量位置」到现在高度又变了一点(CSS 动画一直在走,一帧里还可能重画两次):
  // 排在它们下面的项,这段高度变化是布局推着走的,不是要补的位移,算位移时要扣掉,不然会被往回拉、和正在长的行叠在一起
  const growers = [];
  for (const el of els) {
    // 收藏格的淡入不改布局(只变透明度和大小),不推下面的项,不算
    if (!entering.has(keyOf(el)) || el.parentNode.id === 'favs') continue;
    const r = el.getBoundingClientRect();
    growers.push({ bottom: r.bottom, dh: r.height - (from.get(el)?.h ?? 0) });
  }
  for (const [el, b] of wasLeaving) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    growers.push({ bottom: r.bottom, dh: r.height - b.h });
  }
  const drift = (a) => growers.reduce((sum, g) => (g.bottom <= a.top + 1 ? sum + g.dh : sum), 0);
  const firstFresh = bulk ? Math.min(...fresh.map((el) => el.getBoundingClientRect().top)) : Infinity;
  // 收藏格第一行的上沿,重画前和现在各一个:用来判断一格是不是换了一行(整个收藏区一起上下挪不算)
  const favTopBefore = Math.min(...[...before.values()].filter((b) => !b.zone && b.w).map((b) => b.top));
  const favTopNow = Math.min(...els.filter((el) => el.parentNode.id === 'favs').map((el) => el.getBoundingClientRect().top));
  for (const el of els) {
    const b = from.get(el);
    if (!b) continue;
    const a = el.getBoundingClientRect();
    // 一前一后都不在屏幕上的不用动;一次冒出来太多时,排在新行后面的直接到位
    if (!a.width || (!b.shown && !onScreen(a)) || a.top >= firstFresh) continue;
    // 竖直方向按中线对齐(行和收藏格高度不一样);正在长出来的行高度在变,按上沿对齐
    const dy = entering.has(keyOf(el)) ? b.top + drift(a) - a.top : b.top + b.h / 2 + drift(a) - (a.top + a.height / 2);
    // 收藏格里还是收藏格的:列数变了时宽度也变,横向按中线对齐,宽度从原来的用弹簧变过去(见 motion.js 的 stretchIn)
    const tile = !b.flying && !b.zone && el.parentNode.id === 'favs' && b.w > 0;
    // 正在露出来的格子(新出现的、换了一行的)露到一半又重画了:接着露,不滑也不缩放
    if (tile && revealing(keyOf(el))) {
      revealIn(el, null, keyOf(el), cfg);
      continue;
    }
    // 列数变了、挤到下一行(或回到上一行)的格子:斜着飞过去会压过别的格子,改成在新位置从让出来的那一边露出来,和新出现的格子一样
    if (tile && !dropped.has(el) && Math.abs(a.top - favTopNow - (b.top - favTopBefore)) > a.height / 2) {
      revealIn(el, revealSide(el), keyOf(el), cfg);
      continue;
    }
    const dx = tile ? b.left + b.w / 2 - (a.left + a.width / 2) : b.left - a.left;
    // 还在淡入的格子不缩放:淡入的 CSS 动画也改 scale,会盖过这里设的,图标却还在反着缩,会变形
    if (tile && !entering.has(keyOf(el))) stretchIn(el, b.w / a.width, cfg);
    // 换了区域的项飞过去时浮在别的行上面(.flying,和拖拽时拿起来的一样),落下后恢复;飞到一半又重画的接着浮着
    const lifted = b.flying && slideIn(el, dx, dy, b.vx, b.vy, cfg, () => el.classList.remove('flying'));
    if (lifted) el.classList.add('flying');
    else if (!b.flying) slideIn(el, dx, dy, b.vx, b.vy, cfg);
  }
  // 不重画的那几个(空间名、分隔线、「新标签页」):同一个元素,去掉正在播的偏移量出布局位置
  for (const [el, b] of statics) {
    if (!el.isConnected) continue;
    const a = layoutRect(el);
    if (a.top >= firstFresh) continue;
    slideIn(el, b.left - a.left, b.top + drift(a) - a.top, b.vx, b.vy, cfg);
  }
  // 重画前就在收起的行(这次放回去了):从原来看到的位置接着滑
  for (const [el, b] of wasLeaving) {
    if (!el.isConnected) continue;
    const a = layoutRect(el);
    slideIn(el, b.left - a.left, b.top + drift(a) - a.top, 0, 0, cfg);
  }
  for (const [el, b] of leaving) {
    const a = el.getBoundingClientRect();
    slideIn(el, b.left - a.left, b.top - a.top, b.vx, b.vy, cfg);
    el.classList.add('leave');
    el.addEventListener('animationend', (e) => e.animationName === 'leave' && el.remove());
    // 动画没跑起来(比如侧边栏被藏起来)也要拿掉。留足余量:抓帧时动画会被放慢
    setTimeout(() => el.remove(), 2000);
  }
}

// 收藏格从哪一边露出来:排在一行末尾的从右边缘往左露(左边的格子正在让位),排在开头的从左边缘往右露,一行只有它或夹在中间的从中间往两边
function revealSide(el) {
  const top = el.getBoundingClientRect().top;
  const sameRow = (x) => x?.classList.contains('tile') && Math.abs(x.getBoundingClientRect().top - top) < 1;
  const first = !sameRow(el.previousElementSibling);
  const last = !sameRow(el.nextElementSibling);
  return first === last ? 'center' : last ? 'right' : 'left';
}

// 列表两头要不要渐隐:滚下去了顶端淡掉,下面还有内容底端淡掉。滚动、重画、窗口大小变了都要重新判断
export function updateScrollFades() {
  const el = $('#scroll');
  document.body.classList.toggle('scrolled', el.scrollTop > 0);
  document.body.classList.toggle('more-below', el.scrollTop + el.clientHeight < el.scrollHeight - 1);
}

// 把这次画出来的样子存一份,下次打开侧边栏时 boot.js 先把它显示出来,免得先空一下
const SNAPSHOT_PARTS = ['favs', 'space-name', 'pins', 'tabs', 'spaces'];
let snapshotTimer;
function saveSnapshot() {
  // 无痕窗口里不存:那里的标签页标题、网址不留下来。嵌在无痕网页里的那一份这个值是 true(实测);拿不到时也当无痕,不存
  if (chrome.extension?.inIncognitoContext !== false) return;
  clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(() => {
    // 还有正在收起的行:等它们拿掉再存,免得下次打开时先闪出一行已经关掉的
    if (document.querySelector('.leave')) return saveSnapshot();
    try {
      // 键盘选中框不存进去,下次打开时不该出现
      const html = Object.fromEntries(SNAPSHOT_PARTS.map((id) => [id, stripMotionStyles(document.getElementById(id).innerHTML).replace(/ kb-(focus|pop)| fp(-\w+)?\b| enter\b| flying\b/g, '').replace(/<canvas class="leaves"[^>]*><\/canvas>/g, '')]));
      // 切空间的滑动可能还没播完,底色取空间本身的颜色,不取过渡中的
      const accent = activeSpace().color;
      // 页面里写死的文字也存一份当前语言的,免得用英文时先闪一下中文
      const text = {};
      for (const el of document.querySelectorAll('[data-i18n],[data-i18n-title],[data-i18n-placeholder]'))
        for (const k of [el.dataset.i18n, el.dataset.i18nTitle, el.dataset.i18nPlaceholder]) if (k) text[k] = t(k);
      // innerHTML 不包含固定区自身的折叠状态,单独保存以免切页时先闪出整个列表。
      const pinsCollapsed = $('#pins').classList.contains('pins-collapsed');
      localStorage.setItem('snapshot', JSON.stringify({ html, accent, emoji: activeSpace().emoji ?? '', pinsCollapsed, cols: $('#favs').style.getPropertyValue('--cols'), lang: document.documentElement.lang, text }));
    } catch {}
  }, 300);
}

// 收藏夹每行的列数交给 CSS 变量 --cols,格子按列数平分宽度,最后一行不满时靠左
export function layoutFavs() {
  const el = $('#favs');
  el.style.setProperty('--cols', favColumns(el.querySelectorAll('.tile').length, el.clientWidth));
}

// 标签页有变化:稍等一下合并连续的事件,再重新读取并重画
// 悬浮条:后台标签页里的那份看不见时不排重画,只记欠着;切回来时立刻补
let hiddenDirty = false;
if (INPAGE)
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !hiddenDirty) return;
    hiddenDirty = false;
    await refreshTabs();
    render();
  });
let timer = null;
export function schedule() {
  if (INPAGE && document.hidden) {
    hiddenDirty = true;
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(async () => {
    await refreshTabs();
    render();
  }, 30);
}
