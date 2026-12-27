// 从 Arc 搬家的核心:合进状态、打开 Arc 今日区的网页、撤销。不碰界面,欢迎页(welcome.js)和侧边栏(arcimport.js)都用它。
// 状态直接读写 chrome.storage.local:侧边栏开着的话,它收到存储变化会自己重画(events.js)。
//
// 今日区的网页「先不加载」:建出来后等网址定下来(网页开始返回内容)就让 Chrome 休眠它,点到才加载。
// 不能一建好就休眠:那时网址还没定,Chrome 会把网址也丢掉,点开是空白页。
// 休眠的标签页 Chrome 只显示网址当标题,所以把 Arc 里的标题记在会话存储里(KEY.hint),侧边栏显示它,网页真正载入后后台删掉。
// 归档从搬过来那一刻开始算(KEY.seen)。这些标签页是扩展自己开的,告诉后台不要按相同地址查重(MSG.keepTab)

import { compareCounts, perchCounts, mergeArc } from './arc.js';
import { forgetIcons, importArcIcons } from './arcicons.js';
import { KEY, MSG } from './protocol.js';
import { COLORS, defaultState, uid } from './store.js';

export const BACKUP_KEY = 'stateBeforeArcImport';
// 同时在建、等网址的标签页最多几个:一下子全开,几十个网页同时载入会把电脑拖慢
const POOL = 6;
// 等网址定下来最多等多久;到时还没定(网站很慢或打不开)就不休眠它,让它照常载入,免得丢了网址
const COMMIT_WAIT = 8000;

// 搬:parsed 是 arc.js 的 parseArc 的结果;windowId 是今日区网页开在哪个窗口;onProgress(已开, 总数) 报进度;
// home:Arc 文件夹的网址(自动找到的才有;自己选文件的没有),有就顺带把 Arc 存的图标带过来(arcicons.js)。
// 预览期间若替换/追加模式变了，或现在才需要提示分组，返回 null，不写备份、不开标签页。
export async function moveArc(parsed, { windowId, onProgress, home, previewPristine, groupingConfirmed = false } = {}) {
  const { state: saved, [BACKUP_KEY]: prevBackup } = await chrome.storage.local.get(['state', BACKUP_KEY]);
  // 侧边栏一次都没打开过时还没有状态:当作只有一个空的默认空间。现在开着的标签页没有空间归属,后台会把它们归到当前空间,也就是第一个 Arc 空间
  const before = saved?.spaces?.length ? saved : defaultState();
  const m = mergeArc(before, parsed, { uid, colors: COLORS });
  if (previewPristine !== m.pristine) return null;
  if (!groupingConfirmed && before.spaces.length === 1 && m.state.spaces.length > 1) return null;
  await chrome.storage.local.set({ [BACKUP_KEY]: before, state: m.state });
  // 图标在空间、固定项、收藏都存好以后再读,和打开今日区的网页同时进行、互不等待;出了什么错都只是没有图标。
  // 撤销时先让它停下、等它收尾,再删掉这次存的
  const icons = { cancelled: false };
  icons.job = home ? importArcIcons(home, parsed.arcIds, () => icons.cancelled).catch(() => ({ added: [] })) : Promise.resolve({ added: [] });
  const plan = m.spaceIds.flatMap((spaceId, i) => (parsed.today[i] ?? []).map((tab) => ({ ...tab, spaceId })));
  // 测试用:自动化测试环境里的 Chromium 休眠标签页不稳定,界面测试设 devNoDiscard 跳过休眠;休眠另外在本机装的 Google Chrome 里测
  const { devNoDiscard } = await chrome.storage.local.get('devNoDiscard');
  const openedTabs = await openToday(plan, windowId, onProgress, !devNoDiscard);
  const opened = openedTabs.map((tab) => tab.id);
  return { before, after: m.state, prevBackup, spaceIds: m.spaceIds, pristine: m.pristine, dupFavs: m.dupFavs, opened, openedTabs, icons };
}

// 存储返回的字段顺序可能不同。切换空间、展开/折叠和网页自动更新标题都不是用户编辑。
function content(state) {
  return JSON.stringify(state, function (key, value) {
    if (['activeSpaceId', 'open', 'pinsCollapsed'].includes(key)) return;
    if (key === 'title' && this.url && !this.named) return;
    if (key === 'noHistory' && !value) return;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]]));
  });
}

// 恢复备份始终确认；撤销导入或恢复时，只有用户后来又改过内容才确认。
// 确认期间备份或侧栏又变了就停止，不让另一份备份沿用旧的确认。
export const readArcSnapshot = () => chrome.storage.local.get(['state', BACKUP_KEY]);
export async function checkArcRollback(confirm, applied, expectedBackup, snapshot) {
  const first = await (snapshot ?? readArcSnapshot());
  const backup = first[BACKUP_KEY];
  if (!first.state || !backup || (expectedBackup && content(backup) !== content(expectedBackup))) return 'stale';
  if (applied && content(applied) === content(first.state)) return first;
  if (!(await confirm(first.state, backup))) return null;
  const latest = await readArcSnapshot();
  if (content(first.state) !== content(latest.state) || content(backup) !== content(latest[BACKUP_KEY])) return 'stale';
  return latest;
}

