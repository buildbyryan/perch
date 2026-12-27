// 把页面和浏览器的事件接到各个操作上。拖拽的事件在 drag.js。

import { $, FALLBACK_ICON } from './dom.js';
import { nextItemIcon } from './favretry.js';
import { bindDrag } from './drag.js';
import { bindKeys } from './keys.js';
import { backToItem, closeItemTab, openItem, removeItem, toggleItemMute } from './items.js';
import { folderMenu, itemMenu, spaceMenu, tabMenu } from './menus.js';
import { moveToFolder, toggleFolder } from './folders.js';
import { applyStaticText, setLangPref, t } from './i18n.js';
import { hasPrefix, MSG, onlyUiKeys, PREFIX } from './protocol.js';
import { layoutFavs, markJump, refreshSleptLabels, refreshTrail, render, schedule, updateScrollFades } from './render.js';
import { bindLeaves, refreshLeaves } from './leaves.js';
import { deleteHistory } from './history.js';
import { switchSpace } from './spaces.js';
import { bindSwipe } from './swipe.js';
import { growHeight, placeSpaceMark } from './motion.js';
import { runCommand } from './commands.js';
import { reopenArchive } from './archive.js';
import { onIconsChange } from './arcicons.js';
import { activeSpace, adoptOrphans, applySession, bind, findItem, followSpace, INPAGE, normalize, passive, pressing, renderPending, replaceTabId, save, setArchiveHours, setTabSpace, setPressing, setQuery, setState, setTabParent, state, tabs, visibleTabs, windowId } from './store.js';
import { clearTabs, closeTab, discardTabs, submitSearch } from './tabs.js';
import { closeSearch, hideMenu, openSearch, pushUndo, undo } from './ui.js';

const tabOf = (el) => tabs.find((t) => t.id === +el.dataset.id);

// Shift+点击连选的起点:上一次普通点击或 Cmd/Ctrl+点击的标签页,没有就从当前标签页算
let anchorId = null;

// Shift+点击:选中起点到这个标签页之间(按列表里的顺序)的所有标签页,其他的取消选中,和顶部标签栏一样。
// tabs.highlight 会切到给出的第一个标签页,所以把起点放在最前面,当前标签页一般就不变
function selectRange(tab) {
  const list = visibleTabs().map((x) => x.tab);
  const anchor = list.find((x) => x.id === anchorId) ?? list.find((x) => x.active) ?? tab;
  const [a, b] = [list.indexOf(anchor), list.indexOf(tab)].sort((x, y) => x - y);
  const range = list.slice(a, b + 1).filter((x) => x !== anchor);
  chrome.tabs.highlight({ windowId, tabs: [anchor, ...range].map((x) => x.index) }).catch(() => {});
}

// 取消多选:只留当前标签页
function clearSelection() {
  for (const tab of tabs) if (tab.highlighted && !tab.active) chrome.tabs.update(tab.id, { highlighted: false }).catch(() => {});
}

// 后台刚自动归档了一批(见 bindBrowser):本窗口一次关了 3 个以上,弹可以撤销的提示
async function offerUndoArchive(d) {
  const { archive = [] } = await chrome.storage.local.get('archive');
  const n = archive.filter((a) => a.at === d.at && a.windowId === windowId).length;
  if (n < 3) return;
  // 用户没在看的时候发生的(自动关掉久未查看的标签页):轻的样式,但照旧停 8 秒,免得没看到
  pushUndo(t('autoArchived', { n }), async () => {
    for (const o of await reopenArchive(d.at, windowId)) if (state.spaces.some((s) => s.id === o.spaceId)) await setTabSpace(o.tabId, o.spaceId);
    schedule();
  }, { light: true, ms: 8000 });
}

