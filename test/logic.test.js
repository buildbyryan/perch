import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressOf, ANY_SPACE, isAway, isFolder, pinnedItems, pinnedLists, privateItemIds, buildLayout, buildTree, dropBefore, dropInto, canDiscard, favColumns, groupColor, isUnloaded, itemsAt, matchesQuery, tabSpaces, toUrl, sleptFor, nextTrail, trailLeft, TRAIL_TTL, leafCount, LEAF_MAX, snapshotTabs, groupOwner } from '../src/logic.js';
import { KEY } from '../src/protocol.js';

test('isAway:固定地址和当前地址不同才算离开,锚点不算', () => {
  assert.equal(isAway('https://a.com/x', 'https://a.com/x'), false);
  assert.equal(isAway('https://a.com/x', 'https://a.com/x#part'), false);
  assert.equal(isAway('https://a.com/x', 'https://a.com/y'), true);
  assert.equal(isAway('https://a.com/#/home', 'https://a.com/#/settings'), true);
  assert.equal(isAway('https://a.com/x', ''), false);
  assert.equal(isAway('chrome://settings', 'chrome://history'), true);
});

test('toUrl:网址补全,其余当作搜索词', () => {
  assert.equal(toUrl('https://a.com/x'), 'https://a.com/x');
  assert.equal(toUrl('chrome://extensions'), 'chrome://extensions');
  assert.equal(toUrl('about:blank'), 'about:blank');
  assert.equal(toUrl('github.com'), 'https://github.com');
  assert.equal(toUrl('localhost:3000/a?b=1'), 'https://localhost:3000/a?b=1');
  assert.equal(toUrl('hello'), null);
  assert.equal(toUrl('hello world.com'), null);
});

test('addressOf:忽略锚点,保留单页应用的路由,非网页返回 null', () => {
  assert.equal(addressOf('https://a.com/x#top'), 'https://a.com/x');
  assert.equal(addressOf('https://a.com/x?q=1'), 'https://a.com/x?q=1');
  assert.equal(addressOf('https://a.com/#/inbox'), 'https://a.com/#/inbox');
  assert.equal(addressOf('https://a.com/#!/inbox'), 'https://a.com/#!/inbox');
  assert.equal(addressOf('chrome://newtab/'), null);
  assert.equal(addressOf(''), null);
});

test('matchesQuery:不分大小写,空搜索词全部匹配', () => {
  assert.equal(matchesQuery('', ['x']), true);
  assert.equal(matchesQuery('  ', []), true);
  assert.equal(matchesQuery('Git', [undefined, 'my github']), true);
  assert.equal(matchesQuery('git', ['docs', null]), false);
});

test('favColumns:按数量均分每一行', () => {
  // 宽 312 时一行最多放 4 个
  assert.equal(favColumns(0, 312), 1);
  assert.equal(favColumns(1, 312), 1);
  assert.equal(favColumns(4, 312), 4);
  assert.equal(favColumns(5, 312), 3); // 3 + 2
  assert.equal(favColumns(8, 312), 4);
  assert.equal(favColumns(9, 312), 3); // 3 + 3 + 3
  assert.equal(favColumns(3, 10), 1); // 窄到放不下一个时也至少一列
});

test('favColumns:照 Arc 的实际表现(侧边栏 360 宽,收藏区 344)', () => {
  // 照 Arc 的实际表现:1 到 12 个收藏各排几列
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => favColumns(n, 344)), [1, 2, 3, 4, 3, 3, 4, 4, 3, 4, 4, 4]);
});

test('favColumns:窄侧边栏(悬浮条 165 宽,收藏区 149)一行固定 2 个,1 个、奇数个也是 2 列', () => {
  // 一排两个,单数时最后一个半宽靠左
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => favColumns(n, 149)), [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
  // 宽度读得少一两点(网页缩放取整)也不掉成 1 列
  for (const w of [145, 147, 148, 150]) assert.equal(favColumns(1, w), 2, `宽 ${w}`);
  assert.equal(favColumns(3, 140), 2); // 更窄一点也还是 2 列
  assert.equal(favColumns(3, 120), 1); // 只放得下 1 个时才是 1 列
});

