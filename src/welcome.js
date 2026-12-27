// 刚装好时打开的欢迎页(background.js 在 onInstalled 时打开):从 Arc 搬家。一屏只做一件事:
//   第一屏「从 Arc 搬过来」→ Mac 上自动找 Arc 的文件(src/arcfind.js),要先打开「允许访问文件网址」就画给用户看怎么开,
//   开关一动 Chrome 会把扩展重新加载、这一页被关掉,后台再把它打开成 welcome.html#move 接着搬(见 background.js 的 arcMovePending)
//   → 正在搬 → 搬好了:一句话总结、看明细、撤销、怎么打开侧边栏(鼠标移到窗口最左边),下面几张可以跳过的卡片(Arc 里的扩展、密码、快捷键)。
// 找不到、不想开开关、不是 Mac:自己选文件(Mac 上先说文件在哪、要按 ⌘⇧G)。Perch 已经用过一阵的,先给预览再搬。
// 这一页自己也放了网页左边的那一条(welcome.html 加载了 inpage.js),用户在这一页上就能试

import { arcCounts, isArcSidebar, isPristine, parseArc, startsGrouping } from './arc.js';
import { arcExtensions, fileAccess, findArc, isMac } from './arcfind.js';
import { checkArcRollback, moveArc, moveReport, readArcSnapshot, undoMove } from './arcmove.js';
import { preview, report } from './arcreport.js';
import { h } from './dom.js';
import { applyStaticText, setLangPref, t } from './i18n.js';
import { uid } from './store.js';

const $ = (s) => document.querySelector(s);
const PENDING = 'arcMovePending';
const ARC_PATH = '~/Library/Application Support/Arc/StorableSidebar.json';
const PWD_URL = 'arc://password-manager/settings';
// 找到好几份 Arc 时每一份前面的人像、后面的箭头
const PERSON = '<svg viewBox="0 0 20 20" width="16" height="16"><circle cx="10" cy="7" r="3.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4 16.5c.8-3 3.2-4.6 6-4.6s5.2 1.6 6 4.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const CHEVRON = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// 扩展没有图标时用的拼图(和卡片标题上的同一个)
const PUZZLE = '<svg viewBox="0 0 20 20" width="14" height="14"><path d="M8 3.2a1.8 1.8 0 0 1 3.6 0V5h3.1c.7 0 1.3.6 1.3 1.3v2.9h-1.6a1.9 1.9 0 0 0 0 3.8H16v3c0 .7-.6 1.3-1.3 1.3h-3v-1.6a1.9 1.9 0 0 0-3.8 0V17.3H5.3c-.7 0-1.3-.6-1.3-1.3v-3h1.6a1.9 1.9 0 0 0 0-3.8H4V6.3C4 5.6 4.6 5 5.3 5H8z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

const [{ lang }, commands, me] = await Promise.all([chrome.storage.local.get('lang'), chrome.commands.getAll(), chrome.tabs.getCurrent()]);
setLangPref(lang);
applyStaticText();
// 自己选文件那一屏:Mac 上说清楚文件在哪、按 ⌘⇧G;别的系统只说文件名
document.documentElement.classList.toggle('mac', isMac());
document.title = 'Perch';
$('#arc-path').textContent = ARC_PATH;
$('#pwd-url').textContent = PWD_URL;
// 快捷键写 Chrome 里实际生效的那个(被别的扩展占了时是空的,换一句不提快捷键的说法),画成键盘上的键:
// 「⌥ option」「T」,不认识 ⌘、⌥ 这些符号的人也知道按哪个
const key = (cmd) => commands.find((c) => c.name === cmd)?.shortcut;
const KEY_NAMES = { '⌘': 'command', '⌥': 'option', '⇧': 'shift', '⌃': 'control' };
function keycaps(shortcut) {
  const parts = shortcut.includes('+') ? shortcut.split('+') : shortcut.match(/[⌘⌥⇧⌃]|[^⌘⌥⇧⌃]+/g);
  // 键和键之间放一个看不见的「+」:复制出来、读屏念出来是「⌘ command + S」
  const keys = parts.map((k) => h('kbd', {}, KEY_NAMES[k] ? [h('b', {}, k), ' ' + KEY_NAMES[k]] : k));
  return h('span', { class: 'keys' }, ...keys.flatMap((k, i) => (i ? [h('span', { class: 'sr' }, ' + '), k] : [k])));
}
// 一句话里的 {key} 换成画出来的键
function withKeys(el, msg, shortcut) {
  const [before, after = ''] = t(msg, { key: '\u0000' }).split('\u0000');
  el.replaceChildren(before, keycaps(shortcut), after);
}
// 一直开着:不推荐快捷键,只讲侧边栏左上角的按钮和工具栏图标
$('#tip-panel').textContent = t('wlTipPanel');
$('#use-2').textContent = t('wlUse2');
$('#use-3').textContent = t('wlUse3');
if (key('open-command-bar')) withKeys($('#tip-cmd'), 'wlTipCmd', key('open-command-bar'));
else $('#tip-cmd').textContent = t('wlTipCmdNoKey');

