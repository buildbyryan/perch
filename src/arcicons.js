// 从 Arc 带过来的网站图标:搬家时读 Arc 存的图标文件,存进 chrome.storage.local 的 arcIcons;侧边栏读它来显示(选哪个图标见 icons.js)。
// Arc 把侧边栏每一项的图标存在 Arc 文件夹的 SidebarItemsFaviconCache 里,一项一个 PNG 文件,文件名是这一项 id 的 md5
// (别的 Arc 版本对不上的话只是找不到文件,没有图标,搬家照常)。
// 只读本机文件,不发网络请求;读到的内容只当图片数据用(校验 PNG 文件头、要能解码),不执行、不当网页插入。
// 任何一步出错(没有这个文件夹、读不到、不是 PNG、解码不了、存不进去)都只是那一项没有图标,不报错

import { listDir, readLocal } from './arcfind.js';
import { addWithin, EACH_MAX, ICON_SIZE, ICONS_KEY, isPng, RAW_MAX, unreferenced } from './icons.js';
import { md5 } from './md5.js';

// ---------- 侧边栏这边:内存里的一份,跟着存储变 ----------
export let arcIcons = {};
const listeners = new Set();
// 图标有变化(刚读好、搬家带来了新的、删掉了)时叫一声,侧边栏重画
export const onIconsChange = (fn) => listeners.add(fn);
const changed = () => listeners.forEach((fn) => fn());
// 模块一加载就去读:侧边栏启动时这一下通常比第一次画早完成,不会先闪一下地球
chrome.storage.local.get(ICONS_KEY).then((v) => ((arcIcons = v[ICONS_KEY] ?? {}), changed()), () => {});
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !c[ICONS_KEY]) return;
  arcIcons = c[ICONS_KEY].newValue ?? {};
  changed();
});

// 改存的图标:每次重新读一遍再写(欢迎页、侧边栏都会写),同一页面里的几次按顺序来。fn 拿到一份副本,改好返回
let queue = Promise.resolve();
function edit(fn) {
  const run = async () => {
    const cur = (await chrome.storage.local.get(ICONS_KEY))[ICONS_KEY] ?? {};
    const next = fn({ ...cur });
    if (!next) return;
    await (Object.keys(next).length ? chrome.storage.local.set({ [ICONS_KEY]: next }) : chrome.storage.local.remove(ICONS_KEY));
  };
  return (queue = queue.then(run, run).catch(() => {}));
}

// 删掉这些网址的图标,返回删掉的 { 网址: 图标 }(撤销时放回去)
export async function forgetIcons(keys) {
  const gone = {};
  for (const k of keys) if (k in arcIcons) (gone[k] = arcIcons[k]), delete arcIcons[k];
  await edit((icons) => {
    const hit = keys.filter((k) => k in icons);
    for (const k of hit) (gone[k] = icons[k]), delete icons[k];
    return hit.length ? icons : null;
  });
  return gone;
}
// 状态里已经没有哪一项用的网址:删掉它们的图标(删收藏、固定项、文件夹,恢复到导入之前时),返回删掉的
export async function dropUnused(state) {
  const gone = {};
  await edit((icons) => {
    const hit = unreferenced(icons, state);
    for (const k of hit) (gone[k] = icons[k]), delete icons[k];
    return hit.length ? icons : null;
  });
  return gone;
}
// 撤销时放回去
export const restoreIcons = (gone) => (Object.keys(gone ?? {}).length ? edit((icons) => ({ ...gone, ...icons })) : Promise.resolve());

// ---------- 搬家这边 ----------
// 同时读几个文件
const POOL = 8;

// 读 Arc 的图标,存起来。home:Arc 文件夹的网址(arcfind.js 的 findArc 找到的);arcIds:arc.js 的 parseArc 给的 { 网址: [Arc 项 id…] };
// cancelled():撤销了这次搬家就不再存。返回 { added(这次存了哪些网址), found(读到了几个), ms(用了多久) }
export async function importArcIcons(home, arcIds, cancelled = () => false) {
  const t0 = performance.now();
  const dir = `${home}SidebarItemsFaviconCache/`;
  const names = new Set((await listDir(dir)).filter((e) => !e.dir).map((e) => e.name));
  const jobs = names.size ? Object.entries(arcIds ?? {}).map(([key, ids]) => [key, ids.map(md5).filter((h) => names.has(h))]).filter(([, files]) => files.length) : [];
  const got = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !cancelled()) {
      const i = next++;
      // 同一网址有好几项:用第一个读得出来的
      for (const f of jobs[i][1]) if ((got[i] = await iconFile(dir + f))) break;
    }
  };
  await Promise.all(Array.from({ length: Math.min(POOL, jobs.length) }, worker));
  // 按 Arc 里的顺序合进去(到了总量上限时,前面的先进)
  const found = Object.fromEntries(jobs.map(([key], i) => [key, got[i]]).filter(([, url]) => url));
  let added = [];
  if (Object.keys(found).length && !cancelled()) {
    await edit((icons) => {
      if (cancelled()) return null;
      const r = addWithin(icons, found);
      added = r.added;
      return r.icons;
    });
  }
  return { added, found: Object.keys(found).length, ms: Math.round(performance.now() - t0) };
}

// 一个图标文件 → data URL;不要的(太大、不是 PNG、解码不了)返回 null。不比 ICON_SIZE 大的原样存,大的缩到 ICON_SIZE
async function iconFile(url) {
  try {
    const blob = await readLocal(url, 'blob');
    if (!blob?.size || blob.size > RAW_MAX) return null;
    if (!isPng(new Uint8Array(await blob.slice(0, 8).arrayBuffer()))) return null;
    const bmp = await createImageBitmap(blob);
    let out = blob;
    try {
      if (!bmp.width || !bmp.height) return null;
      if (bmp.width > ICON_SIZE || bmp.height > ICON_SIZE) {
        const r = ICON_SIZE / Math.max(bmp.width, bmp.height);
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * r)), Math.max(1, Math.round(bmp.height * r)));
        const g = canvas.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        out = await canvas.convertToBlob({ type: 'image/png' });
      }
    } finally {
      bmp.close();
    }
    const data = `data:image/png;base64,${base64(new Uint8Array(await out.arrayBuffer()))}`;
    return data.length <= EACH_MAX ? data : null;
  } catch {
    return null;
  }
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
