// 网页左边的悬浮条:后台这一半(background.js 引入)。网页里那一半是 inpage.js,iframe 里那一半是 src/inpage.js。
//   令牌:网页里的 inpage.js 来要,绑定它所在的标签页;iframe 拿来核对,用一次就作废(见 handshake)
//   补注入:刚装上、更新、重新启用、浏览器重启后,已经开着的网页里还没有那一条;
//        补注入失败的标签页记下来,下次切到前台时再试一次(见 retryInject)
//   画不进去的页面(Chrome 自己的页面、新标签页、应用商店、出错页、网址看着能放但注入失败的、没开文件访问时的本地文件):
//        Perch 什么都不出现。工具栏图标在这个标签页上灰掉,鼠标提示写明原因;点图标、按快捷键都不做任何事
//   网页里那一半放不进去或重建不了的页面(SVG、XML 这类文档;网站不让嵌入扩展页面、沙箱网页):它说了才知道,图标同样灰掉,
//        提示按它说的原因写(见 MSG.stripBlocked);它后来又能用了会再说一声,图标亮回来
//   iframe 载入出错:告诉那个标签页的 content script,它不用干等报到超时,马上重建(见 inpage.js 的 onFrameError)
//   chrome.storage.local 的 testNoStrip 是 true 时网页里什么都不放:只给自动化测试用,界面上没有入口

import { MSG } from './protocol.js';

const OFF = 'testNoStrip';
const TOKENS = 'ui:tokens'; // 会话存储:{ 令牌: { tab, at } }
const TOKEN_TTL = 60 * 1000;
const INJECTED = 'ui:injected'; // 会话存储:这次启动已经补注入过了(会话存储在重新加载、更新、重新启用、浏览器重启时都会清空)
const RETRY = 'ui:retryInject'; // 会话存储:补注入失败、等切到前台时再试一次的标签页编号(后台被回收后还认得)
const PANEL = 'sidepanel.html';
const STORE = /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)\//;

let off = false;
let fileOk = false;
const ready = Promise.all([
  chrome.storage.local.get(OFF).then((v) => (off = v[OFF] === true)),
  new Promise((ok) => chrome.extension.isAllowedFileSchemeAccess((v) => ok((fileOk = v)))),
]);

const urlOf = (tab) => tab.url || tab.pendingUrl || '';
// 这个网址上画得进去吗(content script 能不能运行)。出错页的网址还是原来的网址,另外按导航出错判断(见下面)
export const canDraw = (url = '') => (/^https?:/.test(url) && !STORE.test(url)) || (fileOk && url.startsWith('file:'));
// 欢迎页自己也放了那一条(welcome.html 直接加载 inpage.js),让用户在这一页上就能试
// 自己页面的地址按扩展编号拼:sidepanel.html 是网页可以嵌的(use_dynamic_url),chrome.runtime.getURL 给的是每次启动都变的那个地址,
// 而 iframe 载入后报上来的、标签页的网址都是固定编号的
const OWN = `chrome-extension://${chrome.runtime.id}/`;
const WELCOME = OWN + 'welcome.html';
const drawn = (url) => canDraw(url) || url.startsWith(WELCOME);