// 标签页休眠、醒来会换编号:撤销时按最新的编号去关
const renamed = new Map();
chrome.tabs.onReplaced.addListener((added, removed) => renamed.set(removed, added));
const latest = (id) => (renamed.has(id) ? latest(renamed.get(id)) : id);

// ---------- 换屏 ----------
let current = null;
const backStack = [];
// 停在「正在搬」那一屏 = 正在找文件、读状态或者搬:这时不再开始一次(连点、侧边栏又点了一次导入)
let busy = false;
function show(id, { back = false } = {}) {
  // 「正在搬」那一屏不记:从后面一屏返回时不回到转圈的那一屏
  if (current && current !== id && !back && current !== 's-moving') backStack.push(current);
  current = id;
  busy = id === 's-moving';
  if (id !== 's-done') resetUndo();
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  const el = $('#' + id);
  if (!reduced) {
    el.classList.remove('enter');
    void el.offsetWidth;
    el.classList.add('enter');
  }
  scrollTo(0, 0);
  if (id === 's-allow') placePointer();
}

// 示意图里的小手指:从右下角移到开关上点一下。终点按开关实际的位置算(中英文的文字长短不同)
function placePointer() {
  const fig = $('.mock.chrome');
  const f = fig.getBoundingClientRect();
  const s = $('.mk-switch.flip').getBoundingClientRect();
  const x = s.left - f.left + s.width * 0.6 - 5;
  const y = s.top - f.top + s.height / 2 - 3;
  for (const [k, v] of Object.entries({ px1: x, py1: y, px0: x + 70, py0: f.height + 6 })) fig.style.setProperty('--' + k, `${v}px`);
}
addEventListener('resize', () => current === 's-allow' && placePointer());
for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', () => show(backStack.pop() ?? 's-start', { back: true }));
// chrome:// 的页面不能用普通链接打开
for (const el of document.querySelectorAll('[data-open]')) el.addEventListener('click', () => chrome.tabs.create({ url: el.dataset.open, windowId: me.windowId }));
const copyButton = (btn, text) =>
  btn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(text).catch(() => {});
    btn.textContent = t('wlCopied');
    setTimeout(() => (btn.textContent = t('wlCopy')), 1600);
  });
copyButton($('#copy-path'), ARC_PATH);
copyButton($('#copy-pwd'), PWD_URL);

// ---------- 第一屏 ----------
$('#move').addEventListener('click', startMove);
// 没用过 Arc、直接开始:侧边栏顶上那条「从 Arc 搬过来？」也不用再提示了
const startNow = () => (chrome.storage.local.set({ arcHintDismissed: true }), showReady());
$('#skip').addEventListener('click', startNow);
$('#start-anyway').addEventListener('click', startNow);

async function startMove() {
  if (busy) return;
  // 查开关要等一下:这一下也挡住第二次进来(换到别的屏时 show 会清掉)
  busy = true;
  if (!isMac()) return show('s-pick');
  if (!(await fileAccess())) return show('s-allow');
  show('s-moving');
  const found = await findArc();
  if (!found.length) return show('s-notfound');
  if (found.length === 1) return moveText(found[0].text, found[0].home);
  // 不止一份(别的用户的也读得到):不替用户猜
  $('#who').replaceChildren(
    ...found.map((f) => h('button', { class: 'who-item', onclick: () => moveText(f.text, f.home) }, h('span', { class: 'av', innerHTML: PERSON }), h('span', { class: 'nm' }, f.user), h('span', { class: 'go', innerHTML: CHEVRON })))
  );
  show('s-who');
}

