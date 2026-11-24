// 网页左边的悬浮条:iframe 里这一半。每个网页里各有一份侧边栏(网页里的 inpage.js 放进去的 iframe,地址是 sidepanel.html)。
// 1. 握手:被嵌在别的页面里时,先不画任何东西,等外面交来一次性令牌,向后台核对通过才开始(见 handshake)
// 2. 让这些副本看起来像同一个:
//    滚动位置:看得见的那份滚动时,按空间写进 storage.session 的 ui:scroll:<窗口>,其余副本收到后直接设 scrollTop
//    (不走 requestAnimationFrame:后台标签页里 rAF 不跑,要等切回来那一帧才设,会看到跳一下)
//    底色:把当前底色写进 storage.local 的 inpageBg,网页里那一条在 iframe 画出来之前先铺这个颜色
//    网页从往返缓存(bfcache)里恢复时,这份副本冻结期间错过了变化:重新读一遍
//    文件夹展开、固定标签折叠、当前空间本来就存在 storage.local 的 state 里,各副本已经会跟着变,不用这里管
// 3. 告诉外面的网页这一条里是不是正在操作(不要收回)、Esc 有没有被这里用掉(没用掉就收回),走握手时建的专用通道

import { $ } from './dom.js';
import { t } from './i18n.js';
import { MSG } from './protocol.js';
import { applySession, dragging, INPAGE, normalize, refreshTabs, setState, windowId } from './store.js';
import { render, setScrollOf, shownSpace, updateScrollFades } from './render.js';

// 握手。外面(网页里的 inpage.js)等这一页载入完,向后台要一个绑定这个标签页的一次性令牌,连同一个 MessageChannel 的一端发进来;
// 这里拿令牌去后台核对(后台看令牌对不对、是不是这个标签页的、有没有用过)。通过就返回那一端,之后和外面只走这条通道;
// 不通过返回 null,侧边栏什么都不画。网页自己也能往这个 iframe 发消息,但拿不到令牌:最多试 3 次,10 秒内没等到就放弃
export function handshake() {
  return new Promise((resolve) => {
    let tries = 0;
    let done = false;
    const finish = (port) => {
      if (done) return;
      done = true;
      removeEventListener('message', onMessage);
      resolve(port);
    };
    const onMessage = async (e) => {
      const d = e.data;
      if (done || e.source !== window.parent || d?.perch !== 'token' || typeof d.token !== 'string' || !e.ports[0]) return;
      if (++tries > 3) return finish(null);
      const ok = await chrome.runtime.sendMessage({ [MSG.stripVerify]: d.token }).catch(() => false);
      if (ok === true) finish(e.ports[0]);
    };
    addEventListener('message', onMessage);
    setTimeout(() => finish(null), 10000);
  });
}