// 列表里的行和磁贴:点击、中键
function bindRows(root) {
  // 按下到松开之间不重画(见 store.js 的 pressing)。松开后等这次 click 先派发完再补画;
  // 松手的地方在侧边栏外面收不到 mouseup 时,失去焦点或几秒后也放开
  let pressTimer;
  const release = () => {
    clearTimeout(pressTimer);
    if (!pressing) return;
    setPressing(false);
    if (renderPending) render();
  };
  root.addEventListener('mousedown', () => {
    setPressing(true);
    pressTimer = setTimeout(release, 3000);
  });
  addEventListener('mouseup', () => setTimeout(release));
  addEventListener('blur', release);

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-kind]');
    if (!el) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (el.dataset.kind === 'folder') return toggleFolder(el.dataset.id);
    // 搜索结果里的历史记录:在新标签页打开(归入当前空间)
    if (el.dataset.kind === 'hist') return act === 'close' ? deleteHistory(el.dataset.id) : chrome.tabs.create({ url: el.dataset.id, windowId });
    if (el.dataset.kind === 'tab') {
      const tab = tabOf(el);
      if (!tab) return;
      if (act === 'close') closeTab(tab);
      else if (act === 'discard') discardTabs([tab], { withActive: true });
      else if (act === 'unnest') setTabParent(tab.id, null).then(render);
      else if (act === 'mute') chrome.tabs.update(tab.id, { muted: !tab.mutedInfo?.muted });
      else if (e.shiftKey) selectRange(tab);
      // Cmd/Ctrl+点击:加入或移出多选,和顶部标签栏一样用浏览器的高亮(当前标签页总是选中的)
      else if (e.metaKey || e.ctrlKey) {
        anchorId = tab.id;
        chrome.tabs.update(tab.id, { highlighted: !tab.highlighted }).catch(() => {});
      } else {
        anchorId = tab.id;
        chrome.tabs.update(tab.id, { active: true });
      }
    } else {
      const item = findItem(el.dataset.id)?.item;
      if (!item) return;
      if (act === 'close') closeItemTab(item);
      else if (act === 'discard') discardTabs(tabs.filter((t) => t.id === bind.get(item.id)), { withActive: true });
      else if (act === 'mute') toggleItemMute(item);
      // 固定项最左边的网站图标(.back-icon):回去并切过去(那里平时点一下就是切过去);收藏格右上角回到收藏地址的小按钮只回去,不切
      else if (act === 'back') backToItem(item, { activate: !!e.target.closest('.back-icon') });
      else if (act === 'unpin') removeItem(item.id, false);
      else if (act === 'unfold') moveToFolder(item.id, null);
      else {
        // 开在别的窗口里:先播一下「跳出去」的动效,告诉你它去了另一个窗口
        if (el.classList.contains('elsewhere-item')) markJump(item.id, e);
        openItem(item);
      }
    }
  });

  // 中键关闭
  root.addEventListener('mousedown', (e) => {
    // 中键不要出滚动图标;Shift+点击不要选中文字
    if ((e.button === 1 || e.shiftKey) && e.target.closest('[data-kind]')) e.preventDefault();
  });
  root.addEventListener('auxclick', (e) => {
    const el = e.button === 1 && e.target.closest('[data-kind]');
    if (!el || el.dataset.kind === 'folder') return;
    if (el.dataset.kind === 'tab') {
      const tab = tabOf(el);
      if (tab) closeTab(tab);
    } else {
      const item = findItem(el.dataset.id)?.item;
      if (item) closeItemTab(item);
    }
  });
}

// 右键菜单:弹出和收起
function bindMenus(scroll) {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input, dialog')) return;
    e.preventDefault();
    const el = e.target.closest('[data-kind]');
    const dot = e.target.closest('[data-space]');
    if (dot) return spaceMenu(e, dot.dataset.space);
    if (!el) return hideMenu();
    if (el.dataset.kind === 'folder') return folderMenu(e, el.dataset.id);
    if (el.dataset.kind === 'tab') {
      const tab = tabOf(el);
      if (tab) tabMenu(e, tab);
    } else {
      const hit = findItem(el.dataset.id);
      if (hit) itemMenu(e, hit);
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#menu')) hideMenu();
  });
  // Esc:关掉开着的菜单(网页里那一条里,这一下算被菜单用掉,那一条不收回;再按一次才收回)
  document.addEventListener('keydown', (e) => e.key === 'Escape' && !e.isComposing && !$('#menu').hidden && hideMenu());
  window.addEventListener('blur', hideMenu);
  scroll.addEventListener('scroll', hideMenu);
  // 列表滚动了:滚上去的内容在顶端渐渐淡掉(样式见 sidepanel.css 的 body.scrolled)
  scroll.addEventListener('scroll', updateScrollFades, { passive: true });
  addEventListener('resize', updateScrollFades);
  // 右键时侧边栏不一定拿到了焦点,之后点网页也就不会触发 blur。所以鼠标离开侧边栏一会儿就收起菜单;
  // 只是划出去又马上回来的,不收
  let leaveTimer;
  document.documentElement.addEventListener('mouseleave', () => (leaveTimer = setTimeout(hideMenu, 400)));
  document.documentElement.addEventListener('mouseenter', () => clearTimeout(leaveTimer));
  document.addEventListener('visibilitychange', () => document.hidden && hideMenu());
}