// 去打开开关:在旁边新开一个标签页,是 Perch 在 Chrome 里的详情页;这一页留着,用户切回来还能看示意图。
// 开关一打开,Chrome 重新加载扩展、这一页被关掉,后台把详情页那个标签页换成欢迎页接着搬(记下它的编号)
// 点的时候再看这一页在哪(可能被拖到了别的窗口);已经开过详情页、还停在那里的,切过去,不再开一个
$('#allow').addEventListener('click', async () => {
  const here = await chrome.tabs.getCurrent();
  const { [PENDING]: pending } = await chrome.storage.local.get(PENDING);
  const old = pending && (await chrome.tabs.get(pending.tabId).catch(() => null));
  if (old && /^chrome:\/\/extensions/.test(old.url || old.pendingUrl || '')) {
    // 记号的时间改成现在:后台只认半小时内的记号
    await chrome.storage.local.set({ [PENDING]: { ...pending, tabId: old.id, at: Date.now() } });
    return chrome.tabs.update(old.id, { active: true });
  }
  const tab = await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}`, windowId: here.windowId, index: here.index + 1 });
  await chrome.storage.local.set({ [PENDING]: { tabId: tab.id, at: Date.now() } });
});

// ---------- 自己选文件 ----------
for (const b of document.querySelectorAll('[data-pick]')) b.addEventListener('click', () => show('s-pick'));
for (const b of document.querySelectorAll('[data-choose]')) b.addEventListener('click', pickFile);
function pickFile() {
  const input = $('#file');
  input.value = '';
  input.click();
}
$('#file').addEventListener('change', async () => {
  const file = $('#file').files[0];
  if (file) moveText(await file.text(), null);
});

// ---------- 搬 ----------
let lastMove = null;
async function moveText(text, home) {
  // 先换到「正在搬」:这一屏的按钮马上不见了,连点第二下点不到
  show('s-moving');
  let json, parsed, arc;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!isArcSidebar(json)) return failed(t('arcNotSidebar'));
  try {
    parsed = parseArc(json, uid);
    arc = arcCounts(json);
  } catch (e) {
    console.error(e);
    return failed(t('arcUnreadable'));
  }
  if (!parsed.spaces.length) return failed(t('arcNoSpaces'));
  const { state } = await chrome.storage.local.get('state');
  const previewPristine = isPristine(state);
  const grouping = startsGrouping(state, parsed);
  if (grouping || !previewPristine) {
    $('#s-confirm .lead').hidden = previewPristine;
    $('#confirm-table').replaceChildren(preview(arc, grouping));
    $('#confirm-go').onclick = () => run(parsed, arc, home, previewPristine, grouping);
    return show('s-confirm');
  }
  run(parsed, arc, home, previewPristine);
}

// 读不懂的文件:在自己选文件那一屏选的,就在那一屏下面说,方便重选;别处回到第一屏,下面一行说明
function failed(msg) {
  const fromPick = backStack.at(-1) === 's-pick';
  const note = $(fromPick ? '#pick-note' : '#start-note');
  note.textContent = msg;
  note.hidden = false;
  if (fromPick) show(backStack.pop(), { back: true });
  else show('s-start');
}

let running = false;
async function run(parsed, arc, home, previewPristine, groupingConfirmed = false) {
  if (running) return;
  running = true;
  $('#pick-note').hidden = true;
  show('s-moving');
  const progress = $('#s-moving .progress');
  const done = await moveArc(parsed, {
    windowId: me.windowId,
    previewPristine,
    groupingConfirmed,
    home,
    onProgress: (n, total) => {
      progress.hidden = !total;
      $('#progress-text').textContent = t('wlMovingTabs', { n, total });
      $('#s-moving .bar i').style.width = `${total ? (n / total) * 100 : 0}%`;
    },
  });
  lastMove = done;
  running = false;
  if (!done) return failed(t('spacesChanged'));
  const rows = await moveReport(arc, parsed, done);
  showDone(parsed, arc, done, rows);
  if (home) showExtensions(await arcExtensions(home).catch(() => []));
}

function showDone(parsed, arc, done, rows) {
  $('#done-title').textContent = t('wlDoneTitle');
  const sum = (k) => arc.spaces.reduce((n, s) => n + s[k], 0);
  $('#done-sum').textContent = t('wlCounts', { spaces: arc.spaces.length, favs: arc.favorites, pinned: sum('pinned'), folders: sum('folders'), today: done.opened.length });
  $('#done-sum').hidden = false;
  // 搬过来的空间一个个列出来:emoji(没有就是空间颜色的圆点)加名字
  $('#done-spaces').replaceChildren(...parsed.spaces.map((s) => h('span', { class: 'space' }, s.emoji ? h('span', { class: 'emoji' }, s.emoji) : h('span', { class: 'swatch', style: `--c:${s.color ?? '#8a8f98'}` }), s.name)));
  $('#done-warn').hidden = rows.every((r) => r.ok);
  $('#details-table').replaceChildren(report(rows, parsed, arc, done));
  $('#details-table').hidden = true;
  $('#result-actions').hidden = false;
  $('#details').textContent = t('wlDetails');
  $('#pwd-card').hidden = false;
  $('#ext-card').hidden = true;
  show('s-done');
}

// 没用过 Arc、直接开始:同一屏,不要总结、明细、撤销和密码那张卡片
function showReady() {
  $('#done-title').textContent = t('wlReadyTitle');
  $('#done-sum').textContent = t('wlReadyLead');
  $('#done-spaces').replaceChildren();
  $('#done-warn').hidden = $('#details-table').hidden = $('#result-actions').hidden = true;
  $('#pwd-card').hidden = $('#ext-card').hidden = true;
  show('s-done');
}

function showExtensions(list) {
  if (!list.length) return;
  $('#ext-head').textContent = t('wlExtHead', { n: list.length });
  $('#ext-list').replaceChildren(
    ...list.map((e) =>
      h(
        'li',
        {},
        e.icon ? h('img', { src: e.icon, alt: '', width: 20, height: 20 }) : h('span', { class: 'ext-ph', innerHTML: PUZZLE }),
        h('span', { class: 'name', title: e.name }, e.name),
        h('button', { class: 'chip', onclick: () => chrome.tabs.create({ url: `https://chromewebstore.google.com/detail/${e.id}`, windowId: me.windowId }) }, t('wlExtGo'))
      )
    )
  );
  $('#ext-card').hidden = false;
}

