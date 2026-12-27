// 侧边栏和后台(background.js)之间的约定。两边都从这里取,不要各写各的字符串。

// 会话存储(chrome.storage.session)里的键,格式是 <前缀>:<id>
export const PREFIX = {
  space: 't', // t:<tabId> -> 所属空间的 id
  alias: 'a', // a:<tabId> -> 别名
  parent: 'c', // c:<tabId> -> 父标签页的 tabId
  bind: 'b', // b:<itemId> -> 收藏/固定项绑定的 tabId
  fresh: 'n', // n:<tabId> -> 新开的标签页还在查重:1 = 还没载入过网页,其他 = 第一次载入网页的时间
  group: 'g', // g:<groupId> -> 这个标签页分组对应的空间 id;空字符串 = 用户(或别的扩展)的分组,以后改名、新建了同名的空间也不改判
  made: 'o', // o:<groupId> -> 1:确认是后台自己建的分组;没有或者 0 = 不能确认,当不是。空间没了以后只有这种分组才并掉、解散(见 groups.js)
  slept: 'z', // z:<tabId> -> 这个标签页开始休眠的时间(毫秒);醒来后删掉
  seen: 'v', // v:<tabId> -> 上次离开这个标签页(或在侧边栏里把它的落叶扫干净)的时间(毫秒),落叶从这时算起
  hint: 'h', // h:<tabId> -> 从 Arc 搬过来、还没载入过的标签页在 Arc 里的标题(休眠的标签页 Chrome 只显示网址);网页真正载入后后台删掉(见 src/arcmove.js)
  trail: 'f', // f:<windowId> -> 足迹:{ active: 当前标签页, trail: [{ id, at }] 最近离开的几个,新的在前,at 是离开的时间(毫秒) }
  loose: 'l', // l:<tabId> -> 1:用户把它从标签页分组里拿出来了(取消分组、拖出来),后台不再放回空间的分组;它又进了分组就删掉(见 groups.js)
  restored: 'r', // r:<tabId> -> 1:浏览器重启后恢复出来、绑着收藏/固定项、用户还没点开过的标签页;点它的项时载回固定网址(见 items.js 的 openItem),用户切到它后删掉
};
export const KEY = Object.fromEntries(Object.entries(PREFIX).map(([name, prefix]) => [name, (id) => `${prefix}:${id}`]));
export const hasPrefix = (key, prefix) => key.startsWith(prefix + ':');

// 会话存储:侧边栏已经在恢复上次没回来的标签页了,后台别再提示(见 background.js 的 keepLastSession)
export const LAST_TAKEN = '_lastTaken';

// 会话存储:有过两个以上空间时后台记下的标记。变回一个空间时看到它就收尾一次(解散没了的空间的分组,留下的展开、名字颜色改成空间现在的),
// 做完删掉;没有它就一直是一个空间,标签栏里的分组一概不碰(见 groups.js)
export const HAD_SPACES = '_hadSpaces';

// 会话存储:重启、重新加载后的恢复进度(见 background.js 的 restoreStep):{ boot, tabs: 快照, claimed: { 快照下标: 新 tabId } }。
// 启动后 RESTORE_WINDOW 这么久以内陆续出现的标签页都尝试匹配
export const RESTORE = '_restore';
export const RESTORE_WINDOW = 20000;
// 新标签页:浏览器重启后到处都一样,不拿来对快照
export const NEW_TAB = /^[a-z-]+:\/\/(newtab|new-tab-page)/i;
// 还在等标签页恢复:窗口没过,快照里还有没对上的。新标签页重启后本来就对不上,不等它
export const restoring = (r) => !r || (Date.now() < r.boot + RESTORE_WINDOW && r.tabs.some((e, pos) => !(pos in r.claimed) && !NEW_TAB.test(e.u ?? '')));

// 会话存储:最近关掉的、用户从分组里拿出来过的标签页 [{ u: 网址的 md5, s: 空间 id }],新的在前,最多 CLOSED_MAX 条。
// 用 Chrome 重新打开时靠它回到原来的空间、不进分组(见 background.js 的 rememberClosed)。不存网址原文;浏览器重启后就没了
export const CLOSED = '_closedLoose';
export const CLOSED_MAX = 50;