test('buildTree:子标签跟在父标签后面,最多两级', () => {
  const tabs = [1, 2, 3, 4].map((id) => ({ id }));
  const tree = buildTree(tabs, new Map([[3, 1], [4, 1]]));
  assert.deepEqual(tree.map((x) => [x.tab.id, x.depth]), [[1, 0], [3, 1], [4, 1], [2, 0]]);
});

test('buildTree:父标签不在列表里、指向自己、成环时按顶级显示', () => {
  const ids = (tree) => tree.map((x) => [x.tab.id, x.depth]);
  assert.deepEqual(ids(buildTree([{ id: 1 }], new Map([[1, 99]]))), [[1, 0]]);
  assert.deepEqual(ids(buildTree([{ id: 1 }], new Map([[1, 1]]))), [[1, 0]]);
  // 1 和 2 互为父子:都不是根,靠兜底显示出来,一个也不丢
  const loop = buildTree([{ id: 1 }, { id: 2 }], new Map([[1, 2], [2, 1]]));
  assert.deepEqual(loop.map((x) => x.tab.id).sort(), [1, 2]);
});

const rect = (left, top, width, height) => ({ left, top, width, height, bottom: top + height });

test('dropBefore:收藏格最后一行右半边空着,拖到那块空白上是放到最后', () => {
  // 149 宽两列:格子 70.4 宽、47 高、间隔 8;3 个收藏,第三个在第二行左边
  const tiles = [rect(0, 0, 70, 47), rect(78, 0, 70, 47), rect(0, 55, 70, 47)];
  assert.equal(dropBefore(tiles, 110, 75, true), -1);
  assert.equal(dropBefore(tiles, 20, 75, true), 2);
});

test('dropBefore:列表按上下半区', () => {
  const rows = [rect(0, 0, 100, 30), rect(0, 30, 100, 30)];
  assert.equal(dropBefore(rows, 50, 10, false), 0);
  assert.equal(dropBefore(rows, 50, 20, false), 1);
  assert.equal(dropBefore(rows, 50, 50, false), -1);
});

test('dropBefore:网格按行和左右半区', () => {
  const tiles = [rect(0, 0, 50, 40), rect(60, 0, 50, 40), rect(0, 50, 50, 40)];
  assert.equal(dropBefore(tiles, 10, 20, true), 0);
  assert.equal(dropBefore(tiles, 40, 20, true), 1);
  assert.equal(dropBefore(tiles, 100, 20, true), 2); // 第一行末尾 = 第二行第一个之前
  assert.equal(dropBefore(tiles, 40, 70, true), -1);
});

test('dropInto:只有落在行的中间部分才算嵌套', () => {
  const rows = [rect(0, 0, 100, 100), rect(0, 100, 100, 100)];
  assert.equal(dropInto(rows, 10), -1);
  assert.equal(dropInto(rows, 50), 0);
  assert.equal(dropInto(rows, 95), -1);
  assert.equal(dropInto(rows, 150), 1);
});

const arcFile = (container) => ({ sidebar: { containers: [{ global: {} }, container] } });
const arcTab = (id, url, savedTitle, title) => ({ id, title, data: { tab: { savedURL: url, savedTitle } } });

test('itemsAt:收藏夹加上指定空间的固定项,不看其他空间', () => {
  const state = {
    favorites: [{ id: 'f', url: 'https://x.com/#top' }, { id: 'g', url: 'https://y.com/' }],
    spaces: [
      { id: 'a', pinned: [{ id: 'pa', url: 'https://x.com/' }] },
      { id: 'b', pinned: [{ id: 'pb', url: 'https://x.com/' }] },
    ],
  };
  assert.deepEqual(itemsAt(state, 'https://x.com/', 'b').map((x) => [x.item.id, x.spaceId]), [['f', undefined], ['pb', 'b']]);
  assert.deepEqual(itemsAt(state, 'https://x.com/', 'zz').map((x) => x.item.id), ['f']);
  assert.deepEqual(itemsAt(state, 'https://z.com/', 'a'), []);
  assert.deepEqual(itemsAt(undefined, 'https://x.com/', 'a'), []);
});

