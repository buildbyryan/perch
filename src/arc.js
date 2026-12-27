// 从 Arc 搬家:解析 Arc 的侧边栏文件(~/Library/Application Support/Arc/StorableSidebar.json),换成本扩展的空间、收藏、固定项。
// 不碰浏览器的纯逻辑,可以直接用 node --test 测(test/arc.test.js)。
// 文件格式参考 cra(github.com/VictorKildahl/cra,MIT)的说明和 Importers.swift,取色方式参考 ChromeSideBar 的 Arc 导入(github.com/monemone-org/ChromeSideBar,Apache-2.0);
// 代码按本扩展的数据结构重写,没有照搬。
//
// Arc 的结构:sidebar.containers 里带 spaces 的那一个;spaces、items 都是 [id, 对象, id, 对象…] 交替排的。
// 每个空间有一个固定区(pinned)和一个今日区(unpinned)容器,顺序看各容器的 childrenIds;收藏是 topApps 容器,每个资料(profile)一个。
// 项的 data 是 tab(网页)、list(文件夹,带 automaticLiveFolderData 的是自动更新的「活文件夹」)、splitView / tabGroup(几个网页并排),
// 还有 easel、arcDocument 等本扩展没有的东西。

import { addressOf, isFolder } from './logic.js';

// [id, 对象, id, 对象…] → Map
function pairs(arr) {
  const m = new Map();
  for (let i = 0; i + 1 < (arr?.length ?? 0); i += 2) {
    if (typeof arr[i] === 'string' && arr[i + 1] && typeof arr[i + 1] === 'object') m.set(arr[i], arr[i + 1]);
  }
  return m;
}

const mainContainer = (json) => json?.sidebar?.containers?.find?.((c) => c && Array.isArray(c.spaces));
export const isArcSidebar = (json) => !!mainContainer(json);

// 颜色 { red, green, blue }(0–1)→ #rrggbb;不像颜色返回 null
function hex(c) {
  if (!c || typeof c !== 'object' || ![c.red, c.green, c.blue].some((v) => typeof v === 'number')) return null;
  const ch = (v) => Math.round(Math.max(0, Math.min(1, v ?? 0)) * 255).toString(16).padStart(2, '0');
  return '#' + ch(c.red) + ch(c.green) + ch(c.blue);
}

// 空间的颜色:先看 primaryColorPalette.midTone(Arc 算好的中间色),再看背景渐变的第一个基础色(浅色、深色、单一主题依次找)。
// 都没有返回 null
export function spaceColor(space) {
  const wt = space?.customInfo?.windowTheme;
  const mid = hex(wt?.primaryColorPalette?.midTone);
  if (mid) return mid;
  const bg = wt?.background;
  for (const v of [bg?.appearanceBased?.light, bg?.appearanceBased?.dark, bg?.single?._0]) {
    const base = v?.style?.color?._0?.blendedGradient?._0?.baseColors?.[0];
    if (hex(base)) return hex(base);
  }
  return null;
}

export function spaceEmoji(space) {
  const icon = space?.customInfo?.iconType;
  if (typeof icon?.emoji_v2 === 'string') return icon.emoji_v2;
  if (typeof icon?.emoji === 'number') return String.fromCodePoint(icon.emoji);
  return null;
}

// 空间的固定区、今日区容器 id:containerIDs 是 ["pinned", <id>, "unpinned", <id>]
function containerIds(space) {
  const ids = space?.containerIDs ?? [];
  const out = {};
  for (let i = 0; i + 1 < ids.length; i++) {
    if (ids[i] === 'pinned' && typeof ids[i + 1] === 'string') out.pinned = ids[i + 1];
    if (ids[i] === 'unpinned' && typeof ids[i + 1] === 'string') out.today = ids[i + 1];
  }
  return out;
}

const kindOf = (item) => Object.keys(item?.data ?? {})[0] ?? 'unknown';
const isLive = (item) => !!item?.data?.list && 'automaticLiveFolderData' in item.data.list;

