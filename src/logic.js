// 不碰浏览器和页面的纯逻辑,可以直接用 node --test 测。

import { hasPrefix, KEY, PREFIX } from './protocol.js';

// 搜索栏里输入的文字如果是网址,补全成能打开的地址;否则返回 null(当作搜索词)
export function toUrl(text) {
  if (/\s/.test(text)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(about|chrome):/i.test(text)) return text;
  if (/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#].*)?$/i.test(text)) return 'https://' + text;
  return null;
}

// 相同地址查重时比较用的地址:忽略 # 锚点;#/ 和 #! 开头的是单页应用的路由,保留。不是网页则返回 null
export function addressOf(url) {
  if (!/^https?:/i.test(url)) return null;
  const i = url.indexOf('#');
  return i < 0 || /^#[/!]/.test(url.slice(i)) ? url : url.slice(0, i);
}

// 空间的固定区里可以有文件夹:{ id, folder: true, name, open, noHistory?, items: [项] },只在顶层,不嵌套
export const isFolder = (x) => !!x?.folder;
// 固定区里所有的固定项(展开文件夹),按显示顺序
export const pinnedItems = (space) => (space?.pinned ?? []).flatMap((x) => (isFolder(x) ? x.items : [x]));
// 固定区里放固定项的所有数组:顶层,和每个文件夹
export const pinnedLists = (space) => [space.pinned, ...space.pinned.filter(isFolder).map((f) => f.items)];
// 放在「不记录历史」文件夹里的固定项 id
export const privateItemIds = (state) =>
  new Set((state?.spaces ?? []).flatMap((s) => s.pinned.filter((x) => isFolder(x) && x.noHistory).flatMap((f) => f.items.map((i) => i.id))));

// 收藏/固定项绑定的标签页是否已经离开了它的固定地址(点进了别的页面)。锚点的差别不算离开
export function isAway(itemUrl, tabUrl) {
  if (!itemUrl || !tabUrl) return false;
  return (addressOf(itemUrl) ?? itemUrl) !== (addressOf(tabUrl) ?? tabUrl);
}

// 地址相同的收藏/固定项:收藏夹所有空间共用,固定项只看 spaceId 这个空间。返回 [{ item, spaceId? }],收藏在前
export function itemsAt(state, address, spaceId) {
  const pinned = pinnedItems(state?.spaces?.find((s) => s.id === spaceId));
  return [...(state?.favorites ?? []).map((item) => ({ item })), ...pinned.map((item) => ({ item, spaceId }))].filter(
    ({ item }) => addressOf(item.url) === address
  );
}

// 每个标签页属于哪个空间:tabId -> 空间 id,所有空间共用的(绑定到收藏的)是 ANY_SPACE。
// 绑定到固定项的属于固定项所在的空间,其余看会话存储里记的空间;都没有的不在结果里
export const ANY_SPACE = '*';
export function tabSpaces(state, session) {
  const itemSpace = new Map();
  for (const item of state?.favorites ?? []) itemSpace.set(item.id, ANY_SPACE);
  for (const s of state?.spaces ?? []) for (const item of pinnedItems(s)) itemSpace.set(item.id, s.id);
  const out = new Map();
  for (const [k, v] of Object.entries(session)) if (hasPrefix(k, PREFIX.space)) out.set(+k.slice(2), v);
  for (const [k, v] of Object.entries(session)) if (hasPrefix(k, PREFIX.bind) && itemSpace.has(k.slice(2))) out.set(v, itemSpace.get(k.slice(2)));
  return out;
}

// 标签页的网址:还在加载的看 pendingUrl
export const urlOf = (tab) => tab.url || tab.pendingUrl || '';

// 存进 chrome.storage.local 的标签页快照(重启、重新加载后靠它把数据对回去,见 background.js 的 saveSnapshot)。
// 无痕窗口的标签页不存:不把无痕的网址写进本机存储。p(父标签页)是父标签页在快照里的下标,按过滤后的列表算;
// 父标签页是无痕的(或者不在了)就没有 p
// groups 是现在所有的标签页分组
export function snapshotTabs(tabs, session, groups = []) {
  const kept = tabs.filter((t) => !t.incognito);
  const pos = new Map(kept.map((t, i) => [t.id, i]));
  const groupOf = new Map(groups.map((g) => [g.id, g]));
  const binds = new Map();
  for (const [k, v] of Object.entries(session)) {
    if (hasPrefix(k, PREFIX.bind)) binds.set(v, [...(binds.get(v) ?? []), k.slice(2)]);
  }
  return kept.map((t) => ({
    id: t.id,
    i: t.index,
    u: urlOf(t),
    s: session[KEY.space(t.id)],
    a: session[KEY.alias(t.id)],
    p: pos.get(session[KEY.parent(t.id)]),
    b: binds.get(t.id),
    z: session[KEY.slept(t.id)],
    v: session[KEY.seen(t.id)],
    l: session[KEY.loose(t.id)],
    g: session[KEY.group(t.groupId)], // 所在的分组是哪个空间的('' 是用户的)
    o: session[KEY.made(t.groupId)], // 所在的分组是不是后台建的
    n: groupOf.get(t.groupId)?.title, // 所在的分组的名字、颜色:重启后对得上才采信 g、o(见 groupOwner)
    c: groupOf.get(t.groupId)?.color,
  }));
}

// 重启、更新后,现在的一个分组是谁的:看里面对上了快照的标签页(entries,快照里的条目)原来在谁的分组里。
// 返回 { space: 空间 id 或 ''(用户的), made: 是不是后台建的 };看不出来返回 null。
// 标签页对快照只看网址和位置,会对错人(两个窗口里同一个位置开着同一个网址):分组现在的名字、颜色和那个标签页原来所在的分组不一样、
// 也不是它说的那个空间现在的名字、颜色时,它的说法不采信。
// 说法不一致时取多数(一样多就当成用户的),不算后台建的;里面没对上快照的标签页(有 strangers 个)比对上的还多,也不算
// (个别对不上是常事:关浏览器前一刻网页自己跳了地址,刚从里面点开了新的)。
// old:快照是旧版本存的,没记分组。那些版本里空间的分组一直由后台管着(名字、颜色、成员),所以名字和颜色都和某个空间一致、
// 里面的标签页全对上了而且都属于这个空间的,才算后台建的
export function groupOwner(entries, { old, strangers, group, spaces }) {
  if (old) {
    const space = spaces.find((s) => s.name === group.title && groupColor(s.color) === group.color);
    const pins = new Set(space && pinnedItems(space).map((i) => i.id));
    const mine = (e) => e.s === space.id || e.b?.some((id) => pins.has(id));
    return space && !strangers && entries.length && entries.every(mine) ? { space: space.id, made: true } : null;
  }
  const looks = (title, color) => group.title === title && group.color === color;
  const sure = (e) => {
    const space = spaces.find((s) => s.id === e.g);
    return looks(e.n, e.c) || (!!space && looks(space.name, groupColor(space.color)));
  };
  const votes = new Map();
  for (const e of entries) if (e.g != null && sure(e)) votes.set(e.g, (votes.get(e.g) ?? 0) + 1);
  if (!votes.size) return null;
  const [space] = [...votes].sort(([a, x], [b, y]) => y - x || !!a - !!b)[0];
  return { space, made: !!space && strangers <= entries.length && votes.size === 1 && entries.every((e) => e.g == null || (e.o && sure(e))) };
}

// 搜索词为空,或者任意一段文字包含它(不分大小写)
export function matchesQuery(query, texts) {
  const q = query.trim().toLowerCase();
  return !q || texts.some((t) => (t || '').toLowerCase().includes(q));
}

// 收藏格一行放几个:照 Arc 的实际表现(侧边栏 360 宽时):最多 4 个一行;
// 不超过就一行放下;多于 4 个时在 4 和 3 里选最后一行空位少的,一样多选 4(5→3,6→3,7→4,9→3,10→4,11→4)。
// 太窄放不下 4 个时(每块最窄 min=64),最多放几个就按那个数和少一个比,但不少于 2 列;最多只放得下 1 个时才是 1 列。
// 一行最多 2 个时(悬浮条 165 宽,收藏区 149)固定 2 列,1 个收藏也是半宽。
// 最后一行不满时格子不拉宽,和上面的一样宽、靠左(sidepanel.css 的 .tile)。
// min 取 64 而不是 70:收藏区 149 时 70 只多出 1 点,宽度读成 147 就会掉成 1 列
export function favColumns(count, width, { min = 64, gap = 8, max = 4 } = {}) {
  const most = Math.min(max, Math.max(1, Math.floor((width + gap) / (min + gap))));
  if (most === 2) return 2;
  if (count <= most) return Math.max(1, count);
  let best = most;
  let bestEmpty = Infinity;
  for (let c = most; c >= Math.max(2, most - 1); c--) {
    const empty = Math.ceil(count / c) * c - count;
    if (empty < bestEmpty) (best = c), (bestEmpty = empty);
  }
  return best;
}

// 把标签页按树形排好:[{ tab, depth }],最多两级(depth 0 / 1)。父标签页不在列表里的子标签按顶级显示。
// listed 是要显示的标签页(带 id),parentOf 是 tabId -> 父 tabId 的 Map
export function buildTree(listed, parentOf) {
  const ids = new Set(listed.map((t) => t.id));
  const kids = new Map();
  const roots = [];
  for (const t of listed) {
    const p = parentOf.get(t.id);
    if (p == null || p === t.id || !ids.has(p)) roots.push(t);
    else if (kids.has(p)) kids.get(p).push(t);
    else kids.set(p, [t]);
  }
  const out = [];
  const seen = new Set();
  const walk = (t, depth) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    out.push({ tab: t, depth });
    for (const k of kids.get(t.id) ?? []) walk(k, 1);
  };
  roots.forEach((t) => walk(t, 0));
  // 父子关系万一成环,剩下的按顶级兜底
  listed.forEach((t) => walk(t, 0));
  return out;
}

