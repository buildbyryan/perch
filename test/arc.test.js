import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { arcCounts, compareCounts, isArcSidebar, isPristine, perchCounts, mergeArc, parseArc, spaceColor } from '../src/arc.js';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
let n = 0;
const uid = () => `id${++n}`;

test('isArcSidebar:认得 Arc 的侧边栏文件,别的 JSON 不认', () => {
  assert.equal(isArcSidebar(load('arc-sample.json')), true);
  assert.equal(isArcSidebar({ sidebar: { containers: [{ global: {} }] } }), false);
  assert.equal(isArcSidebar({ state: {} }), false);
  assert.equal(isArcSidebar(null), false);
});

test('parseArc:简单样例(收藏 1 个、空间 1 个、固定项 1 个加 1 个文件夹)', () => {
  const r = parseArc(load('arc-sample.json'), uid);
  assert.deepEqual(r.favorites.map((f) => f.url), ['https://mail.google.com/']);
  assert.equal(r.spaces.length >= 1, true);
  const work = r.spaces[0];
  assert.equal(work.name, 'Work');
  assert.equal(work.emoji, '💼');
  assert.equal(work.pinned[0].url, 'https://github.com/');
  assert.equal(work.pinned[1].folder, true);
  assert.equal(work.pinned[1].name, 'Docs');
  // Arc 里改过名的(title 不为空):用改过的名字,并且不再跟着网页标题变
  assert.deepEqual(work.pinned[1].items.map((i) => [i.title, i.named]), [['Spec', true]]);
});

test('parseArc:复杂样例的每一种情况', () => {
  const r = parseArc(load('arc-complex.json'), uid);
  // 两个资料的收藏合并,Gmail 带不带锚点都算同一个,文件夹里的摊平
  assert.deepEqual(r.favorites.map((f) => f.title), ['Gmail', 'Calendar', 'Notion', 'ChatGPT', 'Linear']);
  assert.equal(r.favContainers, 2);
  assert.equal(r.spaces.length, 9);
  const [work, personal, design] = r.spaces;
  const tops = work.pinned.map((x) => (x.folder ? `[${x.name}]` : x.title));
  // 并排的两个网页摊平;活文件夹、画板、空地址不要;非网页地址照留;子文件夹展开成「父 › 子」紧跟在父文件夹后面
  assert.deepEqual(tops, ['GitHub', 'Spec', '[Projects]', '[Projects › Glider]', '[Projects › Glider › Old]', 'Split A', 'Split B', 'Arc settings']);
  assert.deepEqual(work.pinned[2].items.map((i) => i.title), ['Vercel']);
  assert.deepEqual(work.pinned[3].items.map((i) => i.title), ['Chrome Extensions']);
  assert.deepEqual(work.pinned[4].items.map((i) => i.title), ['Old page']);
  assert.equal(work.pinned[1].named, true);
  assert.equal(work.pinned[0].named, undefined);
  assert.deepEqual(r.skipped, { liveFolder: 1, easel: 1 });
  assert.equal(r.nested, 2);
  assert.deepEqual(r.today.slice(0, 3).map((l) => l.length), [3, 1, 0]);
  assert.deepEqual(r.today[0][0], { title: 'Today 1', url: 'https://today.example.com/1' });
  assert.equal(r.todayDup, 0);
  // 颜色:midTone、浅色背景渐变、单一主题各取一次;没有颜色的是 null
  assert.equal(work.color, '#3366cc');
  assert.equal(personal.color, '#e64d66');
  assert.equal(r.spaces[3].color, '#1ab366');
  assert.equal(design.color, null);
  assert.equal(personal.emoji, '🏠');
  assert.equal(design.emoji, null);
  assert.deepEqual(design.pinned.map((x) => [x.name, x.items.length]), [['Empty', 0]]);
});

test('spaceColor:各种取不到颜色的情况都返回 null,不报错', () => {
  assert.equal(spaceColor({}), null);
  assert.equal(spaceColor({ customInfo: { windowTheme: { background: { single: { _0: {} } } } } }), null);
  assert.equal(spaceColor({ customInfo: { windowTheme: { primaryColorPalette: { midTone: 'x' } } } }), null);
});

test('对照表:Arc 文件这边直接从原始数据数', () => {
  const a = arcCounts(load('arc-complex.json'));
  assert.equal(a.favorites, 5);
  // Work:GitHub、Spec、Vercel、Chrome Extensions、Old page、Split A、Split B、Arc settings = 8;文件夹 Projects、Glider、Old = 3(活文件夹不算)
  assert.deepEqual(a.spaces[0], { name: 'Work', pinned: 8, folders: 3, today: 3, color: true });
  assert.deepEqual(a.spaces[2], { name: 'Design', pinned: 0, folders: 1, today: 0, color: false });
});

test('对照表:按转换结果拼出状态后,两边逐项对得上', () => {
  const json = load('arc-complex.json');
  const r = parseArc(json, uid);
  const spaces = r.spaces.map((s, i) => ({ id: `sp${i}`, name: s.name, color: s.color ?? '#8a8f98', pinned: s.pinned }));
  const state = { spaces, favorites: r.favorites, activeSpaceId: 'sp0' };
  const rows = compareCounts(arcCounts(json), perchCounts(state, spaces.map((s) => s.id), r.favorites.map((f) => f.url)));
  assert.equal(rows.length, 1 + 9 * 2);
  assert.deepEqual(rows.filter((x) => !x.ok), []);
});