// 把一个 Arc 项换成中间结构:网页 { title, named?, url };文件夹 { folder, name, children };并排的网页摊平成几个网页。
// 本扩展没有的东西(画板、笔记、活文件夹)不要,记在 skipped 里
function convert(items, id, skipped, seen = new Set()) {
  const item = items.get(id);
  if (!item || seen.has(id)) return [];
  seen.add(id);
  const data = item.data ?? {};
  const kids = () => (item.childrenIds ?? []).flatMap((c) => convert(items, c, skipped, seen));
  if (data.tab) {
    const url = data.tab.savedURL;
    if (!url) return [];
    // Arc 里 title 不是空的 = 用户改过名字:用它当名称,并且不再跟着网页标题变(本扩展的 named)
    // arcId:Arc 里这一项的 id,只在搬家时用来找它的图标(见 arcicons.js),不进状态
    if (item.title) return [{ title: item.title, named: true, url, arcId: id }];
    return [{ title: data.tab.savedTitle || url, url, arcId: id }];
  }
  if (data.list) {
    if (isLive(item)) return (skipped.liveFolder = (skipped.liveFolder ?? 0) + 1), [];
    return [{ folder: true, name: item.title || 'Folder', children: kids() }];
  }
  if (data.splitView || data.tabGroup) return kids();
  const k = kindOf(item);
  skipped[k] = (skipped[k] ?? 0) + 1;
  return [];
}

// 中间结构 → 本扩展的固定区。本扩展的文件夹只有一层:嵌套的子文件夹展开成顶层文件夹,名字是「父 › 子」,紧跟在父文件夹后面
// stat.nested 记展开了几个子文件夹(对照表下面的说明里用)
function toPinned(nodes, uid, stat) {
  const out = [];
  const addFolder = (node, name) => {
    const folder = { id: uid(), folder: true, name, open: false, items: [] };
    out.push(folder);
    for (const c of node.children) {
      if (c.folder) (stat.nested++, addFolder(c, `${name} › ${c.name}`));
      else folder.items.push(toItem(c, uid));
    }
  };
  for (const n of nodes) {
    if (n.folder) addFolder(n, n.name);
    else out.push(toItem(n, uid));
  }
  return out;
}
const toItem = (n, uid) => ({ id: uid(), title: n.title, url: n.url, ...(n.named ? { named: true } : {}) });