// 拖拽落点:应插在第几个元素之前(-1 = 末尾)。rects 是各元素的位置({ top, bottom, left, width, height }),
// 列表按上下半区判断,网格(收藏夹)按行和左右半区判断
export function dropBefore(rects, x, y, grid) {
  return rects.findIndex((r) => (grid ? y < r.top || (y <= r.bottom && x < r.left + r.width / 2) : y < r.top + r.height / 2));
}

// 拖拽落点:指针落在第几行的中间部分(-1 = 没有)。落在中间 = 要成为它的子标签,上下边缘仍是排序
export function dropInto(rects, y) {
  return rects.findIndex((r) => y > r.top + r.height * 0.28 && y < r.bottom - r.height * 0.28);
}

// 空间颜色 -> 最接近的 Chrome 标签页分组颜色(分组只支持这几种)
const GROUP_COLORS = {
  grey: '#8a8f98',
  blue: '#6b7cff',
  red: '#e5687a',
  yellow: '#d9a927',
  green: '#4fae6e',
  pink: '#e86fb8',
  purple: '#a06be0',
  cyan: '#3aa7b8',
  orange: '#f0913f',
};
export function groupColor(hex) {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = /^#[0-9a-f]{6}$/i.test(hex ?? '') ? rgb(hex) : rgb(GROUP_COLORS.grey);
  let best = 'grey';
  let bestDist = Infinity;
  for (const [name, h] of Object.entries(GROUP_COLORS)) {
    const [r2, g2, b2] = rgb(h);
    const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (d < bestDist) [best, bestDist] = [name, d];
  }
  return best;
}