// 对照表:Arc 文件这边(arc.js 的 arcCounts)和存好的状态这边各数各的
export async function moveReport(arc, parsed, done) {
  const { state } = await chrome.storage.local.get('state');
  return compareCounts(arc, perchCounts(state, done.spaceIds, parsed.favorites.map((f) => f.url)));
}

// 标签页的空间只写入会话存储。撤销时重读，已移走或换了网页的标签页由用户继续使用。
async function unchangedTabs(records, checkSpace) {
  if (!records.length) return [];
  const [tabs, spaces] = await Promise.all([
    chrome.tabs.query({}),
    checkSpace && chrome.storage.session.get(records.map(({ id }) => KEY.space(id))),
  ]);
  const open = new Map(tabs.map((tab) => [tab.id, tab]));
  return records.filter(({ id, windowId, spaceId, url }) => {
    const tab = open.get(id);
    return tab && tab.windowId === windowId && url && (tab.pendingUrl || tab.url) === url
      && (!checkSpace || spaces[KEY.space(id)] === spaceId);
  });
}

export function tabsStillInPlace(records, latest) {
  return unchangedTabs(records.map((tab) => ({ ...tab, id: latest(tab.id) })), true);
}

// 撤销这次搬家:状态退回搬之前,备份退回这次之前的那份(没有就删掉),关掉仍在原位的导入标签页,删掉这次带来的图标。
// 标签页休眠、醒来时会换编号,latest 把记下的编号换成现在的
export async function undoMove(done, latest = (id) => id) {
  // 还原侧栏之后原空间可能已不存在，先核对归属，关前再查一次窗口和网址。
  const close = await tabsStillInPlace(done.openedTabs, latest);
  await chrome.storage.local.set({ state: done.before });
  await (done.prevBackup ? chrome.storage.local.set({ [BACKUP_KEY]: done.prevBackup }) : chrome.storage.local.remove(BACKUP_KEY));
  const ids = (await unchangedTabs(close, false)).map((tab) => tab.id);
  if (ids.length) await chrome.tabs.remove(ids).catch(() => {});
  if (done.icons) {
    done.icons.cancelled = true;
    const { added = [] } = (await done.icons.job.catch(() => null)) ?? {};
    if (added.length) await forgetIcons(added).catch(() => {});
  }
}

// 按顺序打开,最多 POOL 个同时在等。只在内存里记最后的编号、初始位置和网址，打不开的不算
async function openToday(plan, windowId, onProgress, sleep) {
  const opened = new Array(plan.length);
  const now = Date.now();
  let next = 0;
  let done = 0;
  onProgress?.(0, plan.length);
  const worker = async () => {
    while (next < plan.length) {
      const i = next++;
      opened[i] = await openOne(plan[i], windowId, now, sleep);
      onProgress?.(++done, plan.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(POOL, plan.length) }, worker));
  return opened.filter(Boolean);
}

async function openOne({ url, title, spaceId }, windowId, now, sleep) {
  const tab = await chrome.tabs.create({ url, active: false, ...(windowId != null && { windowId }) }).catch(() => null);
  if (!tab) return null;
  // 建好马上写上空间,再告诉后台不查重。后台排分组(groups.js)会把还没有空间的标签页归到当前空间:
  // 它读会话存储和写回去之间隔着一段,机器忙时会把这里刚写的覆盖掉,所以网址定下来以后(休眠换了编号的用新编号)再写一遍
  const keys = (id) => ({ [KEY.space(id)]: spaceId, [KEY.seen(id)]: now, [KEY.hint(id)]: title || url });
  await chrome.storage.session.set(keys(tab.id));
  await chrome.runtime.sendMessage({ [MSG.keepTab]: tab.id }).catch(() => {});
  let id = tab.id;
  const firstUrl = await committed(tab.id);
  if (firstUrl && sleep) {
    // 已经载入完的(很快的网站)休眠了标题也还在;休眠换了新编号,会话存储里的记录后台会挪过去
    id = (await chrome.tabs.discard(tab.id).catch(() => null))?.id ?? tab.id;
  }
  if (await chrome.tabs.get(id).catch(() => null)) await chrome.storage.session.set({ [KEY.space(id)]: spaceId });
  // 用首次提交的网址，包含加载时的重定向。之后的导航不能随导入一起撤销。
  return { id, windowId: tab.windowId, spaceId, url: firstUrl || tab.pendingUrl || url };
}

// 等网址定下来:标签页有了 url(建的时候只有 pendingUrl)
function committed(tabId) {
  return new Promise((resolve) => {
    let timer;
    const finish = (ok) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve(ok);
    };
    const onUpdated = (id, _info, tab) => id === tabId && tab.url && finish(tab.url);
    const onRemoved = (id) => id === tabId && finish(false);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    timer = setTimeout(() => finish(false), COMMIT_WAIT);
    chrome.tabs.get(tabId).then((tab) => tab.url && finish(tab.url), () => finish(false));
  });
}
