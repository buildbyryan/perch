// 后台:今日标签自动归档。每 10 分钟看一遍,多久没进去过的普通标签页关掉,记进归档(chrome.storage.local 的 archive,
// 新的在前,最多 200 条);侧边栏左下角「最近关闭」里列出最近的几条,命令栏能搜到全部,点一下在原来的空间重新打开。
// 一次归档了标签页,侧边栏会弹「自动归档了 N 个 · 撤销」(见 events.js)。
// 多久算久在设置里选(archiveAfter,小时,0 = 不归档,默认 12)。几道保险:
//   - 计时从打开这个功能那一刻算起(archiveSince):刚装上时已经很久没碰的标签页不会被一下子关掉
//   - 浏览器启动、扩展装上、更新、停用后再启用之后的半小时内不归档:这时会话数据还在恢复,哪些标签页绑在收藏/固定项上还不知道。
//     判断办法是会话存储里没有 _archiveGrace 这个键(这几种情况会话存储都会被清空),就记下「现在 + 半小时」,这一遍什么都不关。
//     不靠 onStartup / onInstalled:它们要等后台脚本跑完才来,比第一遍扫描晚
//   - 不归档:当前标签页、出声的、原生固定的、绑在收藏/固定项上的、上了保持唤醒锁的(logic.js 的 archiveDue),
//     还有别人的标签页分组里的、「不记录历史」的空间和文件夹里的、无痕窗口里的
//   - 父标签页被归档时,子标签页不跟着关(先解开父子关系)

import { ARCHIVE_HOURS, archiveDue, pinnedItems, privateItemIds } from './logic.js';
import { hasPrefix, KEY, MSG, PREFIX } from './protocol.js';

export const ARCHIVE = 'archive';
const SINCE = 'archiveSince';
// 会话存储:这个时间之前不归档(浏览器启动、扩展装上或更新时设成半小时以后)
const GRACE = '_archiveGrace';
const GRACE_MS = 30 * 60000;
const MAX = 200;

let running = null;
// 同一时刻只扫一遍(service worker 被闹钟叫醒时,启动时的那一遍和闹钟那一遍会撞上)
export const sweep = () => (running ??= doSweep().finally(() => (running = null)));

