import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseArc } from '../src/arc.js';
import { addWithin, iconKey, isPng, itemIconSources, itemKeys, pickIcon, shouldForget, unreferenced } from '../src/icons.js';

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

test('固定和收藏共用图标顺序：失去绑定后只查导入图标和本机缓存，偏离地址不误用原图标', () => {
  const url = 'https://site.example.invalid/home';
  const root = 'https://site.example.invalid/';
  const tab = { url, favIconUrl: 'https://cdn.example.invalid/icon.ico' };
  assert.deepEqual(itemIconSources({ url, tab, arc: ARC }, fav), [tab.favIconUrl, ARC, fav(url), fav(root)]);
  assert.deepEqual(itemIconSources({ url, arc: ARC }, fav), [ARC, fav(url), fav(root)]);
  assert.deepEqual(itemIconSources({ url }, fav), [fav(url), fav(root)]);
  assert.deepEqual(itemIconSources({ url: root }, fav), [fav(root)]);
  const other = 'https://other.invalid:444/a';
  assert.deepEqual(itemIconSources({ url, arc: ARC, tab: { pendingUrl: other }, away: true }, fav), [fav(other), fav('https://other.invalid:444/')]);
  assert.deepEqual(itemIconSources({ url: 'file:///test' }, fav), [fav('file:///test')]);
});

test('图标地址损坏或本机返回地球时只重试本机缓存；首页、原网址先后恢复，重试有上限', async (t) => {
  const handlers = {}, timers = new Map(), requests = [];
  let img, n = 0;
  class Icon {
    isConnected = true;
    naturalWidth = 32;
    pixel = 0; // 模拟 Chrome 的地球
    cloneNode() { return Object.assign(new Icon(), { src: this.src }); }
    replaceWith(other) { this.isConnected = false; img = other; }
  }
  const mock = {
    chrome: { runtime: { getURL: (s) => 'chrome-extension://test' + s }, tabs: { onUpdated: { addListener: (fn) => (handlers.tab = fn) } } },
    document: { addEventListener: (name, fn) => (handlers[name] = fn), querySelectorAll: () => [img] },
    HTMLImageElement: Icon,
    Image: class { pixel = 0; set src(v) { this.onload(); } },
    OffscreenCanvas: class {
      getContext() {
        return { drawImage: (source) => (this.pixel = source.pixel), getImageData: () => ({ data: [this.pixel] }) };
      }
    },
    setTimeout: (fn, ms) => { timers.set(++n, { fn, ms }); return n; },
    clearTimeout: (id) => timers.delete(id),
    fetch: async (src, opts) => { requests.push([src, opts.cache]); return { blob: () => src }; },
    createImageBitmap: async (src) => ({ pixel: good.has(src) ? 1 : 0, close() {} }),
  };
  const good = new Set();
  for (const [key, value] of Object.entries(mock)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key]);
    globalThis[key] = value;
  }
  const { nextItemIcon, setItemIcon, watchFavicons } = await import('../src/favretry.js');
  const { faviconFor } = await import('../src/dom.js');
  watchFavicons();
  const loadImage = async (pixel = 0) => { img.pixel = pixel; await handlers.load({ target: img }); };
  const tick = async (expected) => {
    const [key, { fn, ms }] = timers.entries().next().value;
    timers.delete(key);
    assert.equal(ms, expected);
    await fn();
  };
  const url = 'https://site.example.invalid/home', page = faviconFor(url), home = faviconFor('https://site.example.invalid/');
  const tab = { url, favIconUrl: 'https://cdn.example.invalid/icon.ico' };
  img = new Icon();
  setItemIcon(img, itemIconSources({ url, tab, arc: ARC }, faviconFor));
  assert.equal(img.src, tab.favIconUrl);
  assert.equal(nextItemIcon(img), true);
  assert.equal(img.src, ARC);
  assert.equal(nextItemIcon(img), true);
  assert.equal(img.src, page);
  await loadImage();
  assert.equal(img.src, home);
  await loadImage();
  assert.equal(nextItemIcon(img), false);
  good.add(home);
  await tick(1500); // 原网址还是地球
  await tick(1500); // 首页先恢复
  await loadImage(1);
  assert.equal(img.src, home);
  assert.deepEqual(requests, [[page, 'reload'], [home, 'reload']]);
  good.add(page);
  handlers.tab(42, { status: 'complete' }, tab);
  await tick(500);
  assert.equal(img.src, page);
  await loadImage(1);
  assert.equal(timers.size, 0);
  // 曾有真图标，同一地址又返回地球。模拟断网、重新渲染，不能无限请求。
  good.clear();
  img = new Icon();
  setItemIcon(img, [page]);
  await loadImage();
  for (const ms of [1500, 5000, 15000, 45000]) await tick(ms);
  await loadImage();
  assert.equal(timers.size, 0);
  assert.ok(requests.every(([src]) => src === page || src === home));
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