// 解析整个文件。返回 { favorites, spaces, skipped, favContainers, today, todayDup, nested, arcIds },
// spaces:[{ name, emoji, color(找不到为 null), pinned }];
// today:每个空间今日区的网页 [{ title, url }](按 Arc 里的顺序,文件夹、并排里的摊平)。打开以后地址重复的会被合并掉,
// 所以同一个空间里重复的、和这个空间的固定项或收藏地址相同的只算一次,不要的个数记在 todayDup;
// arcIds:{ 网址(icons.js 的 iconKey): [Arc 里的项 id…] },收藏和固定项的,找图标用。同一网址的都留着(收藏按网址合并掉的那几个也在),
// 留下来的那一项在 Arc 里可能恰好没存图标,别的有
export function parseArc(json, uid = () => crypto.randomUUID().slice(0, 8)) {
  const main = mainContainer(json);
  if (!main) throw new Error('not an Arc sidebar file');
  const items = pairs(main.items);
  const skipped = {};
  // 收藏:每个 topApps 容器(每个资料一个)按顺序合并,同一网址只留一个
  const favContainers = [...items.values()].filter((it) => it.data?.itemContainer?.containerType?.topApps);
  const favorites = [];
  const favSeen = new Set();
  const arcIds = {};
  const note = (tab) => (arcIds[addressOf(tab.url) ?? tab.url] ??= []).push(tab.arcId);
  for (const c of favContainers) {
    for (const n of (c.childrenIds ?? []).flatMap((id) => convert(items, id, skipped))) {
      // 收藏格里没有文件夹:文件夹里的网页摊平放进来
      for (const tab of n.folder ? flatTabs(n) : [n]) {
        note(tab);
        const key = addressOf(tab.url) ?? tab.url;
        if (favSeen.has(key)) continue;
        favSeen.add(key);
        favorites.push(toItem(tab, uid));
      }
    }
  }
  const spaces = [];
  const today = [];
  const stat = { nested: 0 };
  let todayDup = 0;
  const key = (url) => addressOf(url) ?? url;
  for (const space of pairs(main.spaces).values()) {
    const ids = containerIds(space);
    const pinnedNodes = (items.get(ids.pinned)?.childrenIds ?? []).flatMap((id) => convert(items, id, skipped));
    const pinned = toPinned(pinnedNodes, uid, stat);
    pinnedNodes.flatMap(flatTabs).forEach(note);
    // 没起名字的空间:Arc 里显示成「Space 1」「Space 2」(按排在第几个),搬过来也这么叫
    spaces.push({ name: space.title || `Space ${spaces.length + 1}`, emoji: spaceEmoji(space), color: spaceColor(space), pinned });
    const taken = new Set([...favSeen, ...pinned.flatMap((x) => (x.folder ? x.items : [x])).map((x) => key(x.url))]);
    const list = [];
    for (const tab of (items.get(ids.today)?.childrenIds ?? []).flatMap((id) => convert(items, id, {})).flatMap(flatTabs)) {
      if (taken.has(key(tab.url))) {
        todayDup++;
        continue;
      }
      taken.add(key(tab.url));
      list.push({ title: tab.title, url: tab.url });
    }
    today.push(list);
  }
  return { favorites, spaces, skipped, favContainers: favContainers.length, today, todayDup, nested: stat.nested, arcIds };
}

// 即使没有固定项和收藏，也不能替换已设为“不记录历史”的空间。
export const isPristine = (state) => !state?.spaces?.length ||
  (state.spaces.length === 1 && !state.spaces[0].noHistory && !state.spaces[0].pinned.length && !state.favorites?.length);

// 空的默认空间会被替换；已有固定项或收藏时，哪怕只导入一个空间也会开始分组。
export function startsGrouping(state, parsed) {
  const count = state?.spaces?.length ?? 0;
  return count < 2 && (isPristine(state) ? 0 : count) + parsed.spaces.length > 1;
}

// 把解析结果合进现有状态,返回新状态(不改传进来的)。原来什么都没有:第一个 Arc 空间直接用那个默认空间的 id,
// 这样已经开着的标签页和它们所在的标签页分组还归它管;否则 Arc 的空间加在后面,重名的加后缀。
// 收藏:已经有的网址不重复加。返回 { state, spaceIds(导入出来的空间,按 Arc 里的顺序), pristine, dupFavs }
export function mergeArc(state, parsed, { uid, colors }) {
  const next = structuredClone(state);
  next.favorites ??= [];
  const pristine = isPristine(next);
  const names = new Set(next.spaces.map((s) => s.name));
  const made = parsed.spaces.map((s, i) => {
    let name = s.name;
    if (!pristine) for (let k = 2; names.has(name); k++) name = `${s.name} (${k})`;
    names.add(name);
    // 在 Arc 里没设颜色的空间都是 Arc 的默认样子(靛蓝的主题色):一律用默认色 colors[0],不轮着换(以前会轮到粉红、橙色)
    const space = { id: pristine && i === 0 ? next.spaces[0].id : uid(), name, color: s.color ?? colors[0], pinned: s.pinned };
    if (s.emoji) space.emoji = s.emoji;
    return space;
  });
  if (pristine) next.spaces.splice(0, 1, ...made);
  else next.spaces.push(...made);
  if (!next.spaces.some((s) => s.id === next.activeSpaceId)) next.activeSpaceId = next.spaces[0].id;
  const have = new Set(next.favorites.map((f) => addressOf(f.url) ?? f.url));
  const favs = parsed.favorites.filter((f) => !have.has(addressOf(f.url) ?? f.url));
  next.favorites.push(...favs);
  return { state: next, spaceIds: made.map((s) => s.id), pristine, dupFavs: parsed.favorites.length - favs.length };
}
const flatTabs = (n) => (n.folder ? n.children.flatMap(flatTabs) : [n]);

