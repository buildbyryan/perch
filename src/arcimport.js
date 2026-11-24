// 侧边栏里从 Arc 导入的入口:设置菜单或顶上的提示条。Mac 上打开欢迎页走自动搬家(welcome.js);别的系统在这里:
// 选 Arc 的侧边栏文件 → 先看每个空间有几个固定项、文件夹,收藏几个 → 导入(arcmove.js,今日区的网页也打开) →
// 显示对照表(Arc 文件和导入结果两边各数各的,逐项打勾)。解析和计数在 arc.js,两张表在 arcreport.js。
// 导入前把原来的状态存一份(chrome.storage.local 的 stateBeforeArcImport):看完对照表点了确定,提示条上可以马上撤销;
// 以后也可以在设置菜单里「恢复到导入 Arc 之前」。

import { arcCounts, isArcSidebar, isPristine as pristine, parseArc } from './arc.js';
import { BACKUP_KEY, moveArc, moveReport, undoMove } from './arcmove.js';
import { dropUnused, restoreIcons } from './arcicons.js';
import { preview, report } from './arcreport.js';
import { $, h, icon, setNoticeNow } from './dom.js';
import { t } from './i18n.js';
import { forgetListPositions, render } from './render.js';
import { normalize, save, setState, setTabSpace, state, tabSpace, uid, windowId } from './store.js';
import { ask, pushUndo, toast } from './ui.js';

export { BACKUP_KEY };
const HINT_KEY = 'arcHintDismissed';
// 有没有导入前的备份(设置菜单是同步画的,先记下来)
let hasBackup = false;
export const hasArcBackup = () => hasBackup;
// 标签页休眠等情况会换编号:旧编号 -> 新编号。撤销「恢复到导入之前」可能隔很久才按,按最新的编号把标签页放回去
const renamed = new Map();
const latestId = (id) => (renamed.has(id) ? latestId(renamed.get(id)) : id);

// 原来什么都没有:只有一个空的默认空间、没有收藏
const isPristine = () => pristine(state);

// 设置菜单和顶上的提示条都走这里。Mac 上到欢迎页去搬:自动找 Arc 的文件、要开开关时画给用户看,和刚装好时同一个流程(见 welcome.js);
// 别的系统(Windows)照原来的做法,直接弹出选文件(Arc 的 Windows 版文件放在哪还没核实过)
// 已经开着欢迎页的话不再开一个:把它换到 #move 并切过去(欢迎页收到地址变化会接着搬)。
// 连点两下:第一下还在开的时候第二下等它;开好以后再点,会找到刚开的那一页
let opening = null;
export function openArcImport() {
  if (!/Mac/.test(navigator.platform)) return pickArcFile();
  opening ??= (async () => {
    const base = chrome.runtime.getURL('welcome.html');
    const open = (await chrome.tabs.query({})).find((t) => (t.url || t.pendingUrl || '').startsWith(base));
    if (open) {
      await chrome.tabs.update(open.id, { url: base + '#move', active: true });
      await chrome.windows.update(open.windowId, { focused: true }).catch(() => {});
    } else await chrome.tabs.create({ url: base + '#move', windowId });
  })().finally(() => (opening = null));
  return opening;
}

// 刚装好、还什么都没有时,顶上一条提示可以从 Arc 导入。点 × 关掉;有了固定项、收藏或者导入过之后也不再出现。
// 顺带记下有没有导入前的备份、标签页换了哪些编号
export async function initArcHint() {
  chrome.tabs.onReplaced.addListener((added, removed) => renamed.set(removed, added));
  let { [HINT_KEY]: dismissed, [BACKUP_KEY]: backup } = await chrome.storage.local.get([HINT_KEY, BACKUP_KEY]);
  hasBackup = !!backup;
  let drawn = false; // 第一次画不播动画(见 dom.js 的 setNoticeNow)
  const show = () => {
    const bar = $('#arc-bar');
    const on = !dismissed && isPristine();
    if (!dismissed && !on) chrome.storage.local.set({ [HINT_KEY]: true });
    if (drawn) bar.classList.toggle('show', on);
    else {
      setNoticeNow(bar, on);
      if (on) forgetListPositions();
      drawn = true;
    }
    if (!on) return;
    bar.querySelector('.card').replaceChildren(
      h('span', {}, t('arcHint')),
      h('button', { class: 'act', onclick: openArcImport }, t('arcHintGo')),
      h('button', { class: 'ghost', title: t('dismiss'), onclick: () => chrome.storage.local.set({ [HINT_KEY]: true }) }, icon('close'))
    );
  };
  show();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[BACKUP_KEY]) hasBackup = !!changes[BACKUP_KEY].newValue;
    // 换了界面语言也重画(语言在 events.js 里先换好)
    if (!(changes.state || changes[HINT_KEY] || changes.lang)) return;
    if (changes[HINT_KEY]) dismissed = changes[HINT_KEY].newValue;
    show();
  });
}

