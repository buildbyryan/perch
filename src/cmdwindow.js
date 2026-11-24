// 后台:命令栏小窗口的开和关。命令栏是一个居中浮在当前窗口上方的小弹窗(chrome.windows.create 的 popup),
// 不往网页里注入东西,所以不需要读取所有网站的权限,在 chrome:// 页面上也能用。代价是它是个系统窗口,顶上有一条很薄的标题栏,
// 出来要一百多毫秒。
// 再按一次快捷键 = 关上;点回别的 Chrome 窗口 = 关上(切到别的应用不算,免得伸手去开 Spotlight 时它没了);关之前把焦点还给原来的窗口

import { CMD_BAR } from './protocol.js';

const W = 640;
const H = 420;

const current = async () => (await chrome.storage.session.get(CMD_BAR))[CMD_BAR] ?? null;

// 关掉所有命令栏小窗口(万一有漏网的,一起关)
export async function closeCommandBar(refocus = true) {
  const bar = await current();
  await chrome.storage.session.remove(CMD_BAR);
  if (bar && refocus) await chrome.windows.update(bar.origin, { focused: true }).catch(() => {});
  const url = chrome.runtime.getURL('command.html');
  const wins = new Set((await chrome.tabs.query({ windowType: 'popup' })).filter((x) => (x.url || x.pendingUrl || '').startsWith(url)).map((x) => x.windowId));
  if (bar) wins.add(bar.id);
  for (const id of wins) await chrome.windows.remove(id).catch(() => {});
}

// 正在打开:小窗口建出来要一百多毫秒,这期间连按两次快捷键不能建出两个
let opening = false;

// originId:在哪个窗口上打开(不给就是最近用的普通窗口)
export async function toggleCommandBar(originId) {
  if (opening) return;
  opening = true;
  try {
    if (await current()) await closeCommandBar();
    else await openBar(originId);
  } finally {
    opening = false;
  }
}

async function openBar(originId) {
  const origin = originId != null ? await chrome.windows.get(originId).catch(() => null) : await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (!origin) return;
  const left = Math.round(origin.left + (origin.width - W) / 2);
  const top = Math.round(origin.top + origin.height * 0.18);
  const win = await chrome.windows.create({ url: `command.html?win=${origin.id}`, type: 'popup', width: W, height: H, left, top, focused: true });
  await chrome.storage.session.set({ [CMD_BAR]: { id: win.id, origin: origin.id } });
}

export function watchCommandBar() {
  chrome.windows.onFocusChanged.addListener(async (id) => {
    if (id === chrome.windows.WINDOW_ID_NONE) return;
    const bar = await current();
    if (bar && id !== bar.id) closeCommandBar(false);
  });
  chrome.windows.onRemoved.addListener(async (id) => {
    if ((await current())?.id === id) await chrome.storage.session.remove(CMD_BAR);
  });
}