test('tabSpaces:绑定到收藏的属于所有空间,绑定到固定项的跟着固定项', () => {
  const state = { favorites: [{ id: 'f' }], spaces: [{ id: 'a', pinned: [{ id: 'p' }] }] };
  const session = { 't:1': 'b', 't:2': 'b', 'b:f': 2, 'b:p': 3, 'b:gone': 4, 'c:1': 9 };
  assert.deepEqual([...tabSpaces(state, session)].sort(), [[1, 'b'], [2, ANY_SPACE], [3, 'a']]);
});

test('groupColor:现有的空间颜色各自对应不同的分组颜色', () => {
  const colors = ['#6b7cff', '#e5687a', '#f0913f', '#d9a927', '#4fae6e', '#3aa7b8', '#a06be0', '#8a8f98'].map(groupColor);
  assert.deepEqual(colors, ['blue', 'red', 'orange', 'yellow', 'green', 'cyan', 'purple', 'grey']);
  assert.equal(groupColor('#f080c0'), 'pink');
  assert.equal(groupColor(undefined), 'grey');
  assert.equal(groupColor('red'), 'grey');
});

test('buildLayout:收藏在最左,然后每个空间先固定标签、再按树形排列', () => {
  const state = {
    activeSpaceId: 'a',
    favorites: [{ id: 'f' }, { id: 'fClosed' }],
    spaces: [
      { id: 'a', pinned: [{ id: 'pa' }] },
      { id: 'b', pinned: [] },
    ],
  };
  // 1 是收藏,2 是 a 的固定标签,3/4/5 在 a(5 是 3 的子标签),6 在 b,7 没有空间,8 的空间已删除
  const session = { 'b:f': 1, 'b:pa': 2, 't:3': 'a', 't:4': 'a', 't:5': 'a', 'c:5': 3, 't:6': 'b', 't:8': 'gone' };
  const tabs = [6, 5, 4, 3, 2, 1, 7, 8].map((id) => ({ id }));
  assert.deepEqual(buildLayout(state, session, tabs), [
    { spaceId: null, ids: [1] },
    { spaceId: 'a', ids: [2, 4, 3, 5, 7, 8] },
    { spaceId: 'b', ids: [6] },
  ]);
});

test('buildLayout:用户从分组里拿出来的(l:)排在空间的分组左边或右边;排好再算一遍不变', () => {
  const state = { favorites: [], spaces: [{ id: 'a', pinned: [] }, { id: 'b', pinned: [] }], activeSpaceId: 'a' };
  const session = { 't:1': 'a', 't:2': 'a', 't:3': 'a', 't:4': 'a', 't:5': 'b', 't:6': 'b', 'l:1': 1, 'l:4': 1, 'l:5': 1, 'l:6': 1 };
  const tabs = [1, 2, 4, 3, 5, 6].map((id) => ({ id, groupId: [2, 3].includes(id) ? 7 : -1 }));
  const groupOf = new Map([['a', 7]]);
  const want = [
    { spaceId: 'a', out: true, ids: [1] },
    { spaceId: 'a', ids: [2, 3] },
    { spaceId: 'a', out: true, ids: [4] },
    { spaceId: 'b', out: true, ids: [5, 6] },
  ];
  assert.deepEqual(buildLayout(state, session, tabs, groupOf), want);
  const sorted = want.flatMap((c) => c.ids).map((id) => tabs.find((t) => t.id === id));
  assert.deepEqual(buildLayout(state, session, sorted, groupOf), want);
  // 还没有分组:以要进分组的里最靠左的那个为界
  assert.deepEqual(buildLayout(state, session, sorted).slice(0, 3), want.slice(0, 3));
});

test('buildLayout:空的空间不出现;没有状态时什么都不排', () => {
  const state = { activeSpaceId: 'a', favorites: [], spaces: [{ id: 'a', pinned: [] }, { id: 'b', pinned: [] }] };
  assert.deepEqual(buildLayout(state, { 't:1': 'a' }, [{ id: 1 }]), [{ spaceId: 'a', ids: [1] }]);
  assert.deepEqual(buildLayout(undefined, {}, [{ id: 1 }]), []);
});