// 顶部标签栏应有的样子:[{ spaceId, ids }],从左到右。spaceId 为 null 的一块是收藏(不进分组)。
// 顺序和侧边栏一致:收藏;然后每个空间按空间顺序,先固定标签,再列表(子标签紧跟父标签)。
// tabs 是本窗口未被浏览器原生固定的标签页(按 index 排好);不属于任何现有空间的归入当前空间。
// 空间里有用户从分组里拿出来的标签页(带 l: 标记,不再进分组)时,这个空间最多拆成三块:在分组左边的(out)、进分组的、在分组右边的(out)。
// 左右按标签页现在的位置算,所以排好以后再算一遍还是一样。groupOf:空间 id -> 它在这个窗口里的分组;
// 还没有分组时,以要进分组的标签页里最靠左的那个为界
export function buildLayout(state, session, tabs, groupOf = new Map()) {
  const spaceIds = new Set((state?.spaces ?? []).map((s) => s.id));
  const spaceOf = tabSpaces(state, session);
  const ids = new Set(tabs.map((t) => t.id));
  const pos = new Map(tabs.map((t, i) => [t.id, i]));
  const boundTab = (item) => {
    const id = session[`${PREFIX.bind}:${item.id}`];
    return ids.has(id) ? id : null;
  };
  const used = new Set();
  const take = (id) => (id == null || used.has(id) ? [] : (used.add(id), [id]));
  const parents = new Map();
  for (const [k, v] of Object.entries(session)) if (hasPrefix(k, PREFIX.parent)) parents.set(+k.slice(2), v);

  const chunks = [{ spaceId: null, ids: (state?.favorites ?? []).flatMap((item) => take(boundTab(item))) }];
  const pinned = new Set((state?.spaces ?? []).flatMap((s) => pinnedItems(s).map(boundTab)).filter((id) => id != null));
  const home = (t) => {
    const s = spaceOf.get(t.id);
    return spaceIds.has(s) ? s : state?.activeSpaceId;
  };
  for (const space of state?.spaces ?? []) {
    const listed = tabs.filter((t) => !used.has(t.id) && !pinned.has(t.id) && home(t) === space.id);
    const pins = pinnedItems(space).flatMap((item) => take(boundTab(item)));
    const part = (ok) => [...pins.filter(ok), ...buildTree(listed.filter((t) => ok(t.id)), parents).flatMap(({ tab }) => take(tab.id))];
    const isOut = (id) => !!session[`${PREFIX.loose}:${id}`];
    const all = [...pins, ...listed.map((t) => t.id)];
    if (!all.some(isOut)) {
      chunks.push({ spaceId: space.id, ids: part(() => true) });
      continue;
    }
    const members = groupOf.has(space.id) ? tabs.filter((t) => t.groupId === groupOf.get(space.id)).map((t) => t.id) : [];
    const edge = Math.min(...(members.length ? members : all.filter((id) => !isOut(id))).map((id) => pos.get(id)));
    chunks.push(
      { spaceId: space.id, out: true, ids: part((id) => isOut(id) && pos.get(id) < edge) },
      { spaceId: space.id, ids: part((id) => !isOut(id)) },
      { spaceId: space.id, out: true, ids: part((id) => isOut(id) && pos.get(id) >= edge) }
    );
  }
  return chunks.filter((c) => c.ids.length);
}