// 防点击劫持。网页能把那一条盖住、变透明、缩放,或者自己把它弄成一直开着,骗用户点到里面(比如点到「清理」)。所以在网页里时:
// 1. 只有外面(content script)经专用通道说「现在是我打开的」期间才接受鼠标和键盘,收回即失效
// 2. 用 IntersectionObserver 的可见性追踪(trackVisibility)看自己是不是真的完整露在外面:被别的东西盖住、透明、缩放、加了滤镜都算看不见;
//    看不见时拦掉所有点击类的事件,刚变成看得见后 300 毫秒内也不响应(防止先藏着、等用户要点的瞬间再露出来)
// 3. 可见性追踪报得晚(盖上后 70–100 毫秒才报),还偶尔整个漏掉一次 250 毫秒的盖住:外面(content script)一看到网页的顶层有动静
//    (popover 开关、全屏)就经专用通道说一声,这里也重新等 300 毫秒。网页一直闪盖子时那一条就一直点不动
// 被嵌在网页里时一开始就装上(握手之前什么都不接受);不是嵌在网页里的那一份(比如测试时当标签页打开的)不装
const POINTER_EVENTS = ['pointerdown', 'mousedown', 'click', 'auxclick', 'contextmenu', 'dblclick', 'dragstart'];
const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];
const SETTLE = 300;
let granted = false;
let visible = false;
let visibleAt = 0;
// 从现在起重新等 300 毫秒才接受点击(只往后推,不往前拉)。可见性变化、大小或屏幕倍数变化、外面说顶层有动静都走这里
const settle = () => (visibleAt = Math.max(visibleAt, performance.now()));
// 点击那一刻再核一次大小:和上次记下的不一样(resize 事件还没到),当场重新等
let size = '';
const sizeNow = () => `${devicePixelRatio} ${innerWidth} ${innerHeight}`;
const sizeChanged = () => {
  const now = sizeNow();
  if (now === size) return false;
  size = now;
  return true;
};
// 请外面确认“新大小已经画出来”(见 watchVisibility):第几次请求、请求时的大小。只认最新那次的回话,记的是请求时的大小
let sizeAsk = 0;
let sizeAsked = '';
export const pointerOk = () => {
  if (sizeChanged()) settle();
  return granted && visible && performance.now() - visibleAt >= SETTLE;
};
export function installGuard() {
  if (!INPAGE) return;
  const block = (ok) => (e) => {
    if (ok()) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  for (const type of POINTER_EVENTS) addEventListener(type, block(pointerOk), true);
  for (const type of KEY_EVENTS) addEventListener(type, block(() => granted && visible), true);
}
// 模态对话框(showModal)开着时改看对话框自己:它画在这一页的最上层,连同 ::backdrop 把整页(html)盖住,
// 可见性追踪就把 html 算成看不见,对话框里的按钮、输入框、Esc 全被拦掉。所以有开着的模态对话框时取对话框的 isVisible,没有时取 html 的。
// 这不放宽:网页能盖住整个 iframe 时,对话框也在 iframe 里,一样被盖住,对话框的 isVisible 照样变假,点击照样拦;
// 透明、缩放、滤镜、加在 iframe 上的一切同样算在对话框头上。对话框自己的开场动画(透明度、缩放)期间也算看不见,动画完了才变真。
// 所以对话框(和它里面的东西)不能常驻 opacity 小于 1、非位移的 transform、filter 或 backdrop-filter:可见性追踪会一直算它看不见,
// 悬浮条里的对话框就永远点不动(实测 backdrop-filter 就是这样)
// 每个观察目标只记最新一次报的结果,没报过、取消观察以后都算看不见;换观察对象时重新等 300 毫秒
function watchVisibility(askPainted) {
  const seen = new Map();
  let modal = null;
  const update = () => {
    const v = seen.get(modal ?? document.documentElement) === true;
    if (!v || !visible) settle();
    visible = v;
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) seen.set(e.target, e.isVisible);
      update();
    },
    { trackVisibility: true, delay: 100 }
  );
  io.observe(document.documentElement);
  // 对话框开关:看 open 属性(showModal、close、Esc、form method=dialog 提交都会改它),再用 :modal 认出开着的模态对话框
  const syncModal = () => {
    const now = document.querySelector('dialog:modal');
    if (now === modal) return;
    // 先收下排队还没报的结果(可能带着上一个对象的旧值),再换对象
    for (const e of io.takeRecords()) seen.set(e.target, e.isVisible);
    if (modal) {
      io.unobserve(modal);
      seen.delete(modal);
    }
    modal = now;
    if (modal) {
      seen.delete(modal);
      io.observe(modal);
    }
    settle();
    update();
  };
  new MutationObserver(syncModal).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  // 大小变了也重新等 300 毫秒:网页改 html 的 zoom(插样式表、CSS 动画都行)会把这一条整个缩放,鼠标底下换成别的东西,
  // 可见性追踪不把缩放算作变形。这一页的 resize、屏幕倍数变化(zoom 会改这里的 devicePixelRatio)都算
  // 新的大小什么时候记下:收到变化时先不记,请外面(网页那一侧)等网页把下一帧画完再回一声(sized,见 initInpage 里的 port.onmessage),
  // 收到回话才记,并从那一刻再等 300 毫秒。
  // - 不记的话(以前只在点击那一刻记):变过大小以后的第一下点击总被当成“刚变了大小”吞掉,要点第二下(比如在维基百科上)
  // - 收到变化当场记的话:网页能让这里先收到新大小,自己卡住主线程、晚一点才把新画面显示出来,300 毫秒在用户看到新画面之前就等完了。
  //   回话跑在网页的主线程上,跟着被卡住;回话到之前点击时大小对不上,当场重新等(和以前一样被吞)
  // - 回话要在那一帧画完以后才发(外面在 requestAnimationFrame 里再排一个任务):在 requestAnimationFrame 里就回的话,
  //   网页能在同一帧里、回话发出以后、画出之前卡住
  // - 回话带编号,只认最新那次请求的,记的是请求时的大小:不然旧请求的回话会把之后才变、还没画出来的大小记下
  sizeChanged();
  const onSize = () => (settle(), (sizeAsked = sizeNow()), askPainted(++sizeAsk));
  addEventListener('resize', onSize);
  let dpr = null;
  const watchDpr = () => {
    dpr?.removeEventListener('change', onDpr);
    dpr = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    dpr.addEventListener('change', onDpr);
  };
  const onDpr = () => (onSize(), watchDpr());
  watchDpr();
}