test('对照表:少了一项能查出来', () => {
  const json = load('arc-complex.json');
  const r = parseArc(json, uid);
  const spaces = r.spaces.map((s, i) => ({ id: `sp${i}`, name: s.name, pinned: s.pinned }));
  spaces[0].pinned.pop();
  const rows = compareCounts(arcCounts(json), perchCounts({ spaces, favorites: r.favorites }, spaces.map((s) => s.id), r.favorites.map((f) => f.url)));
  assert.deepEqual(rows.filter((x) => !x.ok).map((x) => [x.label, x.space, x.arc, x.perch]), [['pinned', 'Work', 8, 7]]);
});

test('arcCounts / parseArc:文件里有循环引用也不会卡死', () => {
  const json = load('arc-sample.json');
  const items = json.sidebar.containers[1].items;
  const folder = items[items.indexOf('folder-1') + 1];
  folder.childrenIds.push('folder-1', 'c-pinned');
  const a = arcCounts(json);
  assert.equal(a.spaces[0].folders, 1);
  const r = parseArc(json, uid);
  assert.equal(r.spaces[0].pinned.length > 0, true);
});

// 在简单样例上改:今日区放几个网页,其中有和收藏、固定项、彼此地址相同的
function withToday(tabs) {
  const json = load('arc-sample.json');
  const main = json.sidebar.containers.find((c) => c.spaces);
  const i = main.items.indexOf('c-unpinned');
  const ids = tabs.map((_, k) => `today-${k}`);
  main.items[i + 1].childrenIds = ids;
  tabs.forEach(([url, title], k) => main.items.push(ids[k], { id: ids[k], parentID: 'c-unpinned', title: null, childrenIds: [], data: { tab: { savedURL: url, savedTitle: title } } }));
  return json;
}

test('parseArc:今日区和收藏、固定项、彼此地址重复的只留一个', () => {
  const r = parseArc(
    withToday([
      ['https://mail.google.com/#inbox', 'Gmail again'],
      ['https://github.com/', 'GitHub again'],
      ['https://a.example.com/x', 'A'],
      ['https://a.example.com/x#top', 'A again'],
      ['https://b.example.com/', 'B'],
    ]),
    uid
  );
  assert.deepEqual(r.today[0], [
    { title: 'A', url: 'https://a.example.com/x' },
    { title: 'B', url: 'https://b.example.com/' },
  ]);
  assert.equal(r.todayDup, 3);
});

test('mergeArc:Perch 还是空的,第一个 Arc 空间用原来那个空间的 id,其余新建', () => {
  const parsed = parseArc(load('arc-complex.json'), uid);
  const empty = { spaces: [{ id: 'keep', name: 'Space', color: '#000', pinned: [] }], favorites: [], activeSpaceId: 'keep' };
  assert.equal(isPristine(empty), true);
  assert.equal(isPristine(undefined), true);
  const m = mergeArc(empty, parsed, { uid, colors: ['#111'] });
  assert.equal(m.pristine, true);
  assert.equal(m.state.spaces.length, 9);
  assert.equal(m.state.spaces[0].id, 'keep');
  assert.equal(m.state.spaces[0].name, 'Work');
  assert.equal(m.state.activeSpaceId, 'keep');
  assert.deepEqual(m.spaceIds, m.state.spaces.map((s) => s.id));
  assert.equal(m.state.favorites.length, 5);
  // 没改传进来的状态
  assert.equal(empty.spaces[0].name, 'Space');
});

test('mergeArc:已经用过一阵的,Arc 的空间加在后面,重名加后缀,收藏不重复', () => {
  const parsed = parseArc(load('arc-complex.json'), uid);
  const used = { spaces: [{ id: 'mine', name: 'Work', color: '#000', pinned: [{ id: 'p', title: 'x', url: 'https://x.example.com/' }] }], favorites: [{ id: 'f', title: 'Gmail', url: 'https://mail.google.com/' }], activeSpaceId: 'mine' };
  assert.equal(isPristine(used), false);
  const m = mergeArc(used, parsed, { uid, colors: ['#111'] });
  assert.equal(m.pristine, false);
  assert.equal(m.state.spaces[0].id, 'mine');
  assert.equal(m.state.spaces[1].name, 'Work (2)');
  assert.equal(m.state.spaces.length, 10);
  assert.equal(m.dupFavs, 1);
  assert.equal(m.state.favorites.length, 5);
});

test('mergeArc:Arc 里没设颜色的空间都用默认色(和 Arc 的默认样子一样),不轮换', () => {
  const parsed = { spaces: [{ name: 'A', color: null, pinned: [] }, { name: 'B', color: null, pinned: [] }, { name: 'C', color: '#123456', pinned: [] }], favorites: [] };
  const empty = { spaces: [{ id: 'keep', name: 'Space', color: '#000', pinned: [] }], favorites: [], activeSpaceId: 'keep' };
  const m = mergeArc(empty, parsed, { uid: (() => { let n = 0; return () => 'id' + n++; })(), colors: ['#6b7cff', '#e5687a', '#f0913f'] });
  assert.deepEqual(m.state.spaces.map((s) => s.color), ['#6b7cff', '#6b7cff', '#123456']);
});