// 标签页不在内存里:被 Chrome 回收了(discarded),或者重启后恢复出来还没加载(status 为 unloaded)。点进去都要重新加载
export const isUnloaded = (tab) => !!tab && (tab.discarded || tab.status === 'unloaded');

// 一段时长的粗略说法,取最大的单位:{ unit: 'now' | 'minutes' | 'hours' | 'days', n }。写成文字见 i18n.js 的 formatDuration
export function durationParts(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return { unit: 'now', n: 0 };
  if (min < 60) return { unit: 'minutes', n: min };
  const hours = Math.floor(min / 60);
  if (hours < 24) return { unit: 'hours', n: hours };
  return { unit: 'days', n: Math.floor(hours / 24) };
}

// 休眠了多久。since 是开始休眠的时间(毫秒)
export const sleptFor = (since, now = Date.now()) => durationParts(now - since);

// 能手动休眠:在内存里,而且不是当前正在看的标签页(Chrome 不允许回收当前标签页)
export const canDiscard = (tab) => !!tab && !tab.active && !isUnloaded(tab);

// 足迹:每个窗口最近离开的标签页,记最近 10 个(在侧边栏里关掉当前标签页时沿着它往回走,见 tabs.js 的 returnBeforeClose)。
// 侧边栏在其中最近的几个(TRAIL_SHOW 个,固定,设置里不能改)左边画一道越来越淡的竖条,离开 10 分钟后不再画
export const TRAIL_SIZE = 10;
export const TRAIL_TTL = 10 * 60000;
export const TRAIL_SHOW = 3;
// 切到 tabId 之后的足迹。rec 是原来的 { active, trail };prevAlive 为假表示原来的当前标签页已经关掉了,不留足迹
export function nextTrail(rec, tabId, now, prevAlive = true) {
  const prev = rec?.active;
  let trail = (rec?.trail ?? []).filter((x) => x.id !== tabId);
  if (prev != null && prev !== tabId && prevAlive) trail = [{ id: prev, at: now }, ...trail.filter((x) => x.id !== prev)];
  return { active: tabId, trail: trail.slice(0, TRAIL_SIZE) };
}
// 落叶:很久没进去过的标签页,离上次离开先空出一天(LEAF_GRACE 小时),之后每再过 N 小时落一片叶子,最多 LEAF_MAX 片。
// N 固定是 LEAF_HOURS(设置里不能改;以前存在 chrome.storage.local 的 leaves 不再读)
export const LEAF_MAX = 12;
export const LEAF_GRACE = 24;
export const LEAF_HOURS = 12;
export const leafCount = (since, now, hours) =>
  hours > 0 && since ? Math.min(LEAF_MAX, Math.max(0, Math.floor((now - since - LEAF_GRACE * 3600000) / (hours * 3600000)))) : 0;