// 最上面那条细栏(“一直开着”按钮)只在嵌进网页里时有:模块一跑就放出来(早于握手、早于数据读好),
// 握手通过、整页放出来的那一刻它已经在了,不会晚一下再把下面的内容往下推
if (INPAGE) $('#topbar').hidden = false;

// 握手通过、数据读好以后调用
export function initInpage(session, port) {
  if (!INPAGE) return;
  const key = `ui:scroll:${windowId}`;
  const sc = $('#scroll');
  let tops = { ...(session[key]?.tops ?? {}) };
  for (const [sid, top] of Object.entries(tops)) setScrollOf(sid, top);

  const applyNow = () => {
    for (const [sid, top] of Object.entries(tops)) setScrollOf(sid, top);
    const top = tops[shownSpace()];
    if (top != null && Math.abs(sc.scrollTop - top) > 0.5) {
      sc.scrollTop = top;
      updateScrollFades();
    }
  };

  let timer;
  sc.addEventListener(
    'scroll',
    () => {
      if (document.hidden) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const sid = shownSpace();
        if (!sid || tops[sid] === sc.scrollTop) return;
        tops = { ...tops, [sid]: sc.scrollTop };
        chrome.storage.session.set({ [key]: { tops, at: Date.now() } });
      }, 60);
    },
    { passive: true }
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !changes[key]) return;
    tops = { ...(changes[key].newValue?.tops ?? {}) };
    // 看得见的那份就是写的人,不用再设
    if (document.hidden) applyNow();
  });
  // 切回来时:先被推迟到这一帧的重画可能带着旧的滚动位置,紧跟着再按最新的设一次
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    applyNow();
    requestAnimationFrame(applyNow);
  });

  // 底色
  let lastBg = '';
  const reportBg = () => {
    if (document.hidden) return;
    const bg = getComputedStyle(document.body).backgroundImage;
    if (bg && bg !== 'none' && bg !== lastBg) {
      lastBg = bg;
      chrome.storage.local.set({ inpageBg: bg });
    }
  };
  let bgTimer;
  new MutationObserver(() => (clearTimeout(bgTimer), (bgTimer = setTimeout(reportBg, 400)))).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  setTimeout(reportBg, 800);

  // 这个标签页被拖到了别的窗口:这份副本画的还是原来那个窗口,整个重新载入(会重新握手)
  chrome.tabs.getCurrent().then((me) => {
    if (!me) return;
    chrome.tabs.onAttached.addListener((tabId, info) => tabId === me.id && info.newWindowId !== windowId && location.reload());
  });

  // 告诉外面:这一条里正在操作(按着鼠标、拖拽、右键菜单或对话框开着、在输入框里打字)时不要收回;
  // 按下鼠标时也说一声,点的若是别的标签页,切过去以后那边的这一条直接显示着
  let down = false;
  let last = null;
  const tell = (m) => port.postMessage(m);
  // 外面说开着还是收着;报到以后外面才会说。外面要滑出之前、开着期间会问一句(ping),这里马上回(pong):
  // 回得了就说明这一份活着(崩了、被导航走、是出错页的都回不了,外面就不会把它滑出来,见 inpage.js 的 requestOpen)。
  // 回 pong 不改 granted,不碰下面的可见性检查和 300 毫秒等待
  // 外面说开着还是收着时也带着是不是“一直开着”(pinned),按钮照它画
  port.onmessage = (e) => {
    if (typeof e.data?.ping === 'number') port.postMessage({ pong: e.data.ping });
    // 每次从收着变成开着都重新等 300 毫秒(只往后推)。一直开着时网页能决定那一条什么时候重新出现在鼠标底下
    // (自己全屏再退出、挪宿主让 iframe 重新载入),平时靠可见性从看不见变成看得见来重新等;这里再兜一层,不靠那个时机
    if (e.data && 'open' in e.data) {
      if (e.data.open && !granted) settle();
      granted = !!e.data.open;
    }
    if (e.data && 'pinned' in e.data) paintKeep(!!e.data.pinned);
    if (e.data?.cover) settle();
    // 外面等网页画完下一帧才回的话:这时请求时的那个大小用户已经看得到了,记下它、从这一刻再等 300 毫秒(见 watchVisibility)。
    // 现在的大小和请求时的不一样(又变了),点击时 pointerOk 会发现、照旧拦
    if (e.data?.sized === sizeAsk && sizeAsk) (size = sizeAsked), settle();
  };
  // “一直开着”按钮:点一下请外面切换一次(只说“切一下”,不带要切成什么;外面只在开着时认)。
  // 点击照样受上面的防点击劫持管:滑出后 300 毫秒内、被盖住时这一下 click 在捕获阶段就被拦掉了,到不了这里
  const keep = $('#keep-open');
  let kept = false;
  function paintKeep(v) {
    kept = v;
    const key = v ? 'keepOpenOn' : 'keepOpen';
    keep.setAttribute('aria-pressed', String(v));
    keep.dataset.i18nTitle = key;
    keep.title = t(key);
    // 读屏:名字固定是“让侧边栏一直开着”,按没按下由 aria-pressed 说;只有鼠标提示(title)换成“改回移开就收起”
    keep.setAttribute('aria-label', t('keepOpen'));
  }
  paintKeep(false);
  keep.addEventListener('click', () => tell({ pin: true }));
  // 换语言:提示文字跟着换(这个监听比 events.js 里换语言的那个后挂,那边已经换好了)
  chrome.storage.onChanged.addListener((c, area) => area === 'local' && c.lang && paintKeep(kept));
  watchVisibility((n) => tell({ sized: n }));
  tell({ ready: true });
  // 鼠标移进来了、这里却算看不见:请外面把宿主重新放到顶层最上面(网页开着的 popover 的 ::backdrop 会让这里一直算被盖住)。
  // 看得见时不说:放回顶层要先拿下来,刚好碰上按下鼠标的话这一下点击会丢。
  // 只在移进来时说,不在看得见变看不见时说:那样网页在 closed shadow root 里一闪一闪的盖子(它的开关事件这里听不到)
  // 每次都会把这一条重新顶上来、又露出来,放行的点击反而变多(实测 12 次变 37 次)
  document.documentElement.addEventListener('pointerenter', () => !visible && tell({ enter: true }));
  const typing = () => !!document.activeElement?.closest?.('input, textarea, [contenteditable]');
  const report = () => {
    const busy = down || !$('#menu').hidden || !!$('#dlg').open || !!dragging || typing();
    if (busy !== last) tell({ busy: (last = busy) });
  };
  addEventListener('pointerdown', () => ((down = true), tell({ press: true }), report()), true);
  addEventListener('pointerup', () => ((down = false), report()), true);
  addEventListener('pointercancel', () => ((down = false), report()), true);
  addEventListener('focusin', report);
  addEventListener('focusout', () => setTimeout(report));
  new MutationObserver(report).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['hidden', 'open', 'class'] });
  report();
  // Esc:先让这里的处理(关菜单、退出搜索、取消拖拽和重命名)用掉;这里没有可以退出的东西时才让外面收回那一条。
  // 按键时先记下按之前的样子(处理完菜单已经关了、搜索框已经收了,看不出来这一下是被用掉的)
  let before = null;
  addEventListener('keydown', (e) => e.key === 'Escape' && (before = escapable()), true);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || before) return;
    tell({ esc: true });
  });
  function escapable() {
    return !$('#menu').hidden || !!$('#dlg').open || !!dragging || typing() || document.body.classList.contains('searching') || !!document.querySelector('.kb-focus, .row.selected');
  }

  // 往返缓存
  window.addEventListener('pageshow', async (e) => {
    if (!e.persisted) return;
    const [stored, all, tabsNow] = await Promise.all([chrome.storage.local.get('state'), chrome.storage.session.get(null), chrome.tabs.query({ windowId })]);
    setState(stored.state);
    normalize();
    for (const [k, v] of Object.entries(all)) applySession(k, v);
    tops = { ...(all[key]?.tops ?? {}) };
    await refreshTabs(tabsNow);
    render();
    applyNow();
  });
}