// 空间圆点、空间菜单按钮、新标签页、清理、Arc 文件选择
function bindControls() {
  $('#spaces').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-space]');
    if (dot) switchSpace(dot.dataset.space);
  });
  $('#space-menu').addEventListener('click', (e) => spaceMenu(e, state.activeSpaceId));
  // 点空间名(或旁边的小箭头、折叠时的数量)折叠/展开这个空间的固定标签
  $('#pins-toggle-area').addEventListener('click', () => {
    const space = activeSpace();
    if (space.pinsCollapsed) delete space.pinsCollapsed;
    else space.pinsCollapsed = true;
    save();
    render();
  });
  // 和 Arc 一样:新标签页 = 打开命令栏(里面什么都不输直接回车,就是一个空白的新标签页)
  $('#new-tab').addEventListener('click', () => chrome.runtime.sendMessage({ [MSG.openCommand]: windowId }));
  $('#clear').addEventListener('click', clearTabs);
}

function bindSearch() {
  const search = $('#search');
  search.addEventListener('input', () => {
    setQuery(search.value);
    render();
  });
  search.addEventListener('keydown', (e) => {
    // 用拼音等输入法打字时,回车是选字、Esc 是取消输入,留给输入法(和命令栏一样)
    if (e.isComposing) return;
    if (e.key === 'Enter') submitSearch(e.ctrlKey || e.metaKey);
    else if (e.key === 'Escape') {
      search.value = '';
      setQuery('');
      render();
      closeSearch();
    }
  });
  // 不管怎么进到搜索框(包括按 Tab 切进来),都展开;空着点到别处就收起来,有搜索词时留着
  search.addEventListener('focus', () => document.body.classList.add('searching'));
  search.addEventListener('blur', () => search.value || document.body.classList.remove('searching'));
  // 按下时不让搜索框失焦,否则空搜索框先因失焦收起,紧接着的点击又把它展开
  $('#search-toggle').addEventListener('mousedown', (e) => e.preventDefault());
  $('#search-toggle').addEventListener('click', () => (document.body.classList.contains('searching') && !search.value ? closeSearch() : openSearch()));
}

function bindKeyboard() {
  // Ctrl/Cmd+Z 撤销最近一次操作;在输入框里时留给文字编辑自己的撤销
  // Esc 取消多选:只留当前标签页
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.target.closest?.('input, textarea, dialog') || $('#dlg').open) return;
    clearSelection();
  });
  // 点空白的地方也取消多选(行、按钮、输入框、菜单、对话框上的点击不算)
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('[data-kind], button, input, #menu, dialog')) clearSelection();
  });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    if (e.target.closest?.('input, textarea, dialog') || $('#dlg').open) return;
    e.preventDefault();
    undo();
  });
}

function bindPage() {
  // 只在收藏夹变宽变窄时重排列数。重排会改变它的高度,如果高度变化也触发,就会在同一帧里反复触发,
  // 浏览器会报「ResizeObserver loop completed with undelivered notifications」;放到下一帧做也是为此
  let favsWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width === favsWidth) return;
    favsWidth = width;
    // 收藏区正在长高、变矮的直接到位:列数要按新宽度重算,旧的目标高度已经不对了
    requestAnimationFrame(() => {
      growHeight($('#favs'));
      layoutFavs();
    });
  }).observe($('#favs'));
  // 侧边栏变宽变窄时底部那一排圆点居中挪了位置,当前空间的标记跟着对上(它是单独画的,见 motion.js)
  let spacesWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width === spacesWidth) return;
    spacesWidth = width;
    requestAnimationFrame(placeSpaceMark);
  }).observe($('#spaces'));

  // favicon 加载失败时换成默认图标
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (img.tagName === 'IMG' && img.src !== FALLBACK_ICON && !nextItemIcon(img)) img.src = FALLBACK_ICON;
    },
    true
  );
}