// ---------- 令牌 ----------
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));
const fresh = (all, now) => Object.fromEntries(Object.entries(all).filter(([, v]) => now - v.at < TOKEN_TTL));
function issue(tabId) {
  return serial(async () => {
    const now = Date.now();
    const token = crypto.randomUUID();
    const { [TOKENS]: all = {} } = await chrome.storage.session.get(TOKENS);
    await chrome.storage.session.set({ [TOKENS]: { ...fresh(all, now), [token]: { tab: tabId, at: now } } });
    return token;
  });
}
// 核对:令牌在、没过期、是同一个标签页发来的,而且来自那个标签页里嵌着的 sidepanel.html(不是标签页本身、不是别的页面)
function verify(token, sender) {
  return serial(async () => {
    const now = Date.now();
    const { [TOKENS]: all = {} } = await chrome.storage.session.get(TOKENS);
    const hit = all[token];
    if (!hit) return false;
    const rest = fresh(all, now);
    delete rest[token];
    await chrome.storage.session.set({ [TOKENS]: rest });
    const page = OWN + PANEL;
    return now - hit.at < TOKEN_TTL && sender.tab?.id === hit.tab && sender.frameId > 0 && (sender.url === page || sender.url?.startsWith(page + '?') || sender.url?.startsWith(page + '#'));
  });
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.[MSG.stripToken]) {
    // 只给网页里的 content script(扩展自己的页面、iframe 里的都不给)
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return;
    issue(sender.tab.id).then(reply, () => reply(null));
    // 这个标签页里有那一条:图标可以点(网页里那一半说过网站不让嵌的,等它报到后说一声再亮)
    setAction(sender.tab.id, !blockTabs.has(sender.tab.id));
    return true;
  }
  // 网页里那一半说这一页放不进去('page')或网站不让嵌('embed'):图标灰掉,提示写原因;说 false 是又能用了
  if (msg && typeof msg === 'object' && MSG.stripBlocked in msg) {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return;
    const why = msg[MSG.stripBlocked];
    if (why === 'page' || why === 'embed') blockTabs.set(sender.tab.id, why);
    else blockTabs.delete(sender.tab.id);
    setAction(sender.tab.id, !blockTabs.has(sender.tab.id));
    return;
  }
  // 网页缩放:那一条要抵消掉它,保持同样的实际大小(见 inpage.js 的 applyZoom)
  if (msg?.[MSG.stripZoom]) {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return;
    chrome.tabs.getZoom(sender.tab.id).then(reply, () => reply(1));
    return true;
  }
  if (msg?.[MSG.stripVerify]) {
    if (typeof msg[MSG.stripVerify] !== 'string') return;
    verify(msg[MSG.stripVerify], sender).then(reply, () => reply(false));
    return true;
  }
});

chrome.tabs.onZoomChange.addListener(({ tabId, newZoomFactor }) => chrome.tabs.sendMessage(tabId, { [MSG.stripZoom]: newZoomFactor }, { frameId: 0 }).catch(() => {}));

// ---------- 补注入 ----------
// 休眠的标签页不注入:切过去时整页重新载入,manifest 里注册的那份自己会跑
async function injectAll() {
  await ready;
  if (off) return;
  const failed = [];
  await Promise.all(
    (await chrome.tabs.query({}))
      .filter((t) => canDraw(urlOf(t)) && !t.discarded)
      .map((t) => inject(t.id).catch(() => failed.push(t.id)))
  );
  if (failed.length) await chrome.storage.session.set({ [RETRY]: failed });
}
const inject = (tabId) => chrome.scripting.executeScript({ target: { tabId }, files: ['inpage.js'] });
// 补注入失败的标签页:切到前台时再试一次,不管成不成都不再记
async function retryInject(tabId) {
  const { [RETRY]: list = [] } = await chrome.storage.session.get(RETRY);
  if (!list.includes(tabId)) return;
  await chrome.storage.session.set({ [RETRY]: list.filter((id) => id !== tabId) });
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && canDraw(urlOf(tab)) && !tab.discarded) inject(tabId).catch(() => {});
}
chrome.tabs.onActivated.addListener(({ tabId }) => retryInject(tabId).catch(() => {}));
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  chrome.tabs.query({ active: true, windowId }).then(([t]) => t && retryInject(t.id), () => {});
});
chrome.storage.session.get(INJECTED).then(async (v) => {
  if (v[INJECTED]) return;
  await chrome.storage.session.set({ [INJECTED]: true });
  await injectAll();
  await actionAll();
});