// 足迹还剩多少(1 = 刚离开,0 = 到 10 分钟):竖条的长度和深浅都按它缩小、变淡
export const trailLeft = (at, now) => Math.min(1, Math.max(0, 1 - (now - at) / TRAIL_TTL));

// ---------- 命令栏(见 src/command.js)的匹配和排序 ----------

// 中文、日文、韩文的字(打分、搜历史、标出匹配的字时要另外处理,见下面的 matchScore、src/histsearch.js 和 command.css 的 mark.cjk)
export const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

// 一段文字和搜索词有多匹配:完全相同 100,开头相同 80,某个词的开头 60,包含 40,不匹配 0。不分大小写。
// 中文这几种文字不用空格分词,搜索词两个字以上、在中间对上也算「某个词的开头」(在「季度规划笔记」里搜「规划」,
// 和英文在「planning notes」里搜「plan」一样能当最佳匹配);只打一个字时还算「包含」,免得刚打第一个字结果就乱跳
// 网址先去掉 https://、www. 再比,这样输入 git 能排出 github.com
export function matchScore(q, text) {
  // 两边都去掉 http(s)://、www.:粘贴进来的完整网址也能对上开着的同一个网页。
  // 只去这两种:chrome://extensions 去掉开头就只剩 extensions,会对上标题以它开头的随便哪个网页
  const bare = (x) => x.replace(/^https?:\/\/(www\.)?/, '');
  q = bare(q.trim().toLowerCase());
  if (!q || !text) return 0;
  const s = bare(String(text).toLowerCase());
  if (s === q) return 100;
  if (s.startsWith(q)) return 80;
  const i = s.indexOf(q);
  if (i < 0) return 0;
  return /[^\p{L}\p{N}]/u.test(s[i - 1]) || (q.length >= 2 && CJK.test(q[0])) ? 60 : 40;
}

// 命令栏里把标题中和搜索词一样的那一段标出来:返回 [前面, 匹配的, 后面],没有就 null。和 matchScore 一样不分大小写、整段匹配
export function splitMatch(text, q) {
  q = q.trim().toLowerCase();
  const s = String(text ?? '');
  const i = q ? s.toLowerCase().indexOf(q) : -1;
  return i < 0 ? null : [s.slice(0, i), s.slice(i, i + q.length), s.slice(i + q.length)];
}