test('文件夹:展开后的固定项、放项的数组、不记录历史的项', () => {
  const f1 = { id: 'f1', folder: true, name: 'A', open: true, items: [{ id: 'b', url: 'https://b.com/' }, { id: 'c', url: 'https://c.com/' }] };
  const f2 = { id: 'f2', folder: true, name: 'B', open: false, noHistory: true, items: [{ id: 'd', url: 'https://d.com/' }] };
  const space = { id: 's', pinned: [{ id: 'a', url: 'https://a.com/' }, f1, { id: 'e', url: 'https://e.com/' }, f2] };
  assert.equal(isFolder(f1), true);
  assert.equal(isFolder(space.pinned[0]), false);
  assert.deepEqual(pinnedItems(space).map((i) => i.id), ['a', 'b', 'c', 'e', 'd']);
  assert.deepEqual(pinnedLists(space), [space.pinned, f1.items, f2.items]);
  assert.deepEqual([...privateItemIds({ spaces: [space] })], ['d']);
  assert.deepEqual(pinnedItems(undefined), []);
});

test('文件夹里的固定项照样参与查重和空间归属', () => {
  const space = { id: 's', pinned: [{ id: 'f', folder: true, name: 'A', items: [{ id: 'x', url: 'https://x.com/' }] }] };
  const state = { favorites: [], spaces: [space] };
  assert.deepEqual(itemsAt(state, 'https://x.com/', 's').map(({ item }) => item.id), ['x']);
  assert.equal(tabSpaces(state, { 'b:x': 7 }).get(7), 's');
});

test('isUnloaded:被回收的,和重启后还没加载的,都算不在内存里', () => {
  assert.equal(isUnloaded({ discarded: true, status: 'unloaded' }), true);
  assert.equal(isUnloaded({ discarded: false, status: 'unloaded' }), true);
  assert.equal(isUnloaded({ discarded: false, status: 'complete' }), false);
  assert.equal(isUnloaded(undefined), false);
});

test('canDiscard:当前标签页和已经不在内存里的不能休眠', () => {
  assert.equal(canDiscard({ active: false, status: 'complete' }), true);
  assert.equal(canDiscard({ active: true, status: 'complete' }), false);
  assert.equal(canDiscard({ active: false, discarded: true }), false);
  assert.equal(canDiscard({ active: false, status: 'unloaded' }), false);
  assert.equal(canDiscard(null), false);
});

test('sleptFor:休眠了多久,取最大的单位', () => {
  const now = 1_000_000_000_000;
  assert.deepEqual(sleptFor(now - 20_000, now), { unit: 'now', n: 0 });
  assert.deepEqual(sleptFor(now - 60_000, now), { unit: 'minutes', n: 1 });
  assert.deepEqual(sleptFor(now - 59 * 60_000, now), { unit: 'minutes', n: 59 });
  assert.deepEqual(sleptFor(now - 60 * 60_000, now), { unit: 'hours', n: 1 });
  assert.deepEqual(sleptFor(now - 23 * 3600_000 - 59 * 60_000, now), { unit: 'hours', n: 23 });
  assert.deepEqual(sleptFor(now - 24 * 3600_000, now), { unit: 'days', n: 1 });
  assert.deepEqual(sleptFor(now - 10 * 86400_000, now), { unit: 'days', n: 10 });
});