// 弹出选文件
export function pickArcFile() {
  // 上次弹出后点了取消的,input 还留在页面里
  $('#arc-file')?.remove();
  const input = h('input', { id: 'arc-file', type: 'file', accept: '.json,application/json', style: 'display:none' });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.remove();
    if (file) await importArcText(await file.text());
  });
  document.body.append(input);
  input.click();
}

export async function importArcText(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!isArcSidebar(json)) return toast(t('arcNotSidebar'));
  let parsed, arc;
  try {
    parsed = parseArc(json, uid);
    arc = arcCounts(json);
  } catch (e) {
    console.error(e);
    return toast(t('arcUnreadable'));
  }
  if (!parsed.spaces.length) return toast(t('arcNoSpaces'));
  const go = await ask(t('arcImportTitle'), [], null, t('arcImportGo'), { body: ((b) => (requestAnimationFrame(() => b.classList.toggle('more', b.scrollHeight > b.clientHeight + 1)), b.addEventListener('scroll', () => b.classList.toggle('more', b.scrollTop + b.clientHeight < b.scrollHeight - 1)), b))(preview(arc)) });
  if (!go) return;
  const done = await moveArc(parsed, { windowId });
  try {
    // 对照表的导入结果这一边,从存好的数据重新读出来数,不拿内存里刚拼好的东西
    const rows = await moveReport(arc, parsed, done);
    const body = report(rows, parsed, arc, done);
    const shown = ask(rows.every((r) => r.ok) ? t('arcImportAllOk') : t('arcImportMismatch'), [], null, t('ok'), { body, cancel: false });
    // 空间很多、表格放不下时,底部渐隐,提示还能往下滚
    requestAnimationFrame(() => body.classList.toggle('more', body.scrollHeight > body.clientHeight + 1));
    body.addEventListener('scroll', () => body.classList.toggle('more', body.scrollTop + body.clientHeight < body.scrollHeight - 1));
    await shown;
  } finally {
    // 撤销的提示条等对照表关了再出:对话框开着时点不到它,8 秒一过就没了。对照表出错也照样能撤销。
    // 撤销导入就当没导入过:备份也退回这次导入之前的那份(没有就删掉),「恢复到导入之前」不会把撤销掉的导入又加回来
    pushUndo(t('arcImported', { n: done.spaceIds.length }), () => undoMove(done, latestId), {});
  }
}

// 设置菜单里的「恢复到导入 Arc 之前」:把导入时存的那份写回去。导入之后的改动也一起没了,所以先问一句;
// 备份在确认之后才读(确认框开着时别的窗口可能又导入了一次)。恢复本身也能撤销:所在空间没了的标签页会被归到当前空间,
// 撤销时放回原来的空间。备份留着,不删
export async function restoreBeforeArcImport() {
  if (!(await ask(t('arcRestoreConfirm'), [], null, t('arcRestoreGo'), { body: h('div', { class: 'arc-guide' }, h('p', {}, t('arcRestoreBody'))) }))) return;
  const { [BACKUP_KEY]: backup } = await chrome.storage.local.get(BACKUP_KEY);
  if (!backup) return;
  const now = structuredClone(state);
  const kept = new Set(backup.spaces.map((s) => s.id));
  const moved = [...tabSpace].filter(([, spaceId]) => !kept.has(spaceId));
  await putBack(backup);
  // 从 Arc 带过来的图标不进备份:恢复以后没有哪一项用的网址,图标删掉(撤销这次恢复时放回去);还在用的留着
  const icons = dropUnused(state);
  pushUndo(t('arcRestored'), async () => {
    await restoreIcons(await icons);
    const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
    const back = moved.map(([tabId, spaceId]) => [latestId(tabId), spaceId]).filter(([tabId]) => open.has(tabId));
    await putBack(now, () => Promise.all(back.map(([tabId, spaceId]) => setTabSpace(tabId, spaceId))));
  }, {});
}

// 撤销导入、恢复到导入之前、撤销这次恢复都走这里。标签页所在的空间没了的,由别处归到当前空间。
// after:状态存好以后、重画之前再做的事(撤销恢复时把标签页放回导入的空间:空间先存好,后台才不会把它当成没了的空间;
// 放回去以后再画,列表里不会先出现一下再收起)
async function putBack(s, after) {
  setState(structuredClone(s));
  normalize();
  await save();
  await after?.();
  render();
}
