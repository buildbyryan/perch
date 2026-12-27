// Chrome 存的网站图标(dom.js 的 faviconFor,_favicon/?pageUrl=…)显示成地球以后自己恢复。
// 问题:扩展页面嵌在网页里时(网页左边的悬浮条),某个网址的 _favicon 在 Chrome 还没存这个网站的图标时被请求过一次、拿到地球,
// 以后这个地址在侧边栏里一直画地球——网站打开过、Chrome 已经存了真图标也一样(新建的 img 也是),要强制重新取一次
// (fetch 带 cache: 'reload')以后,新建的 img 才对。
// 做法:侧边栏里每张 _favicon 图片画好时看一眼是不是地球(和一个肯定没存过的网址给的地球逐像素比);是地球就过一会儿强制重新取,
// 取回来不是地球了就把页面上用这个地址的图片换成新的。每个地址最多重取 DELAYS 那几次;同一网站的标签页拿到图标时再从头给几次机会。
// 只在页面看得见时重取(后台标签页里那一份不取,切过去再说)。只读本机的图标缓存,不发网络请求

const PREFIX = chrome.runtime.getURL('/_favicon/');
const GLOBE = `${PREFIX}?pageUrl=${encodeURIComponent('https://perch-no-icon.invalid/')}&size=32`;
// 第几次重取前等多久(毫秒);用完就不再取,直到同一网站的标签页拿到图标
const DELAYS = [1500, 5000, 15000, 45000];
const S = 16; // 比较用的大小:地球和图标都画成 16×16 再逐像素比

// 地址 → { ok(已经确认不是地球), tries(重取了几次), timer }
const seen = new Map();
let globe = null;
// 只跟随这一张图片,不把备用网址写进 DOM、快照或存储。
const alternatives = new WeakMap();
export function setItemIcon(img, [first, ...rest]) {
  alternatives.set(img, { rest });
  img.src = first;
}

export function nextItemIcon(img) {
  const entry = alternatives.get(img);
  const next = entry?.rest.shift();
  if (!next) return false;
  if (img.src.startsWith(PREFIX)) entry.page = img.src;
  img.src = next;
  return true;
}

const draw = (src) => {
  const c = new OffscreenCanvas(S, S);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0, S, S);
  return g.getImageData(0, 0, S, S).data;
};
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
function globePixels() {
  globe ??= new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(draw(img));
    img.onerror = () => resolve(null);
    img.src = GLOBE;
  });
  return globe;
}
const hostOf = (src) => {
  try {
    return new URL(new URL(src).searchParams.get('pageUrl')).host;
  } catch {
    return null;
  }
};

async function onLoad(e) {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  const src = img.currentSrc || img.src;
  if (!src.startsWith(PREFIX) || src === GLOBE) return;
  const s = seen.get(src) ?? { ok: false, tries: 0, timer: 0 };
  seen.set(src, s);
  if (s.ok && !alternatives.has(img)) return;
  const g = await globePixels();
  if (!g || !img.isConnected || !img.naturalWidth || img.src !== src) return;
  if (!same(draw(img), g)) {
    s.ok = true;
    s.tries = 0;
    return;
  }
  // Chrome 返回地球也是成功的 load,不会有 error。先试本机同源首页缓存,
  // 同时继续为原网址重取。曾经成功的图片也可能再次变成地球。
  s.ok = false;
  nextItemIcon(img);
  schedule(src);
}

function schedule(src, delay) {
  const s = seen.get(src);
  if (!s || s.ok || s.timer || s.tries >= DELAYS.length) return;
  s.timer = setTimeout(() => retry(src), delay ?? DELAYS[s.tries]);
}

async function retry(src) {
  const s = seen.get(src);
  s.timer = 0;
  if (s.ok) return;
  // 后台标签页里的那一份:看得见了再取
  if (document.hidden) return void document.addEventListener('visibilitychange', () => schedule(src, 0), { once: true });
  s.tries++;
  try {
    const bmp = await createImageBitmap(await (await fetch(src, { cache: 'reload' })).blob());
    const fresh = draw(bmp);
    bmp.close();
    const g = await globePixels();
    if (g && !same(fresh, g)) {
      // 页面上用这个地址的图片换成新建的(原来那个元素一直画着地球)
      for (const img of document.querySelectorAll('img')) {
        const entry = alternatives.get(img);
        if (img.src !== src && entry?.page !== src) continue;
        const freshImg = img.cloneNode();
        // 首页先恢复时仍保留原网址的关联，原网址恢复时再切回它。
        if (entry?.page === src) setItemIcon(freshImg, [src, img.src]);
        else if (entry) alternatives.set(freshImg, entry);
        img.replaceWith(freshImg);
      }
      return;
    }
  } catch {}
  schedule(src);
}

// 同一网站的标签页拿到了图标(Chrome 多半刚存下):这个网站还是地球的地址,重取的次数清零、马上再取
function onTabUpdated(_id, info, tab) {
  if (!info.favIconUrl && info.status !== 'complete') return;
  let host;
  try {
    host = new URL(tab.url || tab.pendingUrl).host;
  } catch {
    return;
  }
  for (const [src, s] of seen) {
    if (s.ok || hostOf(src) !== host) continue;
    s.tries = 0;
    clearTimeout(s.timer);
    s.timer = 0;
    schedule(src, 500);
  }
}

export function watchFavicons() {
  // img 的 load 不冒泡,在捕获阶段接
  document.addEventListener('load', onLoad, true);
  chrome.tabs.onUpdated.addListener(onTabUpdated);
}