// runtime 消息。每条消息是只有一个字段的对象,字段名如下,值见注释
export const MSG = {
  keepTab: 'keepTab', // 侧边栏 → 后台:tabId。这个标签页是扩展自己开的(固定项、撤销、导入),不查重
  openDup: 'openDup', // 侧边栏 → 后台:{ url, windowId, active }。用户撤销了查重,照原样再开一份
  deduped: 'deduped', // 后台 → 侧边栏:{ url, windowId, active }。刚关掉了一个地址重复的新标签页
  adopted: 'adopted', // 后台 → 侧边栏:{ windowId, tabId, itemId }。新标签页的地址和某个收藏/固定项相同,已绑定到它
  openCommand: 'openCommand', // 侧边栏 → 后台:windowId。打开(或关上)这个窗口的命令栏
  command: 'command', // 命令栏 → 侧边栏:{ windowId, action, ... }。在这个窗口里执行(见 src/commands.js);侧边栏回 true 表示办了
  archived: 'archived', // 后台 → 侧边栏:{ at }。刚自动归档了一批标签页(见 src/archive.js),侧边栏弹可以撤销的提示
  restoring: 'restoring', // 侧边栏 → 后台:毫秒数。要撤销关闭了,这段时间里的分组展开、标签页挪动不当作用户操作(见 src/groups.js);后台回 true
  restored: 'restored', // 侧边栏 → 后台:true。撤销关闭做完了,上面那段时间不用等满,半秒后用户取消分组就算数
  // 网页左边的悬浮条(见 inpage.js、src/inpage.js、src/inpagehost.js)
  stripToken: 'stripToken', // 网页里的 content script → 后台:true。要一个一次性令牌交给自己的 iframe;后台回令牌
  stripVerify: 'stripVerify', // iframe 里的侧边栏 → 后台:令牌。核对通过回 true,之后这个令牌作废
  stripToggle: 'stripToggle', // 后台 → 网页里的 content script:true。点了工具栏图标或按了快捷键:滑出并停住,已经滑出就收回
  stripZoom: 'stripZoom', // 网页里的 content script → 后台:true,后台回这个标签页的网页缩放(1 = 100%);后台 → content script:缩放变了,值是新的缩放
  stripFrameError: 'stripFrameError', // 后台 → 网页里的 content script:{ url, error }。这个标签页里本扩展 sidepanel.html 的子框架载入出错了
  stripBlocked: 'stripBlocked', // 网页里的 content script → 后台:'page'(这一页放不进去)| 'embed'(网站不让嵌入扩展页面)| false(又能用了)。图标灰掉或亮回来
};

// 后台收到下面这几条请求时只认本扩展自己的这几页发来的(看 sender.url 的路径,问号、井号后面的不管)。
// 网页发不了这类消息,但网页里的 content script 能发,它的 sender.url 是网页的地址,不算。
// keepTab 欢迎页也发:从 Arc 搬家时开的标签页要告诉后台不查重(见 src/arcmove.js)
export const FROM = {
  [MSG.keepTab]: ['sidepanel.html', 'welcome.html'],
  [MSG.openDup]: ['sidepanel.html'],
  [MSG.openCommand]: ['sidepanel.html'],
};
export function fromOwnPage(sender, extId, pages) {
  if (!extId || sender?.id !== extId || typeof sender.url !== 'string') return false;
  let url;
  try {
    url = new URL(sender.url);
  } catch {
    return false;
  }
  return url.protocol === 'chrome-extension:' && url.host === extId && pages.includes(url.pathname.slice(1));
}
// openDup 再开一份的只能是普通网页:javascript:、data:、chrome:、file: 之类的一概不开
export function isWebUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

// 会话存储里 ui: 开头的键是悬浮条自己用的(令牌、各份副本之间同步的滚动位置),侧边栏和后台不用因此重画、存快照
export const UI_PREFIX = 'ui:';
export const onlyUiKeys = (changes) => Object.keys(changes).every((k) => k.startsWith(UI_PREFIX));

// 会话存储:命令栏小窗口现在开着的是哪个 { id, origin }(后台的 service worker 会被回收,所以不放内存里)
export const CMD_BAR = '_cmdBar';