async function doSweep() {
  const stored = await chrome.storage.local.get(['archiveAfter', SINCE, ARCHIVE, 'state']);
  const hours = stored.archiveAfter ?? ARCHIVE_HOURS;
  if (!hours) return;
  const session = await chrome.storage.session.get(null);
  // _testClockAhead:只有自动化测试用,把时钟往后拨,模拟过了很久;平时不存在
  const now = Date.now() + (session._testClockAhead ?? 0);
  if (!stored[SINCE]) return chrome.storage.local.set({ [SINCE]: now });
  if (!(GRACE in session)) return chrome.storage.session.set({ [GRACE]: Date.now() + GRACE_MS });
  // 保护期按真实时间算(它管的是启动后真的过了多久,和测试里拨快的时钟无关)
  if (Date.now() < session[GRACE]) return;
  const state = stored.state ?? { spaces: [], favorites: [] };
  // 只算还在的收藏、固定项的绑定:撤销导入、恢复到导入之前以后,被拿掉的项的绑定记录还在(撤销时要靠它接回去),和 groups.js 一样过滤
  const itemIds = new Set([...state.favorites, ...state.spaces.flatMap(pinnedItems)].map((i) => i.id));
  const bound = new Set(Object.entries(session).filter(([k]) => hasPrefix(k, PREFIX.bind) && itemIds.has(k.slice(2))).map(([, v]) => v));
  // 不是空间的标签页分组(用户自己建的、别的扩展建的)不归本扩展管,里面的标签页不归档。
  // 算空间的:记着一个还在的空间,或者空间没了、但确认是后台建的(和 groups.js 一样)
  const spaceIds = new Set(state.spaces.map((s) => s.id));
  const spaceGroups = new Set(Object.keys(session).filter((k) => hasPrefix(k, PREFIX.group) && (spaceIds.has(session[k]) || (session[k] && session[KEY.made(k.slice(2))]))).map((k) => +k.slice(2)));
  const foreign = (t) => t.groupId !== -1 && !spaceGroups.has(t.groupId);
  // 「不记录历史」的空间,和「不记录历史」的文件夹里固定项绑定的标签页:归档会把网址、标题存下来,不归档
  const privateSpaces = new Set(state.spaces.filter((s) => s.noHistory).map((s) => s.id));
  const privateItems = privateItemIds(state);
  const privateTabs = new Set(Object.entries(session).filter(([k]) => hasPrefix(k, PREFIX.bind) && privateItems.has(k.slice(2))).map(([, v]) => v));
  const isPrivate = (t) => t.incognito || privateSpaces.has(session[KEY.space(t.id)]) || privateTabs.has(t.id);
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  const due = tabs.filter((t) => !foreign(t) && !isPrivate(t) && archiveDue(t, { seen: session[KEY.seen(t.id)], since: stored[SINCE], hours, now, bound: bound.has(t.id) }));
  if (!due.length) return;
  const ids = new Set(due.map((t) => t.id));
  // 子标签页不跟着父标签页一起被关(关父标签页时后台会连带关掉子标签,见 background.js):先解开,子标签变成普通标签页
  const detach = Object.entries(session)
    .filter(([k, v]) => hasPrefix(k, PREFIX.parent) && ids.has(v) && !ids.has(+k.slice(2)))
    .map(([k]) => k);
  if (detach.length) await chrome.storage.session.remove(detach);
  // 记录用真实的时间(和 Chrome「最近关闭」里的时间对得上)
  const at = Date.now();
  const entries = due.map((t) => ({ url: t.url || t.pendingUrl, title: session[KEY.hint(t.id)] ?? t.title, icon: t.favIconUrl, spaceId: session[KEY.space(t.id)], windowId: t.windowId, at, loose: session[KEY.loose(t.id)] }));
  await chrome.storage.local.set({ [ARCHIVE]: [...entries, ...(stored[ARCHIVE] ?? [])].slice(0, MAX) });
  await chrome.tabs.remove([...ids]).catch(() => {});
  // 告诉各窗口的侧边栏:弹一条可以撤销的提示
  chrome.runtime.sendMessage({ [MSG.archived]: { at } }).catch(() => {});
}

export function startArchive() {
  chrome.alarms.create('archive', { periodInMinutes: 10 });
  chrome.alarms.onAlarm.addListener((a) => a.name === 'archive' && sweep());
  chrome.storage.onChanged.addListener((changes, area) => {
    const c = area === 'local' && changes.archiveAfter;
    if (!c) return;
    // 从「不归档」改成归档:从现在开始计时
    if (c.oldValue === 0 && c.newValue) chrome.storage.local.set({ [SINCE]: Date.now() });
    else sweep();
  });
  sweep();
}

// 撤销某一次自动归档:windowId 这个窗口里那一次(at)归档的,在原来的空间重新打开,并从归档里拿掉。返回重新打开的 [{ tabId, spaceId }]
// 一条一条来:中途出错(比如窗口已经关了)时,已经重开的那几条从归档里拿掉了,不会留下重复的
export async function reopenArchive(at, windowId) {
  const { [ARCHIVE]: list = [] } = await chrome.storage.local.get(ARCHIVE);
  const opened = [];
  for (const a of list.filter((x) => x.at === at && x.windowId === windowId)) {
    const tab = await chrome.tabs.create({ url: a.url, windowId, active: false }).catch(() => null);
    if (!tab) break;
    // 归档前就是从分组里拿出来的:先记上,后台才不会把它归进分组
    if (a.loose) await chrome.storage.session.set({ [KEY.loose(tab.id)]: 1 });
    opened.push({ tabId: tab.id, spaceId: a.spaceId });
    const now = (await chrome.storage.local.get(ARCHIVE))[ARCHIVE] ?? [];
    const i = now.findIndex((x) => x.at === a.at && x.url === a.url && x.windowId === a.windowId);
    if (i >= 0) now.splice(i, 1);
    await chrome.storage.local.set({ [ARCHIVE]: now });
  }
  return opened;
}
