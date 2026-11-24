import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseArc } from '../src/arc.js';
import { addWithin, iconKey, isPng, itemKeys, pickIcon, shouldForget, unreferenced } from '../src/icons.js';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const fav = (u) => `fav:${u}`;
const ARC = 'data:image/png;base64,AAAA';

test('parseArc:带出收藏和固定项在 Arc 里的 id(按网址分组,合并掉的收藏也留着),不进状态', () => {
  let n = 0;
  const r = parseArc(load('arc-complex.json'), () => `id${++n}`);
  // Gmail 两个资料里各一个(带不带 #inbox 算同一网址):两个 id 都在,按出现的顺序
  assert.deepEqual(r.arcIds['https://mail.google.com/'], ['f1', 'g1']);
  assert.deepEqual(r.arcIds['https://linear.app/'], ['g2']);
  assert.deepEqual(r.arcIds['https://github.com/'], ['w1']);
  // 文件夹、子文件夹、并排里的也有
  for (const u of ['https://vercel.com/', 'https://developer.chrome.com/docs/extensions', 'https://a.example.com/', 'https://b.example.com/']) assert.ok(r.arcIds[u]?.length, u);
  // 今日区的不要
  assert.equal(r.arcIds['https://today.example.com/1'], undefined);
  // 状态里的项没有 arcId
  const all = [...r.favorites, ...r.spaces.flatMap((s) => s.pinned.flatMap((x) => (x.folder ? x.items : [x])))];
  assert.ok(all.length > 0);
  assert.ok(all.every((x) => !('arcId' in x)));
  assert.ok(r.today.flat().every((x) => !('arcId' in x)));
  // 每个收藏、固定项的网址都能在 arcIds 里找到
  for (const x of all) assert.ok(r.arcIds[iconKey(x.url)], x.url);
});

test('pickIcon:标签页自己的 → 带过来的 → Chrome 存的', () => {
  const url = 'https://a.com/';
  // 没开着
  assert.equal(pickIcon({ url, arc: ARC }, fav), ARC);
  assert.equal(pickIcon({ url }, fav), fav(url));
  // 开着、有自己的图标
  const tab = { url, favIconUrl: 'https://a.com/i.png' };
  assert.equal(pickIcon({ url, tab, arc: ARC }, fav), 'https://a.com/i.png');
  assert.equal(pickIcon({ url, tab: { url, favIconUrl: 'data:image/png;base64,BB' }, arc: ARC }, fav), 'data:image/png;base64,BB');
  // 开着、还没有图标(刚开、休眠)或者图标不是 http/data 的:用带过来的,没有就 Chrome 存的
  assert.equal(pickIcon({ url, tab: { url }, arc: ARC }, fav), ARC);
  assert.equal(pickIcon({ url, tab: { url, favIconUrl: 'chrome://x' }, arc: ARC }, fav), ARC);
  assert.equal(pickIcon({ url, tab: { url: 'https://a.com/x' } }, fav), fav('https://a.com/x'));
  assert.equal(pickIcon({ url, tab: { pendingUrl: 'https://a.com/p' } }, fav), fav('https://a.com/p'));
  // 点进了别的页面:和原来一样显示当前页面的,不用带过来的
  assert.equal(pickIcon({ url, tab: { url: 'https://b.com/' }, away: true, arc: ARC }, fav), fav('https://b.com/'));
});

test('shouldForget:停在这一项的网址上并且拿到了自己的图标才删', () => {
  assert.equal(shouldForget(undefined, false), false);
  assert.equal(shouldForget({ url: 'https://a.com/' }, false), false);
  assert.equal(shouldForget({ favIconUrl: 'https://a.com/i.png' }, true), false);
  assert.equal(shouldForget({ favIconUrl: 'https://a.com/i.png' }, false), true);
  assert.equal(shouldForget({ favIconUrl: 'chrome://favicon' }, false), false);
});

test('addWithin:已有的不换,单张太大、不是 PNG data URL 的不要,到总量上限就停', () => {
  const png = (n) => 'data:image/png;base64,' + 'A'.repeat(n);
  const r = addWithin({ x: png(10) }, { x: png(5), a: png(10), big: png(200), svg: 'data:image/svg+xml,<svg/>', js: 'javascript:alert(1)', b: png(10), c: png(10) }, { each: 100, total: 3 * png(10).length });
  assert.deepEqual(r.added, ['a', 'b']);
  assert.deepEqual(Object.keys(r.icons), ['x', 'a', 'b']);
  assert.equal(r.icons.x, png(10));
  // 不改传进来的
  const before = { x: png(1) };
  addWithin(before, { y: png(1) });
  assert.deepEqual(Object.keys(before), ['x']);
  // 默认上限:单张 20KB、总共 2MB
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, png(15 * 1024)]));
  const d = addWithin({}, { ...many, huge: png(21 * 1024) });
  assert.ok(!d.added.includes('huge'));
  const total = Object.values(d.icons).reduce((n, v) => n + v.length, 0);
  assert.ok(total <= 2 * 1024 * 1024 && d.added.length === Math.floor((2 * 1024 * 1024) / png(15 * 1024).length), String(d.added.length));
});

test('isPng:只认 PNG 文件头', () => {
  assert.equal(isPng(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), true);
  assert.equal(isPng(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0])), false);
  assert.equal(isPng(new Uint8Array([0x89, 0x50, 0x4e])), false);
  assert.equal(isPng(null), false);
});

test('itemKeys / unreferenced:状态里没有哪一项用的网址', () => {
  const state = {
    favorites: [{ url: 'https://f.com/#x' }],
    spaces: [{ pinned: [{ url: 'https://p.com/' }, { folder: true, items: [{ url: 'https://in.com/' }] }] }],
  };
  assert.deepEqual([...itemKeys(state)].sort(), ['https://f.com/', 'https://in.com/', 'https://p.com/']);
  assert.deepEqual(unreferenced({ 'https://f.com/': ARC, 'https://in.com/': ARC, 'https://gone.com/': ARC }, state), ['https://gone.com/']);
  assert.deepEqual(unreferenced(null, state), []);
});
