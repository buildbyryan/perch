// 网页左边的悬浮条:网页里这一半(content script,manifest 里对所有网页注册,document_start;刚装上、更新、重新启用时
// 后台再补注入到已经开着的网页,见 src/inpagehost.js)。iframe 里那一半是 src/inpage.js,后台那一半是 src/inpagehost.js。
// 平时收起,网页占满整个宽度、布局完全不改;鼠标移到窗口最左边缘停 60 毫秒,那一条从左边滑出来盖在网页上(180 毫秒),
// 鼠标离开后稍等滑回去。
// “一直开着”是一个对所有网页、所有窗口都生效的开关(和 Arc 一样),存在 chrome.storage.local 的 stripKeepOpen 里
// (网页碰不到;重启 Chrome 后照旧)。打开时每个标签页切过来、新打开、全屏退出时都直接显示着,鼠标离开、点网页、按 Esc 都不收回。
// 切换它:那一条顶上的按钮(开着时才点得到),工具栏图标(或用户自己在 chrome://extensions/shortcuts 给它设的快捷键)。
// 点图标:这一页上正一直开着就关掉开关并收回,其余情况(收着、鼠标停左边滑出来的)打开开关并滑出。
// 改开关的只有这一页的这份脚本(用户在这一页上点的),别的标签页里的那几份收到存储变化照着办;后台的标签页只记下,切过来时再照着办。
// 欢迎页上“滑出来看看”的按钮不动开关:只在欢迎页上滑出并停住,按 Esc、点网页收回(held)。
// 坏掉的那一条永远不给用户看。总规则:iframe 里那一份握手通过、报到(ready)以后才可以显示,连底色也不露;
// 它一重新载入就立刻收起、等它再报到(出错页、沙箱网页里没有脚本的静态页、后台慢时的空面板都因此不会露出来,不用认是哪种原因)。
// 报到以后才坏的(扩展的进程崩了,没有任何事件)靠问:滑出前和开着期间问它一句(ping),没回就收起、重建(见 requestOpen、watchOpen)。
// 坏了就按预算重建,重建不了就整块不放(见 broken)。
// chrome.storage.local 的 testNoStrip 是 true 时什么都不放(只给测试用,界面上没有入口,见 src/inpagehost.js)。
(() => {
  if (window.top !== window) return;
  // 扩展停用、卸载、重新加载、升级后,这份脚本就失效了(chrome.runtime.id 没了),但它挂的监听还在跑。
  // 所以每个入口(鼠标、键盘、切标签页、收消息、存储变化、定时器、观察器)第一件事都是查 alive(),失效就把自己整个拆掉(见 live)。
  // 重新加载、升级、换了编号以后补注入进来的新脚本在另一个隔离环境里,看不到这里的 window.__perchStrip(实测);
  // 旧的那份是在新宿主插进 <html> 时由自己的 MutationObserver 发现失效、自己拆掉的。__perchStrip 只在同一次加载里重复注入时有用
  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  const prev = window.__perchStrip;
  if (prev?.alive()) return;
  prev?.dispose();

  const W = 165;
  const GAP = 8; // 离窗口边缘的留白
  const EDGE = 4; // 触发带:离左边缘几像素以内
  const DWELL = 60; // 在触发带里停多久才滑出(毫秒),免得点网页左边缘的东西、鼠标掠过时误触发;120 时出来偏慢,所以用 60
  // 鼠标离开那一条以后什么时候收回,照 Arc 的实际表现:侧边栏滑出来以后,
  // 它右边缘往外一段距离以内都算在侧边栏上;鼠标在这块里面就一直开着,
  // 一出这块马上收(没有计时)。所以慢慢移出、在旁边停着都不收,移远了或者甩出去就收。
  // 这里:网页收到的鼠标位置在那一条右边缘往右 LEAVE_MARGIN 以内不收,超出马上收(见 judge)
  const LEAVE_MARGIN = 75;
  // 网页拿不到鼠标位置时(鼠标移出了网页、进了网页自己的 iframe)只能按时间猜:离开那一刻起等这么久收回,
  // 之后在网页上怎么动都不往后推(见 scheduleHide);网页重新收到鼠标位置时改由位置决定(见 judge)。
  // 原来所有离开都走这个计时(先是 350 而且每动一下重新计时,后来改成 150 不重新计时)
  const LEAVE_DELAY = 150;
  const SLIDE = 180; // 滑出的动画
  // 收回的动画:弹簧(阻尼比 0.9、响应时间 0.3 秒;用弹簧收侧边栏这一点和 Arc 一样,参数是比较几档以后自己挑的),从静止起步、先快后慢,约 0.14 秒离开屏幕。
  // 以前用先慢后快的 cubic-bezier(.4,0,1,1) 160 毫秒,最后一下最快;改成边移边收以后,在 100 赫兹屏上看得到收回有拖影。
  // 比较了四档(原来那条和三档弹簧),挑了这一档。曲线是这个弹簧每隔 1/24 的时间取一个点,转成 CSS 的 linear()
  const SLIDE_OUT = 285;
  const EASE_OUT = 'linear(0, 0.0267, 0.092, 0.1788, 0.275, 0.3724, 0.4659, 0.5521, 0.6294, 0.6972, 0.7555, 0.805, 0.8462, 0.8802, 0.9079, 0.9301, 0.9478, 0.9617, 0.9725, 0.9808, 0.987, 0.9916, 0.995, 0.9974, 1)';
  // iframe 的来源:content script 里 chrome.runtime.getURL 给的是每次启动都会变的地址(manifest 里 use_dynamic_url),
  // iframe 载入后自己的来源还是固定的扩展编号
  const ORIGIN = `chrome-extension://${chrome.runtime.id}`;
  // 消息名和 src/protocol.js 的 MSG 一致(content script 不能用模块)
  const TOKEN = 'stripToken';
  const TOGGLE = 'stripToggle';
  const ZOOM = 'stripZoom';
  const BLOCKED = 'stripBlocked';
  const FRAME_ERROR = 'stripFrameError';
  const KEEP = 'stripKeepOpen'; // chrome.storage.local:“一直开着”的开关(true / 没有或 false)

  // ---------- 判断 iframe 能不能用、能不能重建(纯函数;test/strip.test.js 直接取这一段测,不要在这段里用外面的变量) ----------
  const FRESH = 1000; // 要滑出时,iframe 得在这么久以内、而且在最近一次问它之后回过话(报到、回 ping、报忙闲),才算活着
  const PING_WAIT = 1500; // 要滑出时问了它这么久还没回:当它坏了(崩溃、出错页、被网页导航走都回不了)
  const INTENT = 1000; // 点图标、按快捷键:这么久内 iframe 好了就滑出,过了就算了(鼠标停左边缘的,看鼠标还在不在)
  const INTENT_CARRY = 3000; // 在别的标签页的那一条里点过来的:新网页里的 iframe 要先载入、握手,多等一会儿(切走了照样作废)
  const CHECK_EVERY = 2000; // 开着期间每隔这么久查一次扩展还在不在、问 iframe 一句;上一句到现在还没回就收起、重建
  const REBUILD_MAX = 3; // 一分钟里最多自动重建几次,用完就暂停,等用户下次主动触发(鼠标停左边、点图标、快捷键)再给一次机会
  const REBUILD_WINDOW = 60000;
  const REBUILD_GAP = 1000; // 两次重建至少隔这么久
  const LOAD_MAX = 6; // 一分钟里 iframe 载入超过这么多次(网页反复挪宿主、反复重新载入它):暂停
  // iframe 现在算不算活着:报过到,最近一次问它(asked)是在 1 秒以内,而且那之后它回过话。
  // 只看“1 秒内回过话”不够:回完话马上崩了,1 秒内滑出就会露出崩溃的哭脸;所以每次要滑出都先问一句,等它回
  const healthyAt = (ready, heard, asked, now) => !!ready && heard >= asked && now - asked < FRESH;
  // 用户要滑出的意思还在不在:鼠标停左边缘触发的看鼠标还在不在左边缘;其余的看有没有过期
  const intentAlive = (want, now, atEdge) => !!want && (want.hover ? !!atEdge : now < want.until);
  // 现在能不能自动重建:recent 是最近一分钟内重建的时间;能的话还要等 wait 毫秒(离上一次不足 1 秒)
  const rebuildPlan = (list, now) => {
    const recent = list.filter((t) => now - t < REBUILD_WINDOW);
    if (recent.length >= REBUILD_MAX) return { ok: false, wait: 0, recent };
    return { ok: true, wait: recent.length ? Math.max(0, recent.at(-1) + REBUILD_GAP - now) : 0, recent };
  };
  // ---------- 纯函数到此为止 ----------

  let host = null;
  let shadow = null;
  let wrap = null; // shadow root 里包着底色和 iframe 的那一层:滑出、收回、全屏隐藏都是切它的 class(网页改不到)
  let frame = null;
  let ready = false; // iframe 里那一份握手通过、报过到了
  let heard = -Infinity; // 最后一次收到 iframe 消息的时间(performance.now)
  let asked = -Infinity; // 最近一次问 iframe(ping)的时间;报到也算一次一问一答
  let pingN = 0;
  let pingAt = 0; // 还没回的那次严格询问是什么时候发的(0 = 没有)
  let pingTimer = null;
  let checkTimer = null;
  let readyTimer = null;
  let rebuildTimer = null;
  let loads = []; // iframe 最近一分钟载入的时间
  let rebuilds = []; // 最近一分钟自动重建的时间
  let paused = false; // 重建预算用完了:不放 iframe,等用户下次主动触发
  let blocked = false; // 这一页放不进去(建宿主失败:SVG、XML 之类不是普通网页的文档):整块不放,图标灰掉
  let posted = false; // 当前这个 iframe 已经拿到令牌(后台回话了),之后没报到就是 iframe 自己的问题(出错页、沙箱、网站不让嵌)
  let noReady = 0; // 连着几个 iframe 拿到令牌却没报到;暂停时有这种情况就让后台把图标灰掉、写上原因
  let told = false; // 已经让后台把图标灰掉了(之后报到了要说一声,让它亮回来)
  let cred = false; // 给 iframe 加 credentialless:只在普通的 iframe 被网站的响应头(COEP)拦下以后、重建时才加
  let checkPing = 0; // 开着期间上一次询问是什么时候发的
  // 要滑出、但 iframe 还没证明自己活着:{ hover, instant, auto, hold, until }。auto:一直开着自己要滑出的,不过期(until 是 Infinity),
  // 开关关了、切走了就作废;hold:欢迎页按钮要的
  let want = null;
  let atEdge = false; // 鼠标现在在左边缘的触发带里
  let port = null;
  let open = false;
  let pinned = false; // “一直开着”的开关现在是不是开着(存储里 stripKeepOpen 的副本,见 keep、applyKeep):开着时鼠标离开、点网页、按 Esc 都不收回
  let held = false; // 这一次是欢迎页按钮滑出来的:鼠标离开不收回,按 Esc、点网页收回;一收回就作废
  const stays = () => pinned || held; // 鼠标离开不收回
  let inside = false; // 鼠标在那一条上
  let lastX = null; // 开着时网页最后一次收到的鼠标横坐标(在那一条外面时);鼠标移出网页、进了网页的 iframe 就作废(null)
  // 网页里装别的文档的元素:鼠标移进去以后网页收不到鼠标移动
  const isFrame = (el) => /^(IFRAME|FRAME|OBJECT|EMBED|FENCEDFRAME)$/.test(el?.tagName || '');
  // 鼠标进的是不是网页里装别的文档的元素。网页把 iframe 放进自己的 shadow root(开着、关着都一样)时,事件冒到 window 上,
  // 目标被换成 shadow 的宿主,认不出是 iframe;要钻进 shadow root 用 elementFromPoint 找到真正的元素
  // (不钻进去的话鼠标进了这种 iframe 侧边栏一直不收,网页闪盖子骗点击的机会也跟着变多)。
  // openOrClosedShadowRoot 只对 HTMLElement 调(SVG 元素上会抛错);自己的宿主不算
  const deep = (el, x, y) => {
    for (let i = 0; el && i < 32; i++) {
      const r = el instanceof HTMLElement ? chrome.dom?.openOrClosedShadowRoot?.(el) : null;
      const n = r?.elementFromPoint(x, y);
      if (!n || n === el) break;
      el = n;
    }
    return el;
  };
  const frameAt = (el, x, y) => !!el && el !== host && isFrame(deep(el, x, y));
  let busy = false; // 那一条里正按着鼠标、拖拽、菜单或对话框开着、在输入框里打字
  let dwellTimer = null;
  let hideTimer = null;
  let carry = null; // 在别的标签页的那一条里点过:{ until },切过来的这个标签页直接显示着
  let lastFocus = null; // 网页里最后拿着键盘焦点的元素:收回时还给它
  let shows = []; // 最近十秒里把宿主放进顶层的时间(见 promote)
  let flat = false; // 网页反复把宿主从顶层拿下来:这一页上不再放进顶层,退回普通的 fixed
  let zoom = 1; // 浏览器给这个标签页的网页缩放(1 = 100%)。那一条用 CSS zoom 抵消它,鼠标判定的距离也按它换算(见 applyZoom)
  let zoomStyle = null; // shadow root 里单独放 zoom 的那个 style 元素
  let disposed = false;
  let coveredClicks = 0; // 一直开着时点到盖在那一条上的东西、请 iframe 重新等的次数(只给测试看,见 state)
  const px = (n) => n / zoom; // 屏幕上 n 点换成网页的 CSS 像素(鼠标位置是网页的 CSS 像素)

  // 包一层:扩展已经失效就拆掉自己,不再做任何事
  const live =
    (fn) =>
    (...a) => {
      if (disposed) return;
      if (!alive()) return dispose();
      return fn(...a);
    };
  const later = (fn, ms) => setTimeout(live(fn), ms);
  const cleanups = [];
  const on = (target, type, fn, opts) => {
    const g = live(fn);
    target.addEventListener(type, g, opts);
    cleanups.push(() => target.removeEventListener(type, g, opts));
  };

  function build(bg) {
    if (blocked || disposed) return;
    // 建宿主整段包起来:SVG、XML 之类不是普通网页的文档里 attachShadow、popover 可能半路失败。失败就当这一页放不进去:
    // 清掉建了一半的东西,让后台把图标灰掉
    try {
      buildHost(bg);
    } catch {
      return block();
    }
  }
  function buildHost(bg) {
    // 宿主用普通的 div,而且上面不放任何会改外观的属性:自定义元素名会被网页抢先注册,经 ElementInternals 拿到 closed shadow root;
    // 开合状态放在宿主属性上,网页能自己加属性让它一直开着。这些都放进 shadow root 里
    host = document.createElement('div');
    // 放进浏览器的顶层(popover):网页给 html 加的滤镜、透明度、缩放管不到顶层里的东西。Dark Reader 的 Filter 模式、
    // 网站自己整页变灰,都是给 html 加滤镜,不放进顶层的话那一条会被一起反色,而且防点击劫持的可见性检查一直判它看不见、点不动
    host.setAttribute('popover', 'manual');
    const root = host.attachShadow({ mode: 'closed' });
    // :host 的 all: initial !important 把浏览器给 [popover] 的默认样式(inset、margin、border、padding、底色、overflow、fit-content 宽高)全部清掉;
    // 顶层元素自带的 ::backdrop 也不画(它铺满整个窗口,会挡住网页自己的可见性检查)
    root.innerHTML = `<style>
      :host { all: initial !important; position: fixed !important; z-index: 2147483647 !important; display: block !important;
        color-scheme: light dark !important; box-sizing: border-box !important; contain: layout style size !important;
        top: ${GAP}px !important; left: ${GAP}px !important; bottom: ${GAP}px !important; width: ${W}px !important; height: auto !important;
        pointer-events: none !important; overflow: visible !important; }
      :host::backdrop { display: none !important; }
      .w { position: absolute; inset: 0; border-radius: 12px; overflow: hidden; pointer-events: auto;
        /* 最外一圈发丝线:亮色是淡黑;暗色换成淡白,深色、近黑的网页上阴影看不出来,靠它分出边界 */
        box-shadow: 0 0 0 0.5px light-dark(rgba(0,0,0,.14), rgba(255,255,255,.20)), 0 12px 40px rgba(0,0,0,.22), 0 2px 8px rgba(0,0,0,.10);
        transform: translateX(calc(-100% - ${GAP * 2 + 24}px)); visibility: hidden;
        will-change: transform; /* 单独一个合成层,动画时只挪这一层 */
        transition: transform ${SLIDE_OUT}ms ${EASE_OUT}, visibility 0s linear ${SLIDE_OUT}ms; }
      .w.open { transform: none; visibility: visible; transition: transform ${SLIDE}ms cubic-bezier(.2,.8,.2,1), visibility 0s; }
      .w.instant { transition: none; }
      .w.fs { display: none; }
      .bg { position: absolute; inset: 0; background: var(--perch-bg, light-dark(#e6e8f8, #1c1d24)); }
      iframe { position: absolute; inset: 0; border: 0; width: 100%; height: 100%; display: block; background: transparent; color-scheme: auto; }
    </style><style></style><div class="w"><div class="bg"></div></div>`;
    zoomStyle = root.querySelectorAll('style')[1];
    ownZoom = 1;
    wrap = root.querySelector('.w');
    if (bg) wrap.style.setProperty('--perch-bg', bg);
    shadow = root;
    // 里面那份侧边栏(iframe)等这个标签页第一次被看到时才放:后台打开的标签页(比如一下子开了一串链接)不用每个都载入一份
    if (!document.hidden) addFrame();
    wrap.addEventListener(
      'mouseenter',
      live(() => {
        inside = true;
        cancelHide();
      })
    );
    wrap.addEventListener(
      'mouseleave',
      live((e) => {
        // 只认先进来过的离开:切标签页的瞬间 Chrome 会补发一次离开,那时鼠标其实还在那一条上
        if (!inside) return;
        inside = false;
        // 鼠标停在最左边缘不动时,滑出来的那一条从鼠标底下扫过去(进来一次),停稳后鼠标落在它左边 8 像素的空隙里(又离开一次):
        // 这不算离开,不收回。但离开以后鼠标不在网页上了(relatedTarget 为空:比如窗口左边开着 Chrome 的竖排标签页,鼠标进了那里),照常收回
        if (e.clientX <= px(GAP) && e.relatedTarget) return;
        if (!open || stays()) return;
        // 离开以后落在网页上:按位置决定(照 Arc,见 judge;之后网页上的鼠标移动接着判断)。
        // 落在网页外面、或直接进了网页自己的 iframe:网页之后拿不到鼠标位置,按离开延时收回
        // 记下离开时的位置:那一条里正按着鼠标拖到网页上松开时,busy 结束要按它判断(见 fromFrame 的 busy)
        const to = e.relatedTarget;
        const lost = !to || frameAt(to, e.clientX, e.clientY);
        lastX = lost ? null : e.clientX;
        if (lost) scheduleHide();
        else judge(e.clientX);
      })
    );
    // 网页把它从顶层拿下来(hidePopover、togglePopover、改掉 popover 属性):放回去
    host.addEventListener(
      'toggle',
      live((e) => e.newState === 'closed' && promote())
    );
    attrWatch.observe(host, { attributes: true, attributeFilter: ['popover'] });
    sizeWatch.observe(host, { box: 'device-pixel-content-box' });
    applyFullscreen();
    place();
  }

  // 放进顶层(已经在就不动)。网页反复拿下来(十秒里放了 6 次以上),或者这个文档不让放:退回普通的 fixed(就是放进顶层以前的样子),
  // 不跟网页来回抢。拿下来到放回去之间、以及退回以后,那一条是普通的 fixed 元素,防点击劫持的可见性检查照样管着。
  // 网站的模态对话框开着(或在全屏)时先不放:后放进顶层的在上面,会压在对话框上(而且对话框开着时它点不动);等下次滑出时再放
  const attrWatch = new MutationObserver(live(() => promote()));
  function promote() {
    if (!host || flat || !host.isConnected) return;
    if (host.getAttribute('popover') === 'manual' && host.matches(':popover-open')) return;
    if (document.querySelector(':modal')) return;
    const now = Date.now();
    shows = shows.filter((t) => now - t < 10000);
    shows.push(now);
    if (shows.length > 6) return unpromote();
    try {
      if (host.getAttribute('popover') !== 'manual') host.setAttribute('popover', 'manual');
      host.showPopover();
      applyZoom();
    } catch {
      unpromote();
    }
  }
  // 把自己重新放到顶层最上面:网页后开的 popover(哪怕在屏幕另一角、和那一条不重叠)自带一个看不见、铺满窗口的 ::backdrop,
  // 压在上面时可见性检查一直判成被盖住,那一条点不动。先拿下来再放回去(同一段脚本里,中间不会画出来),不计入上面的 6 次。
  // 模态对话框开着、或那一条里正在操作(打字、拖拽、菜单开着)时不动,免得打断。
  // 网站自己开着的 popover 和那一条重叠(比如左边的下拉菜单)、或者它的 ::backdrop 画了东西(网站故意铺的遮罩)时也不动:
  // 照旧让网站的在上面(那会儿那一条点不动,和以前一样)。只挪开看不见的 ::backdrop
  // 滑出时、网页开了 popover 时、iframe 里说鼠标移进来了却算看不见时调用。一秒最多 10 次,免得和网页来回抢
  let raises = [];
  function reraise() {
    if (!host || flat || busy || !host.isConnected || document.querySelector(':modal')) return;
    const t = performance.now();
    raises = raises.filter((x) => t - x < 1000);
    if (raises.length >= 10) return;
    raises.push(t);
    if (!host.matches(':popover-open')) return promote();
    const me = host.getBoundingClientRect();
    for (const p of document.querySelectorAll(':popover-open')) {
      if (p === host) continue;
      const r = p.getBoundingClientRect();
      if (r.width && r.height && r.left < me.right && r.right > me.left && r.top < me.bottom && r.bottom > me.top) return;
      if (drawnBackdrop(p)) return;
    }
    try {
      host.hidePopover();
      host.showPopover();
    } catch {}
  }
  // 这个顶层元素的 ::backdrop 画了东西吗(底色、背景图、滤镜、阴影、混合)
  function drawnBackdrop(el) {
    const b = getComputedStyle(el, '::backdrop');
    if (b.display === 'none') return false;
    const a = b.backgroundColor.match(/[\d.]+/g);
    const color = b.backgroundColor !== 'transparent' && !(a && a.length === 4 && +a[3] === 0);
    return color || b.backgroundImage !== 'none' || b.backdropFilter !== 'none' || b.filter !== 'none' || b.boxShadow !== 'none' || b.mixBlendMode !== 'normal';
  }
  function unpromote() {
    flat = true;
    attrWatch.disconnect();
    host?.removeAttribute('popover');
    applyZoom();
  }

  // ---------- 网页缩放 ----------
  // 那一条画在网页里,本来会跟着网页缩放一起变大变小;Arc 的侧边栏是浏览器自己的界面,不跟着变。宿主上加 CSS zoom 抵消:
  // 1 / (浏览器缩放 × 网站自己给 html 加的 zoom),里面的 iframe 也跟着(Chrome 128 起 zoom 作用到 iframe 里的内容)。
  // 不用 transform: scale 缩:缩小的 transform 会被防点击劫持的可见性检查判成看不见。
  // 放在 shadow root 里单独一个 style 里改(:host 的 all: initial !important 会盖掉宿主的行内样式)
  // 网站给 html 加的 zoom 传不传到宿主上,不同版本的 Chrome 不一样(顶层里的元素有的版本不继承):不直接读 html 的,
  // 读宿主实际的累计 zoom 再除掉自己加的那一份,就是从上面传下来的
  let ownZoom = 1;
  function applyZoom() {
    if (!zoomStyle || !host) return;
    const inherited = host.isConnected ? (host.currentCSSZoom || ownZoom) / ownZoom : document.documentElement?.currentCSSZoom || 1;
    const z = 1 / (zoom * inherited);
    if (Math.abs(z - ownZoom) < 1e-6) return;
    ownZoom = z;
    zoomStyle.textContent = z === 1 ? '' : `:host { zoom: ${z} !important; }`;
  }
  function setZoom(v) {
    if (!(v > 0) || v === zoom) return applyZoom();
    zoom = v;
    applyZoom();
  }
  // 向后台要这个标签页现在的缩放。启动时一定要问:切到缩放不同的网站时,后台转来的缩放变化可能在这份脚本起来之前就发过了。
  // 这条消息会送到扩展的每个页面(别的标签页里的每一份 iframe 也收到),所以同一时间最多一个没回来的;
  // 等回话期间又要问的,回来后再问一次(只问一次);离上次问不到 100 毫秒的,等满 100 毫秒再问
  let asking = false;
  let askAgain = false;
  let askTimer = null;
  let lastAsk = -Infinity;
  const askZoom = () => {
    if (asking || askTimer) return void (askAgain = true);
    const wait = lastAsk + 100 - performance.now();
    if (wait > 0) return void (askTimer = later(() => ((askTimer = null), askZoom()), wait));
    asking = true;
    askAgain = false;
    lastAsk = performance.now();
    chrome.runtime
      .sendMessage({ [ZOOM]: true })
      .then(live(setZoom), () => {})
      .finally(() => {
        asking = false;
        if (askAgain && !disposed) (askAgain = false), askZoom();
      });
  };
  askZoom();
  // 兜底:窗口大小或屏幕倍数变了(网页缩放也会让它们变)再问一次;网站改了 html 上的样式(可能带 zoom)重新算。
  // 只认浏览器发的 resize:网页自己 dispatchEvent 的假 resize 不算(不然网页能用它刷爆后台)
  on(window, 'resize', (e) => e.isTrusted && askZoom());
  let dprQuery = null;
  const watchDpr = () => {
    dprQuery?.removeEventListener('change', onDpr);
    dprQuery = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    dprQuery.addEventListener('change', onDpr);
  };
  const onDpr = live(() => (askZoom(), watchDpr()));
  watchDpr();
  cleanups.push(() => dprQuery?.removeEventListener('change', onDpr));
  const htmlZoomWatch = new MutationObserver(live(() => applyZoom()));
  // 宿主在屏幕上的实际大小变了就重新算:网站插样式表、用 CSS 动画改 html 的 zoom,上面的属性监听看不到。
  // 量设备像素(device-pixel-content-box):zoom 不改宿主自己的 CSS 宽度,只改它在屏幕上的大小。
  // 下一帧再改,不在回调里直接改(改了大小又会触发一次,浏览器会在网页的 window 上报 ResizeObserver loop 错误)
  const sizeWatch = new ResizeObserver(live(() => requestAnimationFrame(live(applyZoom))));
  const watchHtmlZoom = () => document.documentElement && htmlZoomWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });

  // ---------- iframe:建、拆、重建 ----------
  function addFrame() {
    if (!host || frame || paused || blocked) return;
    frame = document.createElement('iframe');
    // 网站带 COEP 时普通的 iframe 被拦成出错页:无凭据 iframe 不要求被嵌的页面配合 COEP(见 onFrameError)
    if (cred) frame.credentialless = true;
    frame.src = chrome.runtime.getURL('sidepanel.html');
    frame.allow = 'clipboard-write';
    frame.addEventListener('load', live(onFrameLoad));
    wrap.append(frame);
  }
  // 拿掉 iframe 和它的通道。宿主留着(收起、看不见),之后重建或等用户再触发时再放
  function dropFrame() {
    clearTimeout(readyTimer);
    clearTimeout(pingTimer);
    clearInterval(checkTimer);
    frame?.remove();
    frame = null;
    try {
      port?.close();
    } catch {}
    port = null;
    ready = false;
    posted = false;
    heard = -Infinity;
    asked = -Infinity;
    pingAt = 0;
    checkPing = 0;
  }
  // iframe 坏了(问了不回、报到超时、载入出错):收起(不给用户看坏面板),拿掉,按预算重建
  function broken() {
    if (!host) return;
    if (open) close(true);
    if (posted && !ready) noReady++;
    dropFrame();
    scheduleRebuild(false);
  }
  // force:用户主动触发时再给一次机会,不看预算
  function scheduleRebuild(force) {
    clearTimeout(rebuildTimer);
    const plan = rebuildPlan(rebuilds, Date.now());
    rebuilds = plan.recent;
    if (!plan.ok && !force) return pause();
    rebuildTimer = later(
      () => {
        rebuildTimer = null;
        rebuilds.push(Date.now());
        // 看不见的标签页先不建,等切过来时再建(见 visibilitychange)
        if (!document.hidden) addFrame();
      },
      force ? 0 : plan.wait
    );
  }
  // 自动重建用完了(或者 iframe 一分钟里被重新载入太多次):不放 iframe,等用户下次主动触发
  // iframe 拿到令牌却一直没报到(出错页、沙箱网页、网站不让嵌入扩展页面)时,让后台把图标灰掉、写上“这个网站不允许嵌入”;
  // 被网页反复重新载入、或后台一直没回令牌(后台慢)暂停的,不灰
  function pause(count = true) {
    if (open) close(true);
    if (count && posted && !ready) noReady++;
    dropFrame();
    clearTimeout(rebuildTimer);
    paused = true;
    want = null;
    if (noReady && !told) tell('embed');
  }
  // 后台看到这个标签页里本扩展的 sidepanel.html 载入出错(webNavigation.onErrorOccurred):不用干等 8 秒报到超时,马上按预算重建。
  // 地址每次启动才变,同一页里所有 iframe 的地址一样:被拿掉的旧 iframe 的出错(ERR_ABORTED)不算,已经报到的不算
  function onFrameError({ url, error } = {}) {
    if (!frame || ready || url !== frame.src || error === 'net::ERR_ABORTED') return;
    // 被网站的响应头拦下(COEP):换成无凭据 iframe 马上再试一次(不算重建次数);无凭据的也被拦,就照常按预算重建、最后暂停
    if (error === 'net::ERR_BLOCKED_BY_RESPONSE' && !cred) {
      cred = true;
      dropFrame();
      if (!document.hidden && !rebuildTimer) addFrame();
      return;
    }
    if (!posted) noReady++;
    broken();
  }
  // 这一页放不进去(建宿主失败):清掉建了一半的东西,告诉后台把图标灰掉
  function block() {
    blocked = true;
    want = null;
    try {
      teardown();
    } catch {}
    host?.remove();
    host = shadow = wrap = null;
    tell('page');
  }
  // 告诉后台:why 是 'embed'(网站不让嵌)、'page'(这一页放不进去),图标灰掉;false:又能用了,图标亮回来
  function tell(why) {
    told = !!why;
    chrome.runtime.sendMessage({ [BLOCKED]: why }).catch(() => {});
  }
  // 整个拆掉(测试开关 testNoStrip 打开、这一页放不进去)
  function teardown() {
    if (!host) return;
    if (wrap) setOpen(false, true);
    attrWatch.disconnect();
    sizeWatch.disconnect();
    dropFrame();
    clearTimeout(rebuildTimer);
    host.remove();
    host = shadow = wrap = null;
  }

  // 放在 <html> 的最后;网页把它挪走了(整页重写 body 之类)就放回去,再放进顶层(挪动会把它从顶层拿下来)
  function place() {
    if (disposed) return;
    if (!alive()) return dispose();
    const html = document.documentElement;
    if (host && html && host.parentNode !== html) html.append(host);
    promote();
    applyZoom();
  }

  // ---------- 握手 ----------
  // iframe 每次载入完,这边向后台要一个绑定这个标签页的一次性令牌,连同一条专用通道(MessageChannel)的一端,
  // 只发给这个 iframe、只发给本扩展的来源(iframe 被导航到别处、是出错页时浏览器直接丢掉这条消息);之后和它的来往只走这条通道,网页伪造不了。
  // iframe 那边不往外发任何消息。
  // 载入后 8 秒内没在通道上报到:当它坏了,重建(见 broken)。一分钟里载入超过 6 次:暂停(见 pause)
  // 总规则:iframe 一重新载入(网页挪了宿主、标签页拖到别的窗口、被导航走、出错页)就立刻收起,等它再报到
  async function onFrameLoad() {
    if (open) close(true);
    const now = Date.now();
    loads = loads.filter((t) => now - t < 60000);
    loads.push(now);
    if (loads.length > LOAD_MAX) return pause(false);
    const target = frame;
    ready = false;
    posted = false;
    heard = -Infinity;
    asked = -Infinity;
    pingAt = 0;
    clearTimeout(readyTimer);
    readyTimer = later(() => !ready && frame === target && broken(), 8000);
    const token = await chrome.runtime.sendMessage({ [TOKEN]: true }).catch(() => null);
    if (typeof token !== 'string' || frame !== target || disposed) return;
    const ch = new MessageChannel();
    try {
      port?.close();
    } catch {}
    port = ch.port1;
    port.onmessage = live((m) => frame === target && fromFrame(m.data));
    target.contentWindow.postMessage({ perch: 'token', token }, ORIGIN, [ch.port2]);
    posted = true;
  }
  // 告诉 iframe 里那一份现在是不是开着(开着时它才接受鼠标和键盘)、是不是一直开着(它顶上那个按钮照这个画)
  const grant = () => ready && port?.postMessage({ open, pinned });

  // 问 iframe 一句(走握手时建的专用通道,它回 pong)。strict:这么久(PING_WAIT)不回就当它坏了;开着期间的定时询问不 strict(见 watchOpen)
  function ping(strict) {
    if (!port || !ready) return;
    asked = performance.now();
    port.postMessage({ ping: ++pingN });
    if (!strict || pingAt) return;
    pingAt = performance.now();
    clearTimeout(pingTimer);
    pingTimer = later(() => pingAt && broken(), PING_WAIT);
  }
  const healthy = () => healthyAt(ready && !!port, heard, asked, performance.now());

  // iframe 里那一份说:报到、回 ping、正在操作(不要收回)、点了一下(可能要切标签页)、Esc 没被里面用掉(收回)、点了顶上的“一直开着”按钮(切换 pinned)
  function fromFrame(m) {
    if (!m || typeof m !== 'object') return;
    // 回了任何话都说明它活着
    heard = performance.now();
    pingAt = 0;
    clearTimeout(pingTimer);
    if (m.ready) {
      ready = true;
      asked = heard;
      noReady = 0;
      clearTimeout(readyTimer);
      grant();
      if (told) tell(false);
    }
    if ('busy' in m) {
      const was = busy;
      busy = !!m.busy;
      // 只在操作刚结束时(比如菜单刚关上)才考虑收回;刚加载完报一次空闲,不算。
      // 网页知道鼠标最后在哪(lastX)就按位置决定(照 Arc,见 judge),不知道就按离开延时
      if (was && !busy && open && !inside && !stays()) lastX == null ? scheduleHide() : judge(lastX);
    }
    // 在那一条里按下了鼠标:鼠标一定在那一条上(见下面 m.pin 讲的 inside)。不再带 pinned:开关是全局的,
    // 以前带着的是按下那一刻的旧值,按下“一直开着”后马上新开的标签页拿到的是切换前的
    if (m.press) (inside = true), chrome.storage.local.set({ floatCarry: { at: Date.now() } }).catch(() => {});
    // 里面没用掉的 Esc:收回;一直开着时不收
    if (m.esc && open && !pinned) close();
    // 那一条顶上的“一直开着”按钮点了一下:切换开关(只在开着时认)。点得到按钮,鼠标一定在那一条上:记成 inside,
    // 关掉时不在这里收,等鼠标移出去(宿主的 mouseleave)再按离开延时收回。
    // 要自己记:鼠标从网页移进跨进程的 iframe 时,网页这边收不到宿主的 mouseover / mouseenter,一直开着期间移出再移回,
    // inside 会一直是 false(实测过);这样移进来的,移出去时也收不到宿主的 mouseleave,
    // 所以网页上的 mousemove 落在那一条右边时把 inside 改回 false(见 mousemove)
    if (m.pin && open) {
      keep(!pinned);
      inside = true;
      cancelHide();
    }
    // 鼠标移进了那一条,而那一条现在算看不见
    if (m.enter && open) reraise();
    // 那一条的大小或屏幕倍数变了:等网页把下一帧画完再回一声(原样带回编号),那边收到才记下新大小(见 src/inpage.js 的 watchVisibility)。
    // requestAnimationFrame 里再排一个任务:这一帧的排版、ResizeObserver 回调、画出都在当前这一轮里做完,排的任务在那之后才跑,
    // 网页在同一帧里卡住只会让回话更晚。回话跑在网页的主线程上:网页卡住、晚一点才把新画面显示出来时,回话跟着晚到
    if (typeof m.sized === 'number') {
      const n = m.sized;
      requestAnimationFrame(live(() => later(() => port?.postMessage({ sized: n }), 0)));
    }
    // 刚证明了自己活着:用户要滑出的意思还在就滑出;一直开着、刚报到的(新开的网页、重建好的)也滑出
    tryWant();
    if (m.ready) ensureKept();
  }

  // ---------- 一直开着的开关 ----------
  // 用户在这一页上切换了开关(点了那一条顶上的按钮、工具栏图标):先改自己这份,再写进存储,别的标签页照着办(见 applyKeep)
  function keep(v) {
    pinned = v;
    if (!v && want?.auto) want = null;
    grant();
    chrome.storage.local.set({ [KEEP]: v }).catch(() => {});
  }
  // 存储里的开关变了(别的标签页里改的;自己改的再收到一次,值一样,不做事)。后台的标签页只记下,切过来时再照着办
  function applyKeep(v) {
    if (v === pinned) return;
    pinned = v;
    grant();
    if (document.hidden) return;
    if (v) return ensureKept();
    if (want?.auto) want = null;
    // 别处关掉了开关:这一页(别的窗口里正看着的)收回;鼠标正在这一条上、正在里面操作的,等鼠标离开再按离开延时收回
    if (open && !inside && !busy) close();
  }
  // 一直开着时,这一页该显示着却没显示(刚打开、刚切过来、刚退出全屏、iframe 刚重建好):滑出,不要动画。
  // 不算用户触发:暂停着(重建次数用完、网站不让嵌)的不重建,等用户自己再触发(见 requestOpen 的 auto)
  function ensureKept() {
    if (!pinned || open || !host || paused || blocked || document.hidden || document.fullscreenElement) return;
    requestOpen({ instant: true, auto: true });
  }

  // ---------- 滑出和收回 ----------
  // 要滑出(鼠标停左边缘、点图标、快捷键、从别的标签页点过来、欢迎页的按钮都走这里)。
  // iframe 刚证明过自己活着才滑出;不然先记下用户的意思,去问它(没有就建,暂停着就再给一次机会),等它回话、意思还在时再滑出(见 tryWant)。
  // 返回 true:现在就滑出了;false:还在等 iframe
  // auto:一直开着自己要滑出的,意思不过期(开关关掉、切走时作废),也不算用户触发——暂停着的不在这里重建(ensureKept 不会这时来)
  // hold:欢迎页按钮要的,滑出后鼠标离开不收回(见 held)
  function requestOpen({ hover = false, instant = false, carried = false, auto = false, hold = false } = {}) {
    if (!host || blocked || document.fullscreenElement) return false;
    if (healthy()) {
      want = null;
      setOpen(true, instant);
      held = hold;
      return true;
    }
    want = { hover, instant, auto, hold, until: auto ? Infinity : performance.now() + (carried ? INTENT_CARRY : INTENT) };
    if (paused) {
      // 用户主动触发:再给一次机会(载入次数也重新算)
      paused = false;
      loads = [];
      scheduleRebuild(true);
    } else if (!frame) {
      if (!rebuildTimer) addFrame();
    } else ping(true);
    return false;
  }
  function tryWant() {
    if (!want || !healthy()) return;
    const w = want;
    want = null;
    // 不看 document.hidden:和以前点图标直接滑出一样(无界面测试里前台标签页有时会被误报成看不见;真的切走时 visibilitychange 会清掉 want)
    if (open || !host || !intentAlive(w, performance.now(), atEdge)) return;
    if (w.auto && (!pinned || document.hidden)) return;
    setOpen(true, w.instant);
    held = w.hold;
  }
  function setOpen(v, instant = false) {
    if (!host || (v && document.fullscreenElement)) return;
    // 最后一道:没证明自己活着的 iframe 不滑出
    if (v && !healthy()) return;
    // 滑出前确认还在顶层(网页拦掉了 toggle 事件、没收到通知的情况)
    if (v) promote(), reraise(), applyZoom();
    open = v;
    lastX = null;
    const w = wrap;
    if (instant) w.classList.add('instant');
    w.classList.toggle('open', v);
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => w.classList.remove('instant')));
    grant();
    cancelHide();
    clearTimeout(dwellTimer);
    dwellTimer = null;
    watchOpen();
  }
  // 开着期间每 2 秒:查扩展还在不在(停用、卸载时鼠标键盘都不动也能拆掉自己,见 live)、问 iframe 一句;
  // 上一句到现在还没回(崩了)就收起、重建,不给用户看一个崩掉的面板
  function watchOpen() {
    clearInterval(checkTimer);
    checkPing = 0;
    if (!open) return;
    checkTimer = setInterval(
      live(() => {
        if (!open || document.hidden) return clearInterval(checkTimer);
        if (checkPing && heard < checkPing) return broken();
        checkPing = performance.now();
        ping(false);
        // 网站的模态对话框开着时没放进顶层的(见 promote),对话框关上以后在这里补放。以前要等下次滑出才放,
        // 一直开着时可能一直不会再滑出
        if (!flat && host?.isConnected && !host.matches(':popover-open')) promote();
      }),
      CHECK_EVERY
    );
  }
  // 收回;键盘焦点在那一条里的话还给网页(原来在哪个元素上就还给哪个,没有就交回网页本身)。
  // 不动“一直开着”的开关:切走、全屏、iframe 重新载入或坏了的收回,条件过去后照开关再显示(见 ensureKept);用户要它收回的,调用处自己先看开关
  function close(instant = false) {
    held = false;
    setOpen(false, instant);
    if (!host || document.activeElement !== host) return;
    const el = lastFocus?.isConnected && lastFocus !== document.body && lastFocus !== document.documentElement ? lastFocus : null;
    el?.focus({ preventScroll: true });
    if (document.activeElement === host) frame?.blur();
  }
  // 网页收到了鼠标在 x 的位置、鼠标不在那一条上:按位置决定收不收(照 Arc,见 LEAVE_MARGIN)。
  // 还在那一条右边 LEAVE_MARGIN 以内:不收,之前按时间排的收起也取消(现在知道鼠标在哪了);超出:马上收
  function judge(x) {
    if (!open || inside || busy || stays()) return;
    if (x > px(GAP + W + LEAVE_MARGIN)) return void (cancelHide(), close());
    cancelHide();
  }
  // 网页拿不到鼠标位置时的收起:按时间排一次(见 LEAVE_DELAY)。已经排着的不重新计时,以前每次都清掉重计,
  // 鼠标一直动就一直不收。鼠标回到那一条上、回到左边缘的触发带、网页又收到鼠标位置(见 judge)时取消
  function scheduleHide() {
    if (hideTimer) return;
    hideTimer = later(() => {
      hideTimer = null;
      if (!inside && !busy && !stays()) close();
    }, LEAVE_DELAY);
  }
  function cancelHide() {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  // 工具栏图标、快捷键:切换“一直开着”的开关。这一页上正一直开着:关掉开关、收回;其余情况(收着、鼠标停左边滑出来的、
  // 开关开着但这一页还没显示出来)都是打开开关、滑出——按了以后用户看到的和开关一致。
  // 返回给后台:true 办了(报过到的 iframe 只是先问一句,回了话就滑出,也算);false 没报到、暂停着、正在重建(自己在重建,后台补注入一次);
  // 'blocked' 这一页放不进去
  function toggle() {
    if (blocked) return 'blocked';
    if (!host) return false;
    if (document.fullscreenElement) return true;
    if (pinned && open) return keep(false), close(), true;
    keep(true);
    if (open) return true;
    const asking = ready && !!port && !paused;
    return requestOpen() || asking;
  }
  // 欢迎页上“滑出来看看”的按钮:不动开关,只在欢迎页上滑出并停住(按 Esc、点网页收回);已经滑出就收回
  function hold() {
    if (!host || blocked || document.fullscreenElement) return;
    if (open) return void (!pinned && close());
    requestOpen({ hold: true });
  }

  // 只认真的鼠标和键盘(网页用脚本造出来的事件不算)。那一条上方的移动在 iframe 里,网页收不到。
  // 鼠标、键盘都挂在 window 的捕获阶段:事件最先到这里,网页在 window 或 document 上拦(stopPropagation)拦不到;
  // manifest 里注册的这份在 document_start 运行,比网页自己的监听早,同一处的 stopImmediatePropagation 也拦不到
  // (装上、更新后补注入到已经开着的网页里的那份比网页晚,拦得到;刷新一下网页就换成前一种)
  on(
    window,
    'mousemove',
    (e) => {
      if (!host || !e.isTrusted) return;
      const edge = e.clientX <= px(EDGE);
      atEdge = edge;
      if (!open) {
        if (edge) {
          if (!dwellTimer) {
            // 一进触发带就先问 iframe 一句:等满停留时间时它早就回了(实测回话不到 1 毫秒),正常情况下不会更慢;还没有 iframe 就先放
            if (frame) ping(true);
            else if (!paused && !rebuildTimer) addFrame();
            dwellTimer = later(() => ((dwellTimer = null), requestOpen({ hover: true })), DWELL);
          }
        } else {
          if (dwellTimer) {
            clearTimeout(dwellTimer);
            dwellTimer = null;
          }
          if (want?.hover) want = null;
        }
      } else if (edge) {
        // 开着时鼠标回到最左边(那一条左边 8 像素的空隙里):用户还要它,取消已经排好的收起。
        // 不取消的话,移开不到 LEAVE_DELAY 又回到最左边、然后停住不动,它照样收起,之后鼠标不动就不会再滑出来
        lastX = e.clientX;
        cancelHide();
      } else {
        // 网页收到了鼠标移动、而且在那一条右边:鼠标不在那一条上(按按钮、按鼠标记成的 inside 在这里改回),按位置决定收不收(见 judge)。
        // 鼠标刚进网页自己的 iframe 的那一下,网页还会收到一次落在 iframe 上的移动(实测),之后就收不到了:
        // 这一下不算位置(不然会把 mouseout 那里排好的收起取消掉,鼠标在 iframe 里一直不收),按离开延时收;已经超出范围的照样马上收
        const intoFrame = frameAt(e.target, e.clientX, e.clientY);
        lastX = intoFrame ? null : e.clientX;
        if (e.clientX > px(W + GAP)) {
          inside = false;
          if (!intoFrame || e.clientX > px(GAP + W + LEAVE_MARGIN)) judge(e.clientX);
          else if (open && !busy && !stays()) scheduleHide();
        }
      }
    },
    { capture: true, passive: true }
  );
  // 鼠标离开网页(移出窗口,或进了窗口里 Chrome 自己的界面,比如左边的竖排标签页):等着滑出的不再滑出;滑出着的按离开延时收回。
  // 在左边缘的缝里停下之后才离开的,之前跳过了收回(见 wrap 的 mouseleave),这里补上
  // 鼠标从网页移进网页自己的 iframe(视频、广告、登录框):之后网页收不到鼠标移动、不知道它在哪,按离开延时收回;
  // 从 iframe 出来回到网页上,网页又收到鼠标位置,改由位置决定(见 judge)
  on(
    window,
    'mouseout',
    (e) => {
      if (!host || !e.isTrusted) return;
      // 这两种情况鼠标都不在那一条上了,inside 在这里就改回:window 的 mouseout 比宿主的 mouseleave 先到,
      // 不改的话从那一条直接移进紧挨着的网页 iframe(或左边 8 点缝下面的 iframe)时不排收起,之后一直不收
      if (e.relatedTarget) {
        if (!frameAt(e.relatedTarget, e.clientX, e.clientY)) return;
        lastX = null;
        inside = false;
        if (open && !stays()) scheduleHide();
        return;
      }
      lastX = null;
      inside = false;
      atEdge = false;
      if (want?.hover) want = null;
      clearTimeout(dwellTimer);
      dwellTimer = null;
      if (open && !stays()) scheduleHide();
    },
    true
  );
  // 点网页别处:马上收回(那一条里的菜单会因为失去焦点自己关上);一直开着时不收。
  // 一直开着时点到的是网页、落点却在那一条的范围里:有东西盖着它(网页的诱饵)。请 iframe 从现在起重新等 300 毫秒,
  // 网页紧接着撤掉盖子(用不触发事件的办法,比如改成 display: none)时,用户跟着点的下一下进不去
  // (以前这一下会让那一条收回,这条路本来就不通)
  on(
    window,
    'mousedown',
    (e) => {
      if (!e.isTrusted || !open || e.target === host) return;
      if (!pinned) return void ((busy = false), close());
      const r = wrap.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) coveredClicks++, port?.postMessage({ cover: true });
    },
    true
  );
  // Esc:收回;一直开着时不收。不拦着,网页自己的 Esc 照样有用
  on(window, 'keydown', (e) => e.isTrusted && open && !pinned && e.key === 'Escape' && close(), true);
  // 网页的顶层有动静(popover 开关、全屏进出):告诉 iframe 里那一份重新等 300 毫秒才接受点击。可见性检查发现被盖住要晚 70–100 毫秒,
  // 还偶尔整个漏掉一次短暂的盖住,网页让顶层的盖子一闪一闪就能骗到点击。挂在 window 的捕获阶段,比网页的监听先跑;
  // 自己的宿主放进顶层也会有一次 toggle,不算。同一段脚本里连着来很多次只说一次;只走握手时建的专用通道
  let coverPending = false;
  const onCover = (e) => {
    if (e.target === host) return;
    // 网页的 popover 开了、那一条开着:把自己挪回最上面
    if (e.type === 'toggle' && e.newState === 'open' && open) reraise();
    if (coverPending || !ready || !port) return;
    coverPending = true;
    queueMicrotask(() => {
      coverPending = false;
      port?.postMessage({ cover: true });
    });
  };
  for (const type of ['beforetoggle', 'toggle', 'fullscreenchange', 'webkitfullscreenchange']) on(window, type, onCover, true);
  on(document, 'focusin', (e) => e.target !== host && (lastFocus = e.target), true);

  // ---------- 全屏、切标签页 ----------
  function applyFullscreen() {
    if (!host) return;
    const fs = !!document.fullscreenElement;
    wrap.classList.toggle('fs', fs);
    if (fs) close(true);
  }
  // 退出全屏:一直开着的话再显示出来
  const onFullscreen = () => (applyFullscreen(), ensureKept());
  on(document, 'fullscreenchange', onFullscreen, true);
  on(document, 'webkitfullscreenchange', onFullscreen, true);
  on(document, 'visibilitychange', () => {
    if (!host) return;
    if (document.hidden) {
      close(true);
      inside = false;
      busy = false;
      want = null;
      return;
    }
    // 切过来了:还没有 iframe 就放;有的话先问一句,崩了(切走期间扩展的进程没了)的话现在就开始重建,不等用户来点
    if (!frame) !paused && !rebuildTimer && addFrame();
    else if (ready) ping(true);
    if (carry && Date.now() < carry.until) {
      // 从别的标签页的那一条里点过来的:鼠标还在原地,那一条直接显示着;鼠标一动,移进那一条就留着,移到网页上就照常收回
      carry = null;
      requestOpen({ instant: true, carried: true });
    }
    // 一直开着:切过来就显示着
    ensureKept();
  });

  // ---------- 后台、存储 ----------
  // 在扩展自己的页面里(欢迎页)收的是广播,带着标签页编号,只认自己的
  let me = null;
  chrome.tabs?.getCurrent().then((t) => (me = t?.id ?? null));
  const onRuntime = (m, _sender, reply) => {
    if (disposed) return;
    if (!alive()) return void dispose();
    if (typeof m?.[ZOOM] === 'number') return void setZoom(m[ZOOM]);
    if (m?.[FRAME_ERROR]) return void onFrameError(m[FRAME_ERROR]);
    const v = m?.[TOGGLE];
    if (v !== true && (v == null || v !== me)) return;
    const r = toggle();
    if (v === true) reply(r);
  };
  chrome.runtime.onMessage.addListener(onRuntime);
  // 欢迎页上的按钮(滑出来看看):同一页里的脚本,发一个事件过来。只在扩展自己的页面上听,网页发这个事件没用
  if (location.origin === ORIGIN) on(document, 'perch-toggle', hold);
  cleanups.push(() => chrome.runtime.onMessage.removeListener(onRuntime));
  const onStorage = (c, area) => {
    if (disposed) return;
    if (!alive()) return dispose();
    if (area !== 'local') return;
    if (c.testNoStrip) {
      if (c.testNoStrip.newValue === true) teardown();
      else if (!host) build();
    }
    if (c.inpageBg?.newValue) wrap?.style.setProperty('--perch-bg', c.inpageBg.newValue);
    if (c.floatCarry?.newValue) carry = { until: Date.now() + 2000 };
    if (c[KEEP]) applyKeep(c[KEEP].newValue === true);
  };
  chrome.storage.onChanged.addListener(onStorage);
  cleanups.push(() => chrome.storage.onChanged.removeListener(onStorage));

  const observers = [new MutationObserver(place), new MutationObserver(place)];
  observers[0].observe(document, { childList: true });
  const watchHtml = () => document.documentElement && observers[1].observe(document.documentElement, { childList: true });
  watchHtml();
  watchHtmlZoom();
  on(document, 'DOMContentLoaded', () => (place(), watchHtml(), watchHtmlZoom(), applyZoom()), { once: true });

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const off of cleanups.splice(0)) {
      try {
        off();
      } catch {}
    }
    for (const o of observers) o.disconnect();
    attrWatch.disconnect();
    htmlZoomWatch.disconnect();
    sizeWatch.disconnect();
    for (const t of [hideTimer, dwellTimer, readyTimer, pingTimer, rebuildTimer, askTimer]) clearTimeout(t);
    clearInterval(checkTimer);
    host?.remove();
    host = frame = wrap = shadow = null;
    open = false;
    try {
      port?.close();
    } catch {}
    port = null;
    if (window.__perchStrip === self) delete window.__perchStrip;
  }
  // state:现在的样子(只在 content script 自己的隔离环境里看得到,网页拿不到;自动化测试从后台读它)。
  // dead 是旧名字,现在等于“这一页上暂时或一直不放”(paused 或 blocked),留着兼容;told:已经让后台把图标灰掉
  const state = () => {
    const cs = wrap && getComputedStyle(wrap);
    const r = wrap?.getBoundingClientRect();
    return { zoom, rect: r ? [r.left, r.top, r.width, r.height] : null, ih: innerHeight, count: host?.isConnected ? 1 : 0, open, pinned, held, coveredClicks, inside, busy, ready, dead: paused || blocked, paused, blocked, told, cred, frame: !!frame, rebuilds: rebuilds.length, heardAgo: Math.round(performance.now() - heard), want: !!want, vis: cs?.visibility ?? null, display: cs?.display ?? null, x: r ? Math.round(r.left) : null, w: r ? Math.round(r.width) : null, focus: !!host && document.activeElement === host, active: document.activeElement?.id || document.activeElement?.tagName };
  };
  const self = { alive, dispose, state };
  window.__perchStrip = self;

  chrome.storage.local
    .get(['testNoStrip', 'inpageBg', 'floatCarry', KEEP])
    .then(
      live(({ testNoStrip, inpageBg, floatCarry, [KEEP]: kept }) => {
        if (testNoStrip === true || host) return;
        pinned = kept === true;
        build(inpageBg);
        // 刚在别的标签页的那一条里点过(比如点了一个还没打开的收藏,开出了这个新标签页):鼠标还在那里,直接显示着
        if (!document.hidden && Date.now() - (floatCarry?.at ?? 0) < 1500) requestOpen({ instant: true, carried: true });
        ensureKept();
      })
    )
    .catch(() => {});
})();