// ---------- 画不进去的页面:图标灰掉 ----------
// 图标按标签页设可不可以点(chrome.action.enable / disable)和鼠标提示。Chrome 在标签页跳转后会清掉按标签页设的这些,
// 所以每次主框架导航提交、载入完成时都按当时的情况重新设一次
const TITLE_OK = chrome.i18n.getMessage('toggleSidebar');
const TITLE_NO = chrome.i18n.getMessage('cantOpenHere');
const TITLE_EMBED = chrome.i18n.getMessage('cantEmbedHere');
// 灰图标自己画:Perch 有所有网站的权限,在它画不进去、但有权限的网页上(出错页、带 COEP 的网站),Chrome 把禁用的图标照样画成彩色
// (在出错页上看得到)。所以禁用时换上一份灰的(原图去色、半透明),能用时换回原图。按标签页记最后一次是能用还是禁用,
// 灰图标要等画好才设,设之前再看一眼,免得刚换回彩色又被晚到的灰图标盖掉
const ICON_PATHS = { 16: '/icons/16.png', 32: '/icons/32.png' };
const actionOk = new Map();
let grayIcons = null;
async function grayIconData() {
  if (grayIcons) return grayIcons;
  const out = {};
  for (const [size, path] of Object.entries(ICON_PATHS)) {
    const s = +size;
    const bmp = await createImageBitmap(await (await fetch(chrome.runtime.getURL(path))).blob());
    const g = new OffscreenCanvas(s, s).getContext('2d');
    g.drawImage(bmp, 0, 0, s, s);
    const d = g.getImageData(0, 0, s, s);
    for (let i = 0; i < d.data.length; i += 4) {
      const y = Math.round(0.299 * d.data[i] + 0.587 * d.data[i + 1] + 0.114 * d.data[i + 2]);
      d.data[i] = d.data[i + 1] = d.data[i + 2] = y;
      d.data[i + 3] = Math.round(d.data[i + 3] * 0.5);
    }
    out[s] = d;
  }
  return (grayIcons = out);
}
function setAction(tabId, ok) {
  (ok ? chrome.action.enable(tabId) : chrome.action.disable(tabId)).catch(() => {});
  chrome.action.setTitle({ tabId, title: ok ? TITLE_OK : blockTabs.get(tabId) === 'embed' ? TITLE_EMBED : TITLE_NO }).catch(() => {});
  const was = actionOk.get(tabId);
  actionOk.set(tabId, ok);
  if (ok) {
    // 原来就是彩色的不用再设(每次换网页都会走这里)
    if (was === false) chrome.action.setIcon({ tabId, path: ICON_PATHS }).catch(() => {});
    return;
  }
  grayIconData()
    .then((imageData) => actionOk.get(tabId) === false && chrome.action.setIcon({ tabId, imageData }))
    .catch(() => {});
}
const blocked = (tabId, url) => !drawn(url) || errTabs.has(tabId) || failTabs.has(tabId) || blockTabs.has(tabId);
// 按网址先定;画得进去的网页,那一条在不在由它自己来要令牌时再确认一次
async function actionFor(tabId, url) {
  await Promise.all([ready, errReady]);
  setAction(tabId, !blocked(tabId, url));
}
async function actionAll() {
  await Promise.all([ready, errReady]);
  for (const t of await chrome.tabs.query({})) setAction(t.id, !blocked(t.id, urlOf(t)));
}
chrome.tabs.onCreated.addListener((tab) => actionFor(tab.id, urlOf(tab)));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => (info.url || info.status === 'complete') && actionFor(tabId, urlOf(tab)));
// 出错页(断网、网址打错):tab.url 还是原来的 http 地址,页面实际是 chrome-error://,content script 运行不了。
// 按导航出错记下来(会话存储里也记一份,后台被回收后还认得),下次真正载入网页(onCommitted)时才清。
// 不在开始导航、网址变化时清:出错页上 Chrome 会再发一次同网址的导航然后报 ERR_ABORTED,出错页其实还在
const errTabs = new Set();
const ERR = 'ui:err';
const saveErr = () => chrome.storage.session.set({ [ERR]: [...errTabs] }).catch(() => {});
const errReady = chrome.storage.session.get(ERR).then((v) => (v[ERR] ?? []).forEach((id) => errTabs.add(id)));
// 网址看着画得进去、却放不进去的标签页:点图标时注入失败才知道(PDF 在现在的 Chrome 里放得进去,不算)。只记在内存里,下次导航提交时清
const failTabs = new Set();
// 网页里那一半说放不进去、或网站不让嵌的标签页:{ 标签页: 'page' | 'embed' }(见 MSG.stripBlocked)。只记在内存里,下次导航提交时清
const blockTabs = new Map();
// 子框架的网址是本扩展的 sidepanel.html(网页里的地址是每次启动都变的动态编号,所以只认路径)
const PANEL_FRAME = /^chrome-extension:\/\/[^/]+\/sidepanel\.html(?:[?#]|$)/;
chrome.webNavigation.onErrorOccurred.addListener((d) => {
  if (d.frameId !== 0) {
    // 网页里那一条的 iframe 载入出错(出错页、文件不在、被网站的响应头拦下):告诉那个标签页的 content script,它自己核对是不是自己的。
    // 只认父框架是顶层网页的(那一条的 iframe 直接放在顶层网页里;网页里嵌的第三方框架再往下造的出错不算),
    // 只发给出错框架所在的那个网页(按文档编号):标签页已经换到下一个网页时,上一个网页的出错不会落到新网页上
    if (d.parentFrameId === 0 && PANEL_FRAME.test(d.url) && d.error !== 'net::ERR_ABORTED') chrome.tabs.sendMessage(d.tabId, { [MSG.stripFrameError]: { url: d.url, error: d.error } }, { documentId: d.parentDocumentId }).catch(() => {});
    return;
  }
  if (d.error === 'net::ERR_ABORTED') return;
  errTabs.add(d.tabId);
  saveErr();
  setAction(d.tabId, false);
});
chrome.webNavigation.onCommitted.addListener(async (d) => {
  if (d.frameId !== 0) return;
  await errReady;
  failTabs.delete(d.tabId);
  blockTabs.delete(d.tabId);
  if (errTabs.delete(d.tabId)) saveErr();
  actionFor(d.tabId, d.url);
});
chrome.tabs.onRemoved.addListener((id) => {
  actionOk.delete(id);
  failTabs.delete(id);
  blockTabs.delete(id);
  if (errTabs.delete(id)) saveErr();
});
// 点图标或按快捷键:让网页里的那一条滑出并停住。画不进去的页面上图标是灰的,万一还是来了(灰掉还没生效)也什么都不做
chrome.action.onClicked.addListener((tab) => {
  if (blocked(tab.id, urlOf(tab))) return setAction(tab.id, false);
  // 欢迎页是扩展自己的页面,发给标签页的消息到不了:广播,带上是哪个标签页
  if (urlOf(tab).startsWith(WELCOME)) return chrome.runtime.sendMessage({ [MSG.stripToggle]: tab.id }).catch(() => {});
  toggleStrip(tab.id);
});
// 网页里那一半回:true 办了;false 它在等 iframe(重建中,好了就滑出)或这一页上暂时没放;'blocked' 这一页不让放;没回(没有监听)就是还没有那一条
async function toggleStrip(tabId) {
  const msg = { [MSG.stripToggle]: true };
  const r = await chrome.tabs.sendMessage(tabId, msg).catch(() => undefined);
  if (r === true) return;
  if (r === 'blocked') {
    if (!blockTabs.has(tabId)) blockTabs.set(tabId, 'page');
    return setAction(tabId, false);
  }
  try {
    // false:补注入一次(网页里那一份还活着时这是空操作,它自己在重建);没回:这个网页里还没有那一条(装上前就开着、补注入没赶上),放进去再滑出来
    await inject(tabId);
    if (r === undefined && (await chrome.tabs.sendMessage(tabId, msg)) === undefined) throw new Error('no strip');
  } catch {
    if (r !== undefined) return;
    // 放不进去:图标灰掉
    failTabs.add(tabId);
    setAction(tabId, false);
  }
}

// ---------- 测试用的开关 ----------
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !c[OFF]) return;
  off = c[OFF].newValue === true;
  // 打开时,关着的这段时间里打开的网页已经有脚本了(manifest 里注册的,只是没放那一条),它们收到存储变化自己放上
});
