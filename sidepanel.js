// 侧边栏入口。各部分在 src/ 下:
//   store.js   状态和读写状态的函数        render.js  把状态画到页面上
//   tabs.js / items.js / spaces.js  对标签页、收藏/固定项、空间的操作
//   menus.js   右键菜单的内容              ui.js      提示条、撤销、菜单外壳、对话框
//   drag.js    拖拽                        events.js  事件绑定
//   folders.js 固定标签里的文件夹          dom.js     生成页面元素的小工具
//   logic.js   纯逻辑(有测试)              protocol.js 和 background.js 之间的约定

import { initArcHint } from './src/arcimport.js';
import { bindEvents } from './src/events.js';
import { watchFavicons } from './src/favretry.js';
import { applyStaticText, setLangPref } from './src/i18n.js';
import { render } from './src/render.js';
import { handshake, initInpage, installGuard } from './src/inpage.js';
import { initRestore } from './src/restore.js';
import { adoptOrphans, applySession, INPAGE, normalize, refreshTabs, save, setArchiveHours, setState, setWindowId } from './src/store.js';

async function init(port) {
  // 启动要读的几样互不依赖,一起读
  const [win, stored, session, tabs] = await Promise.all([
    chrome.windows.getCurrent(),
    chrome.storage.local.get(['state', 'lang', 'archiveAfter']),
    chrome.storage.session.get(null),
    chrome.tabs.query({ windowId: chrome.windows.WINDOW_ID_CURRENT }),
  ]);
  // 语言要最先定:新建的默认空间的名字也看语言
  setLangPref(stored.lang);
  setArchiveHours(stored.archiveAfter);
  applyStaticText();
  setWindowId(win.id);
  setState(stored.state);
  normalize();
  if (!stored.state) save();
  for (const [k, v] of Object.entries(session)) applySession(k, v);
  bindEvents();
  // Chrome 存的网站图标显示成地球以后自己恢复(见 favretry.js)
  watchFavicons();
  await refreshTabs(tabs);
  adoptOrphans(true);
  render();
  initRestore();
  initArcHint();
  initInpage(session, port);
}

// 被嵌在网页里(网页左边的悬浮条,见 inpage.js):握手通过才开始,之前什么都不显示(boot.js 把整页藏着);
// 不通过就清空,别的网站自己嵌一份进去也只是一块空白
if (INPAGE) {
  installGuard();
  handshake().then((port) => {
    if (!port) return document.body.replaceChildren();
    globalThis.paintSnapshot?.();
    document.documentElement.style.removeProperty('display');
    init(port);
  });
} else init();
