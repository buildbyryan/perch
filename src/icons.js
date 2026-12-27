// 从 Arc 带过来的网站图标:不碰浏览器的那一部分(选哪个图标、存多少、是不是 PNG),可以直接用 node --test 测(test/icons.test.js)。
// 读 Arc 的图标文件、存取 chrome.storage.local 在 arcicons.js。
//
// 存法:chrome.storage.local 的 arcIcons 是 { 网址: data URL },不放进 state(state 每次保存整个重写)。
// 网址按 addressOf 规范化(去掉 # 后面的):同一个网址的收藏和固定项共用一张;用户改了固定项的网址,新网址自然没有旧图标

import { addressOf, isFolder } from './logic.js';

export const ICONS_KEY = 'arcIcons';
// 读进来的文件超过这么大就不要(正常的是几百字节到十几 KB,这样的不会是图标)
export const RAW_MAX = 100 * 1024;
// 大于这个边长的缩到这么大(侧边栏里显示 16 像素,2 倍屏要 32;留到 64)
export const ICON_SIZE = 64;
// 存进去的一张(data URL 的长度)和全部加起来的上限
export const EACH_MAX = 20 * 1024;
export const TOTAL_MAX = 2 * 1024 * 1024;

export const iconKey = (url) => addressOf(url) ?? url;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (bytes) => !!bytes && bytes.length >= 8 && PNG.every((b, i) => bytes[i] === b);

// 标签页自己的图标能不能用(和 dom.js 的 tabIcon 一样只认 http(s) 和 data)
const usable = (f) => !!f && /^(https?|data):/.test(f);

// 收藏、固定项显示哪个图标。tab:绑定的标签页(没开着为空);away:它点进了别的页面;arc:带过来的图标(没有为空);
// favicon(网址):Chrome 自己存的图标(dom.js 的 faviconFor,Chrome 没存过的是地球)。
// 标签页开着且有图标 → 用它;点进了别的页面 → 和原来一样显示当前页面的;否则有带过来的 → 用它;再否则 Chrome 自己存的
export const pickIcon = (item, favicon) => itemIconSources(item, favicon)[0];

// 网页的图标地址不一定能加载。失败时只退到本地来源,不另外向网站发请求。
// 绑定的标签页已跳转时不能显示原页面的 Arc 图标。没有绑定时只看保存的网址。
export function itemIconSources({ url, tab, away, arc }, favicon) {
  const page = tab?.url || tab?.pendingUrl || (away ? 'about:blank' : url);
  const sources = [];
  if (usable(tab?.favIconUrl)) sources.push(tab.favIconUrl);
  if (arc && !away) sources.push(arc);
  sources.push(favicon(page));
  // 例如深链接没有图标、同一网站首页在 Chrome 本机却有缓存的情况。
  if (/^https?:\/\//i.test(page)) {
    try {
      const home = new URL(page).origin + '/';
      if (home !== page) sources.push(favicon(home));
    } catch {}
  }
  return sources;
}

// 只在页面本身的图标实际加载成功后才调用,不能仅凭标签页给出了地址就删。
export const shouldForget = (tab, away) => !!tab && !away && usable(tab.favIconUrl);

// 把这次读到的合进已有的:已经有的网址不换;单张超过 EACH_MAX 的不要;加起来到 TOTAL_MAX 就不再加(不报错)。
// 返回 { icons(合好的,新对象), added(这次加了哪些网址) }
export function addWithin(existing, additions, { each = EACH_MAX, total = TOTAL_MAX } = {}) {
  const icons = { ...(existing ?? {}) };
  let used = Object.values(icons).reduce((n, v) => n + String(v).length, 0);
  const added = [];
  for (const [key, url] of Object.entries(additions ?? {})) {
    if (key in icons || typeof url !== 'string' || !url.startsWith('data:image/png;base64,') || url.length > each) continue;
    if (used + url.length > total) break;
    icons[key] = url;
    used += url.length;
    added.push(key);
  }
  return { icons, added };
}

// 状态里所有收藏、固定项的网址(规范化后)
export function itemKeys(state) {
  const keys = new Set((state?.favorites ?? []).map((f) => iconKey(f.url)));
  for (const s of state?.spaces ?? []) for (const x of s.pinned ?? []) for (const i of isFolder(x) ? x.items : [x]) keys.add(iconKey(i.url));
  return keys;
}

// 已存的图标里,状态里已经没有哪一项用的网址
export const unreferenced = (icons, state) => {
  const keep = itemKeys(state);
  return Object.keys(icons ?? {}).filter((k) => !keep.has(k));
};