test('nextTrail:离开的标签页记在最前,最多 10 个,回到的标签页不再算足迹', () => {
  let rec = nextTrail(undefined, 1, 0);
  assert.deepEqual(rec, { active: 1, trail: [] });
  rec = nextTrail(rec, 2, 1000);
  assert.deepEqual(rec.trail, [{ id: 1, at: 1000 }]);
  for (let id = 3; id <= 13; id++) rec = nextTrail(rec, id, id * 1000);
  assert.deepEqual(rec.trail.map((x) => x.id), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  rec = nextTrail(rec, 5, 20000);
  assert.deepEqual(rec.trail.map((x) => x.id), [13, 12, 11, 10, 9, 8, 7, 6, 4, 3]);
  // 原来的当前标签页已经关掉:不留足迹
  assert.deepEqual(nextTrail({ active: 9, trail: [] }, 1, 0, false).trail, []);
  // 切回同一个标签页(比如重复的 onActivated):不变
  assert.deepEqual(nextTrail({ active: 1, trail: [{ id: 2, at: 0 }] }, 1, 10).trail, [{ id: 2, at: 0 }]);
});

test('nextTrail:超过 10 分钟的也照样记着(只是不再显示),关掉当前标签页时还能往回走', () => {
  const rec = nextTrail({ active: 2, trail: [{ id: 1, at: 0 }] }, 3, TRAIL_TTL + 1);
  assert.deepEqual(rec.trail, [{ id: 2, at: TRAIL_TTL + 1 }, { id: 1, at: 0 }]);
});

test('trailLeft:随离开的时间从 1 线性降到 0,10 分钟后为 0', () => {
  assert.equal(trailLeft(0, 0), 1);
  assert.equal(trailLeft(0, TRAIL_TTL / 2), 0.5);
  assert.equal(trailLeft(0, TRAIL_TTL), 0);
  assert.equal(trailLeft(0, TRAIL_TTL * 2), 0);
  assert.equal(TRAIL_TTL, 10 * 60000);
});

test('leafCount:离开后先空 24 小时,之后每满 N 小时一片,最多 LEAF_MAX 片;不落或没有时间就没有', () => {
  const H = 3600000;
  assert.equal(leafCount(0, 100 * H, 12), 0);
  assert.equal(leafCount(1000, 1000 + 35.9 * H, 12), 0);
  assert.equal(leafCount(1000, 1000 + 36 * H, 12), 1);
  assert.equal(leafCount(1000, 1000 + 61 * H, 12), 3);
  assert.equal(leafCount(1000, 1000 + 61 * H, 6), 6);
  assert.equal(leafCount(1000, 1000 + 32 * H, 8), 1);
  assert.equal(leafCount(1000, 1000 + 1000 * H, 12), LEAF_MAX);
  assert.equal(leafCount(1000, 1000 + 1000 * H, 0), 0);
  assert.equal(leafCount(5000, 1000, 12), 0);
});

test('matchScore:完全相同 > 开头 > 词的开头 > 包含 > 不匹配', async () => {
  const { matchScore } = await import('../src/logic.js');
  assert.equal(matchScore('github', 'GitHub'), 100);
  assert.equal(matchScore('git', 'GitHub'), 80);
  assert.equal(matchScore('git', 'https://www.github.com/trending'), 80);
  assert.equal(matchScore('hub', 'Git Hub'), 60);
  assert.equal(matchScore('hub', 'GitHub'), 40);
  assert.equal(matchScore('hub', 'gitlab'), 0);
  assert.equal(matchScore('', 'x'), 0);
  assert.equal(matchScore('文档', '在线文档'), 60, '中文两个字以上在中间对上也算一个词');
  assert.equal(matchScore('档', '在线文档'), 40, '只打一个字还算包含');
});

test('rankCommand:分组、组内按分数和最近使用排、最佳匹配提到最前', async () => {
  const { rankCommand } = await import('../src/logic.js');
  const c = [
    { group: 'tab', id: 't1', texts: ['Hacker News', 'https://news.ycombinator.com/'], recency: 1 },
    { group: 'tab', id: 't2', texts: ['Hack the planet'], recency: 5 },
    { group: 'item', id: 'i1', texts: ['GitHub', 'https://github.com/'] },
    { group: 'history', id: 'h1', texts: ['How to hack', 'https://example.com/hack'], recency: 9 },
    { group: 'action', id: 'a1', texts: ['New space'] },
  ];
  const r = rankCommand('hack', c);
  // 两个标签页都是开头匹配(80),t2 更近,当最佳匹配;t1 留在标签页组
  assert.equal(r.top.id, 't2');
  assert.deepEqual(r.groups.map((g) => [g.group, g.list.map((x) => x.id)]), [['tab', ['t1']], ['item', []], ['history', ['h1']], ['archive', []], ['action', []]]);
  const empty = rankCommand('', c);
  assert.equal(empty.top, null);
  assert.deepEqual(empty.groups[0].list.map((x) => x.id), ['t2', 't1']);
  // 只有「包含」的匹配:不提最佳匹配
  assert.equal(rankCommand('ews', c).top, null);
});

test('archiveDue:超过时间才归档,功能打开之前的不算,几种标签页永远不归档', async () => {
  const { archiveDue } = await import('../src/logic.js');
  const H = 3600000;
  const now = 100 * H;
  const old = { lastAccessed: now - 50 * H };
  assert.equal(archiveDue(old, { hours: 12, now, since: 0 }), true);
  assert.equal(archiveDue(old, { hours: 12, now, since: now - 2 * H }), false);
  assert.equal(archiveDue(old, { hours: 12, now, since: 0, seen: now - 1 * H }), false);
  // 重启后我们记的离开时间是旧的,但 Chrome 记得刚看过:不归档
  assert.equal(archiveDue({ lastAccessed: now - 60000 }, { hours: 12, now, since: 0, seen: now - 50 * H }), false);
  assert.equal(archiveDue(old, { hours: 0, now }), false);
  for (const extra of [{ active: true }, { audible: true }, { pinned: true }, { autoDiscardable: false }]) assert.equal(archiveDue({ ...old, ...extra }, { hours: 12, now }), false);
  assert.equal(archiveDue(old, { hours: 12, now, bound: true }), false);
  assert.equal(archiveDue({}, { hours: 12, now }), false);
});

test('splitMatch:标出标题里和搜索词一样的那一段,不分大小写,没有就 null', async () => {
  const { splitMatch } = await import('../src/logic.js');
  assert.deepEqual(splitMatch('Notion — Q4 roadmap', 'no'), ['', 'No', 'tion — Q4 roadmap']);
  assert.deepEqual(splitMatch('GitHub · Pull requests', ' pull '), ['GitHub · ', 'Pull', ' requests']);
  assert.equal(splitMatch('Linear', 'xyz'), null);
  assert.equal(splitMatch('Linear', '  '), null);
  assert.equal(splitMatch(undefined, 'a'), null);
});

test('matchScore:粘贴带 https:// 的完整网址也能对上', async () => {
  const { matchScore } = await import('../src/logic.js');
  assert.equal(matchScore('https://www.github.com/trending', 'https://github.com/trending'), 100);
  assert.equal(matchScore('http://127.0.0.1:8080/page', 'http://127.0.0.1:8080/page?x=1'), 80);
  // chrome:// 这类不去掉开头,不会对上标题里恰好有这个词的网页
  assert.equal(matchScore('chrome://extensions', 'Extensions guide'), 0);
});

test('shouldReturnHome:离开了固定网址又没在用了才载回固定网址,正在用着的只切过去', async () => {
  const { shouldReturnHome, STALE_HOURS } = await import('../src/logic.js');
  const H = 3600000;
  const now = 100 * 24 * H;
  const home = 'https://outlook.example.com/mail/';
  const expired = { url: 'https://login.example.com/expired', lastAccessed: now - 60000 };
  assert.equal(STALE_HOURS, 12);
  // 刚用过、醒着:只切过去
  assert.equal(shouldReturnHome(home, expired, { now }), false);
  // 休眠了:Chrome 回收的、重启后还没加载的、我们记了休眠时间的
  assert.equal(shouldReturnHome(home, { ...expired, discarded: true }, { now }), true);
  assert.equal(shouldReturnHome(home, { ...expired, status: 'unloaded' }, { now }), true);
  assert.equal(shouldReturnHome(home, expired, { slept: now - H, now }), true);
  // 重启恢复出来还没点开过
  assert.equal(shouldReturnHome(home, expired, { restored: 1, now }), true);
  // 上次用它超过 12 小时:seen 和 lastAccessed 取晚的那个
  const old = { ...expired, lastAccessed: now - STALE_HOURS * H };
  assert.equal(shouldReturnHome(home, old, { now }), true);
  assert.equal(shouldReturnHome(home, { ...old, lastAccessed: now - STALE_HOURS * H + 1 }, { now }), false);
  assert.equal(shouldReturnHome(home, old, { seen: now - H, now }), false);
  assert.equal(shouldReturnHome(home, { ...expired, lastAccessed: undefined }, { seen: now - 13 * H, now }), true);
  // 两个时间都没有:不算没在用
  assert.equal(shouldReturnHome(home, { url: expired.url }, { now }), false);
  // 还在固定网址(锚点不同也算在):什么都不用做,休眠的也一样
  assert.equal(shouldReturnHome(home, { url: home + '#inbox', discarded: true }, { now }), false);
  assert.equal(shouldReturnHome(home, { url: home, lastAccessed: 1 }, { now }), false);
  // 只有 pendingUrl(还在载入)时按它比
  assert.equal(shouldReturnHome(home, { url: '', pendingUrl: expired.url, discarded: true }, { now }), true);
  assert.equal(shouldReturnHome(home, null, { now }), false);
  // 当前标签页(正看着的)一律不载回:重启后前台那个恢复出来的、一直开在前台超过 12 小时的、休眠记号还在的
  assert.equal(shouldReturnHome(home, { ...expired, active: true }, { restored: 1, now }), false);
  assert.equal(shouldReturnHome(home, { ...old, active: true }, { now }), false);
  assert.equal(shouldReturnHome(home, { ...expired, active: true }, { slept: now - H, now }), false);
});

test('stripMotionStyles:只去掉 style 里的动效样式,标题里的同样文字不动', async () => {
  const { stripMotionStyles } = await import('../src/logic.js');
  const html = '<div class="row" style="translate: 0px 4px; color: red; scale: 0.9;"><span class="title">Design scale: 1.2; notes</span></div><i style="clip-path: inset(0)"></i>';
  assert.equal(stripMotionStyles(html), '<div class="row" style=" color: red;"><span class="title">Design scale: 1.2; notes</span></div><i style=""></i>');
  // 标题属性里有 scale: 也不动
  assert.equal(stripMotionStyles('<a title="scale: big">x</a>'), '<a title="scale: big">x</a>');
});

test('snapshotTabs:所在的分组是谁的、是不是后台建的跟着存', () => {
  const tabs = [7, 8, 9, -1].map((groupId, i) => ({ id: i, index: i, url: 'https://a.com/', groupId }));
  const snap = snapshotTabs(tabs, { 'g:7': 'a', 'o:7': 1, 'g:8': '' }, [{ id: 7, title: '个人', color: 'blue' }, { id: 8, title: '', color: 'green' }]);
  assert.deepEqual(snap.map((e) => [e.n, e.c]), [['个人', 'blue'], ['', 'green'], [undefined, undefined], [undefined, undefined]]);
  assert.deepEqual(snap.map((e) => [e.g, e.o]), [['a', 1], ['', undefined], [undefined, undefined], [undefined, undefined]]);
});

test('groupOwner:按对上了的标签页原来在谁的分组里算;说法不一致取多数,不算后台建的', () => {
  const at = { old: false, strangers: 0, group: { title: 'x', color: 'red' }, spaces: [] };
  const here = { n: 'x', c: 'red' };
  const [mine, named, user, none] = [{ g: 'a', o: 1, ...here }, { g: 'a', ...here }, { g: '', ...here }, {}];
  assert.deepEqual(groupOwner([mine, mine, none], at), { space: 'a', made: true });
  assert.deepEqual(groupOwner([mine, named], at), { space: 'a', made: false });
  assert.deepEqual(groupOwner([mine, mine, user], at), { space: 'a', made: false });
  assert.deepEqual(groupOwner([mine, user], at), { space: '', made: false });
  assert.deepEqual(groupOwner([user], at), { space: '', made: false });
  assert.equal(groupOwner([none], at), null);
  assert.deepEqual(groupOwner([mine], { ...at, strangers: 1 }), { space: 'a', made: true }, '没对上的不比对上的多,还算');
  assert.deepEqual(groupOwner([mine], { ...at, strangers: 2 }), { space: 'a', made: false }, '没对上的更多,不算后台建的');
});

test('groupOwner:分组的名字、颜色和那个标签页原来所在的分组、和它说的空间都对不上时不采信', () => {
  const spaces = [{ id: 'a', name: '个人', color: '#6b7cff', pinned: [] }];
  const blue = groupColor('#6b7cff');
  const mine = { g: 'a', o: 1, n: '个人', c: blue };
  const of = (title, color, entries = [mine]) => groupOwner(entries, { old: false, strangers: 0, group: { title, color }, spaces });
  assert.deepEqual(of('个人', blue), { space: 'a', made: true });
  assert.equal(of('调研', 'green'), null);
  assert.equal(of('个人', 'green'), null);
  // 空间改过名,快照里还是旧名字
  assert.deepEqual(of('个人', blue, [{ ...mine, n: '旧名字', c: 'red' }]), { space: 'a', made: true });
  // 只有对得上的算数;有一个对不上就不算后台建的
  assert.deepEqual(of('调研', 'green', [mine, mine, { g: '', n: '调研', c: 'green' }]), { space: '', made: false });
  assert.deepEqual(of('个人', blue, [mine, { g: '', n: '调研', c: 'green' }]), { space: 'a', made: false });
});

test('groupOwner:旧版本的快照——名字、颜色都和空间一致,里面的标签页全对上而且都属于它,才算后台建的', () => {
  const spaces = [{ id: 'a', name: '个人', color: '#6b7cff', pinned: [{ id: 'p' }] }];
  const group = { title: '个人', color: groupColor('#6b7cff') };
  const at = { old: true, strangers: 0, group, spaces };
  const yes = { space: 'a', made: true };
  assert.deepEqual(groupOwner([{ s: 'a' }, { b: ['p'] }], at), yes);
  assert.equal(groupOwner([{ s: 'a' }, { s: 'b' }], at), null);
  assert.equal(groupOwner([{ s: 'a' }, {}], at), null);
  assert.equal(groupOwner([{ s: 'a' }], { ...at, strangers: 1 }), null);
  assert.equal(groupOwner([{ s: 'a' }], { ...at, group: { ...group, color: 'red' } }), null);
  assert.equal(groupOwner([{ s: 'a' }], { ...at, group: { ...group, title: '别的' } }), null);
  assert.equal(groupOwner([], at), null);
});

test('snapshotTabs:用户从分组里拿出来的标记跟着存', () => {
  const tabs = [{ id: 1, index: 0, url: 'https://a.com/' }, { id: 2, index: 1, url: 'https://b.com/' }];
  assert.deepEqual(snapshotTabs(tabs, { 'l:2': 1 }).map((e) => e.l), [undefined, 1]);
});

test('snapshotTabs:无痕窗口的标签页不存,父标签页的下标按过滤后的列表算', () => {
  const tabs = [
    { id: 1, index: 0, url: 'https://a.com/' },
    { id: 2, index: 0, url: 'https://secret.com/', incognito: true },
    { id: 3, index: 1, pendingUrl: 'https://b.com/' },
    { id: 4, index: 1, url: 'https://secret.com/child', incognito: true },
    { id: 5, index: 2, url: 'https://c.com/' },
  ];
  const session = {
    [KEY.parent(3)]: 1,
    [KEY.parent(4)]: 2,
    [KEY.parent(5)]: 2, // 父标签页是无痕的:不存 p
    [KEY.space(1)]: 'sp',
    [KEY.space(2)]: 'sp',
    [KEY.bind('item1')]: 5,
    [KEY.bind('item2')]: 2,
  };
  const snap = snapshotTabs(tabs, session);
  assert.deepEqual(snap.map((e) => e.id), [1, 3, 5]);
  assert.ok(snap.every((e) => !e.u.includes('secret')));
  assert.equal(snap[1].u, 'https://b.com/');
  assert.equal(snap[1].p, 0);
  assert.equal(snap[2].p, undefined);
  assert.equal(snap[0].s, 'sp');
  assert.deepEqual(snap[2].b, ['item1']);
  assert.ok(!JSON.stringify(snap).includes('item2'));
});