// ---------- 对照表:两边各数各的 ----------

// Arc 文件这边,直接从原始数据数,不经过上面的转换:
// 每个空间的固定项 = 固定区里所有网页(包括文件夹、子文件夹、并排里的,不算活文件夹),文件夹 = 固定区里的文件夹(包括嵌套的,不算活文件夹),
// 今日 = 今日区里的网页;收藏 = 所有 topApps 容器里不同网址的个数
export function arcCounts(json) {
  const main = mainContainer(json);
  const items = pairs(main.items);
  // 文件里万一有循环引用(文件夹包含自己),每一项只数一次
  const walk = (id, acc, seen = new Set()) => {
    const it = items.get(id);
    if (!it || seen.has(id)) return acc;
    seen.add(id);
    if (it.data?.tab?.savedURL) acc.tabs++;
    if (it.data?.list && isLive(it)) return acc;
    if (it.data?.list) acc.folders++;
    if (it.data?.list || it.data?.splitView || it.data?.tabGroup || it.data?.itemContainer) for (const c of it.childrenIds ?? []) walk(c, acc, seen);
    return acc;
  };
  const favUrls = new Set();
  for (const it of items.values()) {
    if (!it.data?.itemContainer?.containerType?.topApps) continue;
    const seen = new Set();
    const collect = (id) => {
      if (seen.has(id)) return;
      seen.add(id);
      const x = items.get(id);
      if (x?.data?.tab?.savedURL) favUrls.add(addressOf(x.data.tab.savedURL) ?? x.data.tab.savedURL);
      for (const c of x && !isLive(x) ? x.childrenIds ?? [] : []) collect(c);
    };
    for (const c of it.childrenIds ?? []) collect(c);
  }
  const spaces = [...pairs(main.spaces).values()].map((s, i) => {
    const ids = containerIds(s);
    const p = walk(ids.pinned, { tabs: 0, folders: 0 });
    const t = walk(ids.today, { tabs: 0, folders: 0 });
    return { name: s.title || `Space ${i + 1}`, pinned: p.tabs, folders: p.folders, today: t.tabs, color: !!spaceColor(s) };
  });
  return { favorites: favUrls.size, spaces };
}

// 本扩展这边,从导入后的状态数:spaceIds 是导入出来的那几个空间(按 Arc 里的顺序);
// 收藏 = 本扩展收藏里网址在 Arc 收藏中的个数(导入前就有的同一网址不会重复加,也算对上)
export function perchCounts(state, spaceIds, arcFavUrls) {
  const want = new Set(arcFavUrls.map((u) => addressOf(u) ?? u));
  const got = new Set(state.favorites.map((f) => addressOf(f.url) ?? f.url).filter((u) => want.has(u)));
  return {
    favorites: got.size,
    spaces: spaceIds.map((id) => {
      const s = state.spaces.find((x) => x.id === id);
      if (!s) return { name: '(missing)', pinned: 0, folders: 0 };
      return { name: s.name, pinned: s.pinned.flatMap((x) => (isFolder(x) ? x.items : [x])).length, folders: s.pinned.filter(isFolder).length };
    }),
  };
}

// 对照:[{ label, arc, perch, ok }]
export function compareCounts(a, k) {
  const rows = [{ label: 'favorites', arc: a.favorites, perch: k.favorites }];
  a.spaces.forEach((s, i) => {
    const m = k.spaces[i] ?? { pinned: 0, folders: 0 };
    rows.push({ label: 'pinned', space: s.name, arc: s.pinned, perch: m.pinned });
    rows.push({ label: 'folders', space: s.name, arc: s.folders, perch: m.folders });
  });
  return rows.map((r) => ({ ...r, ok: r.arc === r.perch }));
}