// 命令栏的结果:candidates 是 [{ group, texts, recency, ... }],group 是 tab / item / history / archive / action。
// 每组按匹配分、再按最近用过的时间排,每组最多 cap 个;分数最高的一个(至少 60 分)提到最前面当「最佳匹配」。
// 搜索词为空时不打分:最近用过的标签页和全部动作
export function rankCommand(q, candidates, cap = 6) {
  const groups = ['tab', 'item', 'history', 'archive', 'action'];
  const scored = candidates
    // 搜索词为空时不列归档的(太多,也不是想找的)
    .map((c) => ({ ...c, score: q.trim() ? Math.max(0, ...c.texts.map((x) => matchScore(q, x))) : c.group === 'archive' ? 0 : 1 }))
    .filter((c) => c.score > 0);
  const byGroup = groups.map((g) =>
    scored
      .filter((c) => c.group === g)
      .sort((a, b) => b.score - a.score || (b.recency ?? 0) - (a.recency ?? 0))
      .slice(0, cap)
  );
  const all = byGroup.flat();
  const best = q.trim() ? all.reduce((a, b) => (b.score > (a?.score ?? 0) ? b : a), null) : null;
  return { top: best && best.score >= 60 ? best : null, groups: byGroup.map((list, i) => ({ group: groups[i], list: list.filter((c) => c !== best || best.score < 60) })) };
}

// ---------- 今日标签自动归档(见 src/archive.js) ----------
// 多久没进去过的标签页自动关掉、记进归档(左下角「最近关闭」里能找回来),和 Arc 一样。0 = 不归档
export const ARCHIVE_HOURS = 12;
export const ARCHIVE_CHOICES = [12, 24, 168];
// 该不该归档:离开它的时间取「我们记的上次离开时间(seen)」和 Chrome 的 lastAccessed 里晚的那个——
// 浏览器重启、扩展更新后我们记的可能是很早以前的旧值,只看它会把刚看过的标签页关掉;
// since:打开这个功能的时间,之前的不算,不然一装上,早就很久没碰的标签页会被一下子关掉一大批。
// 不归档:当前标签页、正在出声的、Chrome 原生固定的、绑在收藏/固定项上的(bound)、上了「保持唤醒」锁的
export function archiveDue(tab, { seen, since = 0, hours, now, bound }) {
  if (!hours || tab.active || tab.audible || tab.pinned || bound || tab.autoDiscardable === false) return false;
  const left = Math.max(seen ?? 0, tab.lastAccessed ?? 0, since);
  return left > 0 && now - left >= hours * 3600000;
}

// ---------- 点收藏/固定项时要不要载回固定网址(见 src/items.js 的 openItem) ----------
// 多久没用过的项的标签页算「没在用了」:点它时载回固定网址,而不是切回停在别处的页面(比如登录过期后跳到的过期页)
export const STALE_HOURS = 12;
// 绑定的标签页离开了固定网址,并且没在用了,点项时就载回固定网址再切过去;正在用着的只切过去,不刷掉写到一半的东西。
// 没在用了:休眠了(Chrome 回收的、重启后还没加载的,或我们记了休眠时间 slept)、重启后恢复出来还没被点开过(restored),
// 或者上次用它已经过了 STALE_HOURS 小时。上次用它的时间取我们记的上次离开时间(seen)和 Chrome 的 lastAccessed(上次切到它)里晚的那个,
// 两个都没有就不算
export function shouldReturnHome(itemUrl, tab, { slept, restored, seen, now }) {
  // 当前标签页(用户正看着的)一律不载回,免得刷掉正在用的页面;想回固定网址点行上的返回按钮
  if (!tab || tab.active || !isAway(itemUrl, tab.url || tab.pendingUrl)) return false;
  if (isUnloaded(tab) || slept != null || restored) return true;
  const used = Math.max(seen ?? 0, tab.lastAccessed ?? 0);
  return used > 0 && now - used >= STALE_HOURS * 3600000;
}

// 侧边栏快照(render.js 存、boot.js 先画)里去掉动效中途的内联样式。只改标签里 style="…" 的值:
// 标题、网址里出现 scale: 之类的文字不能被当成样式吃掉(属性值里的双引号会被写成 &quot;,所以 style 的值不会跨出引号)
const MOTION_STYLE = / ?(translate|animation-delay|scale|border-radius|clip-path): [^;]*;?/g;
export const stripMotionStyles = (html) => html.replace(/<[^>]*>/g, (tag) => tag.replace(/ style="([^"]*)"/g, (_, css) => ` style="${css.replace(MOTION_STYLE, '')}"`));