// 浏览器这边的变化:标签页、后台发来的消息、存储
function bindBrowser() {
  const TAB_EVENTS = ['onCreated', 'onRemoved', 'onUpdated', 'onMoved', 'onAttached', 'onDetached', 'onReplaced', 'onHighlighted'];
  let listening = false;
  const listen = (on) => {
    if (on === listening) return;
    listening = on;
    for (const ev of TAB_EVENTS) chrome.tabs[ev][on ? 'addListener' : 'removeListener'](schedule);
  };
  listen(true);
  // 悬浮条:后台标签页里的那几份看不见超过 1 秒就不听这几种标签页变化(反正不重画,30 份都听的话一次变化要分发 30 次),
  // 看得见了再听,并重新读一遍标签页
  if (INPAGE) {
    let off = null;
    document.addEventListener('visibilitychange', () => {
      clearTimeout(off);
      if (document.hidden) off = setTimeout(() => listen(false), 1000);
      else if (!listening) (listen(true), schedule());
    });
    if (document.hidden) listen(false);
  }
  chrome.tabs.onReplaced.addListener(replaceTabId);
  // 从 Arc 带过来的图标读好了、变了:重画
  onIconsChange(schedule);
  chrome.tabs.onActivated.addListener((info) => {
    if (info.windowId === windowId) followSpace(info.tabId);
    schedule();
  });

  // 后台发现新开的标签页和已有的同地址,已经切过去并关掉了新开的
  chrome.runtime.onMessage.addListener((msg) => {
    const d = msg?.[MSG.deduped];
    if (!d || d.windowId !== windowId || passive()) return;
    // 解释为什么没开新标签页,用户不一定在看侧边栏:轻的样式,照旧停 8 秒
    pushUndo(d.active ? t('switchedToExisting') : t('alreadyOpen'), () => chrome.runtime.sendMessage({ [MSG.openDup]: d }), { light: true, ms: 8000 });
  });
  // 后台把新标签页绑定到了同地址的收藏/固定项:先记上绑定(存储的变化可能还没到),固定项在别的空间就跟过去
  chrome.runtime.onMessage.addListener((msg) => {
    const d = msg?.[MSG.adopted];
    if (!d || d.windowId !== windowId) return;
    bind.set(d.itemId, d.tabId);
    followSpace(d.tabId);
    schedule();
  });

  // 后台刚自动归档了一批:本窗口一次关了 3 个以上时弹提示,点「撤销」全部在原来的空间重新打开(少的不打扰,「最近关闭」里能找回)
  // 监听函数不能写成 async:Chrome 148 起,监听返回 Promise 就算回话(回 null),会抢在真正处理的那个窗口之前回给命令栏
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.[MSG.archived] && !passive()) offerUndoArchive(msg[MSG.archived]);
  });

  // 命令栏选中了一项:是本窗口的就在这里执行,回 true 告诉它有人办(没有侧边栏的窗口由命令栏自己简单处理)
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    const d = msg?.[MSG.command];
    if (!d || d.windowId !== windowId || passive()) return;
    // 先回话:命令栏收到就关上;有的动作(新建空间)要在侧边栏里弹对话框,不能让命令栏等着
    reply(true);
    runCommand(d);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.archiveAfter) setArchiveHours(changes.archiveAfter.newValue);
    if (area === 'local' && changes.lang) {
      setLangPref(changes.lang.newValue);
      applyStaticText();
      render();
    }
    if (area === 'local' && changes.state) {
      setState(changes.state.newValue);
      normalize();
      adoptOrphans(true);
      schedule();
    } else if (area === 'session') {
      // 悬浮条自己用的键(令牌、滚动位置,见 src/inpage.js):不用重画
      if (onlyUiKeys(changes)) return;
      for (const [k, c] of Object.entries(changes)) applySession(k, c.newValue);
      // 从 Arc 搬来的标题(h:<tabId>)是在读标签页时换上的(store.js 的 setTabs):要重新读一遍标签页
      if (Object.keys(changes).some((k) => hasPrefix(k, PREFIX.hint))) schedule();
      else render();
    }
  });
}

export function bindEvents() {
  // 「休眠了多久」每分钟更新一次文字,顺便看看有没有该落的叶子
  setInterval(() => (refreshSleptLabels(), refreshTrail(), refreshLeaves()), 60000);
  const scroll = $('#scroll');
  // 收藏夹在滚动区外面(顶部),行上的点击在整个页面上接
  bindRows(document.body);
  bindLeaves($('#tabs'));
  bindMenus(scroll);
  bindControls();
  bindSearch();
  bindKeyboard();
  bindKeys();
  bindPage();
  bindDrag();
  bindSwipe();
  bindBrowser();
}