$('#details').addEventListener('click', () => {
  const box = $('#details-table');
  box.hidden = !box.hidden;
  $('#details').textContent = t(box.hidden ? 'wlDetails' : 'wlHideDetails');
});

// 撤销要点两下。两次点击之间若侧栏或备份变了，不能用原来的确认覆盖它。
let undoSnapshot;
function resetUndo() {
  undoSnapshot = null;
  $('#undo').textContent = t('wlUndo');
  $('#undo').classList.remove('sure');
  $('#undo-warn').hidden = true;
}
$('#undo').addEventListener('click', async () => {
  if (!lastMove || running) return;
  if (!$('#undo').classList.contains('sure')) {
    undoSnapshot = readArcSnapshot();
    $('#undo').textContent = t('wlUndoSure');
    $('#undo').classList.add('sure');
    $('#undo-warn').textContent = t('wlUndoWarn');
    $('#undo-warn').hidden = false;
    return;
  }
  running = true;
  try {
    const snapshot = undoSnapshot;
    resetUndo();
    if (await checkArcRollback(() => true, null, lastMove.before, snapshot) === 'stale') {
      $('#undo-warn').textContent = t('spacesChanged');
      $('#undo-warn').hidden = false;
      return;
    }
    await undoMove(lastMove, latest);
    lastMove = null;
  } finally {
    running = false;
  }
  const note = $('#start-note');
  note.textContent = t('wlUndone');
  note.hidden = false;
  backStack.length = 0;
  show('s-start');
});

// ---------- 滑出来看看 ----------
// 这一页上的那一条(inpage.js)听这个事件:滑出并停住,再点一次收回
$('#try-strip').addEventListener('click', () => document.dispatchEvent(new CustomEvent('perch-toggle')));

// ---------- 进来时去哪一屏 ----------
// #move:刚打开开关、后台把这一页换回来了,直接接着搬(地址里的 #move 去掉,刷新时不再搬一次)
// 侧边栏里点「导入…」时,已经开着欢迎页的话就把它换到 #move(见 arcimport.js),这里接着搬
function fromHash() {
  if (location.hash !== '#move') return false;
  window.history.replaceState(null, '', location.pathname);
  startMove();
  return true;
}
addEventListener('hashchange', fromHash);
if (!fromHash()) show('s-start');
