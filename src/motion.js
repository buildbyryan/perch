// 动效的底层:弹簧、逐帧驱动、FLIP 让位、切空间时整个侧边栏左右滑动。
// 拖拽(drag.js)和触控板横扫(swipe.js)都用这里的东西。

import { $ } from './dom.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
export const reduceMotion = () => reduce.matches;

// 弹簧参数用「响应时间 + 阻尼比」:response 是不带阻尼时来回一次的秒数,越小越快;
// damping 1 = 刚好不回弹,小于 1 会轻轻回弹一下。手感都在这里调
export const SPRING = {
  slide: { response: 0.36, damping: 0.95 }, // 切空间:整页滑过去,几乎不回弹
  reflow: { response: 0.3, damping: 0.8 }, // 拖拽时其他项让位:快、带一点弹性
  // 列表过渡:关掉后下面的行补上、收藏格让位、固定时飞过去、文件夹展开收起(快慢和下面 LIST_MS 一起调)。
  // 比原来慢 1.5 倍(原来 0.3 / 收起 200 毫秒 / 长出来 220 毫秒,看着太快)
  list: { response: 0.45, damping: 0.8 },
  land: { response: 0.26, damping: 0.86 }, // 松手后拖着的那一项落到位置上
  lift: { response: 0.22, damping: 0.62 }, // 拿起来时轻轻放大
};

// 列表过渡里两段 CSS 动画的时长(毫秒):关掉的行原处收起(.row.leave)、新出现的行长出来(.enter)。
// applyListTempo 把它们写进 CSS 变量 --leave、--enter,render.js 也按这里的数算,两边一致
export const LIST_MS = { leave: 300, enter: 330 };
export function applyListTempo() {
  const root = document.documentElement.style;
  root.setProperty('--leave', `${LIST_MS.leave}ms`);
  root.setProperty('--enter', `${LIST_MS.enter}ms`);
}
if (globalThis.document) applyListTempo();

// 点圆点切空间时,滑动一开始就带着这个速度(每秒走多少进度):从静止起步会先慢后快,带初速度才是 Arc 那种一下子滑出去、再慢慢停稳
export const SLIDE_KICK = 4.5;

// 一个弹簧:value 朝 target 走,速度连续。中途改 target 不会断,拖拽、手势随时接手都顺
export class Spring {
  constructor(value, cfg, precision = 0.1) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.cfg = cfg;
    this.precision = precision;
  }
  get done() {
    return this.value === this.target && this.velocity === 0;
  }
  // 往前走 dt 秒。拆成约 2 毫秒一步的小步,帧率不稳也不会抖。返回 false = 已经停在终点
  step(dt) {
    if (this.done) return false;
    if (reduceMotion()) return this.jump(), false;
    const { response, damping } = this.cfg;
    const k = (2 * Math.PI / response) ** 2;
    const c = (4 * Math.PI * damping) / response;
    const n = Math.ceil(dt / 0.002);
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.velocity += (-k * (this.value - this.target) - c * this.velocity) * h;
      this.value += this.velocity * h;
    }
    if (Math.abs(this.value - this.target) < this.precision && Math.abs(this.velocity) < this.precision * 10) this.jump();
    return !this.done;
  }
  jump() {
    this.value = this.target;
    this.velocity = 0;
  }
}

// 逐帧驱动:登记的函数每帧调用一次,参数是距上一帧的秒数;返回假值就不再调用
const tasks = new Set();
let raf = 0;
let last = 0;
function frame(now) {
  // __perchSlowmo:自动化测试截动画中间帧时把时间放慢(比如 0.1 = 慢 10 倍),平时不存在。
  // 每帧最少走 0.1 毫秒:真用时一帧至少 4 毫秒碰不到;录屏把页面时钟放慢 16 倍时一帧不到 1 毫秒,下限原来是 1 毫秒,弹簧会被多推、比真实快
  const dt = Math.min(0.05, Math.max(0.0001, (now - last) / 1000)) * (globalThis.__perchSlowmo || 1);
  last = now;
  for (const task of [...tasks]) if (!task(dt)) tasks.delete(task);
  raf = tasks.size ? requestAnimationFrame(frame) : 0;
}
export function onFrame(task) {
  tasks.add(task);
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  return () => tasks.delete(task);
}

// ---------- 让位(FLIP):改 DOM 之前记下各项看到的位置,改完让它们从原来的位置用弹簧滑到新位置 ----------

// 正在滑的元素 -> { x, y } 两个弹簧,值是相对布局位置的偏移
const offsets = new Map();

function applyOffset(el, o) {
  el.style.translate = o.x.done && o.y.done && !o.x.value && !o.y.value ? '' : `${o.x.value}px ${o.y.value}px`;
}

let flipTask = null;
function runFlip(dt) {
  for (const [el, o] of offsets) {
    const moving = o.x.step(dt) | o.y.step(dt);
    applyOffset(el, o);
    // 看起来已经落定(离终点不到半像素、几乎不动)就先叫 done:飞过去的卡片这时收起浮起的白底和阴影,
    // 不等弹簧最后那段看不出来的小尾巴(阻尼小于 1 会冲过头再爬回来,完全停下要再等几百毫秒)
    if (o.done && Math.abs(o.x.value) < 0.5 && Math.abs(o.y.value) < 0.5 && Math.abs(o.x.velocity) < 15 && Math.abs(o.y.velocity) < 15) {
      const done = o.done;
      o.done = null;
      done();
    }
    if (moving && el.isConnected) continue;
    offsets.delete(el);
    o.done?.();
  }
  if (offsets.size) return true;
  flipTask = null;
  return false;
}

// 元素在布局里的位置:去掉正在播的偏移。拖拽判断落点要用它,不然一边滑一边判断会来回跳
export function layoutRect(el) {
  const r = el.getBoundingClientRect();
  const o = offsets.get(el);
  if (!o || (!o.x.value && !o.y.value)) return r;
  return DOMRect.fromRect({ x: r.x - o.x.value, y: r.y - o.y.value, width: r.width, height: r.height });
}

export function flip(els, mutate, cfg = SPRING.reflow) {
  const before = new Map();
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width || r.height) before.set(el, r);
  }
  mutate();
  if (reduceMotion()) return;
  for (const [el, b] of before) {
    if (!el.isConnected) continue;
    const a = layoutRect(el);
    if (!a.width && !a.height) continue;
    const dx = b.left - a.left;
    const dy = b.top - a.top;
    let o = offsets.get(el);
    if (!o) {
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      o = { x: new Spring(0, cfg), y: new Spring(0, cfg) };
      offsets.set(el, o);
    }
    // 从现在看到的位置接着走,速度保留:连续让位时不会顿一下
    o.x.value = dx;
    o.y.value = dy;
    o.x.target = o.y.target = 0;
    o.x.cfg = o.y.cfg = cfg;
    applyOffset(el, o);
  }
  if (offsets.size && !flipTask) flipTask = onFrame(runFlip);
}

// 整体重画后接上动画:元素先放在偏移 (dx, dy) 处、带着速度 (vx, vy),再用弹簧走回布局位置(见 render.js 的列表过渡)。
// 看起来落定(离终点不到半像素、几乎不动)时调一次 done,元素被拿掉时也调;不用动时返回 false
export function slideIn(el, dx, dy, vx = 0, vy = 0, cfg = SPRING.list, done) {
  if (reduceMotion() || (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(vx) < 1 && Math.abs(vy) < 1)) return false;
  offsets.get(el)?.done?.();
  const o = { x: new Spring(dx, cfg), y: new Spring(dy, cfg), done };
  o.x.target = o.y.target = 0;
  o.x.velocity = vx;
  o.y.velocity = vy;
  offsets.set(el, o);
  applyOffset(el, o);
  if (!flipTask) flipTask = onFrame(runFlip);
  return true;
}
// 元素正在滑的速度(每秒多少像素),没在滑时为 null
export function offsetVelocity(el) {
  const o = offsets.get(el);
  return o ? { x: o.x.velocity, y: o.y.velocity } : null;
}

// 收藏格的列数变了(多一格、少一格),原有的格子从原来的宽度用弹簧变到新的宽度:整格横向缩放,里面的图标、按钮反着缩回原样,
// 圆角也按比例校正,看上去是格子在变宽变窄、不是被拉扁。位置的滑动还是 slideIn 管(按中线对齐,缩放也绕中线)
const stretches = new Map();
let stretchTask = null;
function applyStretch(el, st) {
  const sx = st.s.value;
  const on = !st.s.done && el.isConnected;
  el.style.scale = on ? `${sx} 1` : '';
  el.style.borderRadius = on ? `${st.r / sx}px / ${st.r}px` : '';
  for (const c of el.children) c.style.scale = on ? `${1 / sx} 1` : '';
}
function runStretch(dt) {
  for (const [el, st] of stretches) {
    const moving = st.s.step(dt);
    applyStretch(el, st);
    if (!moving || !el.isConnected) stretches.delete(el);
  }
  if (stretches.size) return true;
  stretchTask = null;
  return false;
}
export function stretchIn(el, sx0, cfg = SPRING.list) {
  if (reduceMotion() || !(sx0 > 0) || Math.abs(sx0 - 1) < 0.01) return;
  const s = new Spring(sx0, cfg, 0.001);
  s.target = 1;
  const st = { s, r: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
  stretches.set(el, st);
  applyStretch(el, st);
  if (!stretchTask) stretchTask = onFrame(runStretch);
}

// 新出现的收藏格:旁边的格子正在变窄让出位置,它从让出来的那一边一点点露出来(裁剪,不缩放,图标不变形),
// 和旁边格子用同一种弹簧,两者之间的缝从 0 慢慢拉开,不会叠在一起。side:right = 从右边缘往左露(排在一行末尾的),
// left = 从左边缘往右露(排在一行开头的),center = 从中间往两边
// 露到一半又整体重画了(换成了新元素):按同一个 key 接着露,不一下子全露出来、和还在变窄的格子叠在一起
const reveals = new Map();
export const revealing = (key) => reveals.has(key);
function applyReveal(st) {
  const hide = (1 - Math.min(1, Math.max(0, st.s.value))) * st.w;
  const [l, rt] = st.side === 'right' ? [hide, 0] : st.side === 'left' ? [0, hide] : [hide / 2, hide / 2];
  st.el.style.clipPath = st.s.done ? '' : `inset(0 ${rt}px 0 ${l}px round ${st.r}px)`;
}
export function revealIn(el, side, key, cfg = SPRING.list) {
  if (reduceMotion()) return;
  const measure = (st) => {
    st.w = el.offsetWidth;
    st.r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
  };
  const old = reveals.get(key);
  if (old) {
    old.el = el;
    old.lost = 0;
    measure(old);
    return applyReveal(old);
  }
  const s = new Spring(0, cfg, 0.002);
  s.target = 1;
  const st = { el, s, side, lost: 0 };
  measure(st);
  reveals.set(key, st);
  applyReveal(st);
  onFrame((dt) => {
    // 元素被重画换掉了:等几帧看有没有接上的新元素(见 render.js 的 settleList),没有就算了
    if (!st.el.isConnected) {
      if (++st.lost < 4) return true;
      reveals.delete(key);
      return false;
    }
    const moving = st.s.step(dt);
    applyReveal(st);
    if (!moving) reveals.delete(key);
    return moving;
  });
}

// 收藏区多一行、少一行:高度从 from 用弹簧长到现在排出来的高度,长的途中裁掉下面超出的部分(新的一行从上往下露出来;
// 上、左、右不裁,第一行右上角的关闭按钮、放置指示线、阴影照常露在外面)。正在长又变了的,从现在看到的高度、带着速度接着长。
// 不传 from:正在长的直接到位(不做列表过渡的重画、侧边栏变宽变窄时)
const heights = new Map();
export function growHeight(el, from, cfg = SPRING.list) {
  const old = heights.get(el);
  el.style.height = '';
  const to = el.offsetHeight;
  if (reduceMotion() || !(from >= 0) || Math.abs(from - to) < 0.5) {
    if (old) {
      heights.delete(el);
      el.style.clipPath = el.style.transition = '';
    }
    return;
  }
  const s = new Spring(from, cfg);
  s.target = to;
  if (old) s.velocity = old.s.velocity;
  const st = { s };
  heights.set(el, st);
  // 收藏区平时有 margin 的 CSS 过渡(搜索时),逐帧改高度时不要过渡
  el.style.clipPath = 'inset(-12px -12px 0 -12px)';
  el.style.transition = 'none';
  el.style.height = `${from}px`;
  if (old) return;
  onFrame((dt) => {
    const cur = heights.get(el);
    // 中途又变回原来的高度、被收掉了
    if (!cur) return false;
    const moving = cur.s.step(dt);
    el.style.height = moving ? `${cur.s.value}px` : '';
    if (moving && el.isConnected) return true;
    heights.delete(el);
    el.style.height = el.style.clipPath = el.style.transition = '';
    return false;
  });
}

// 列表里会因为拖拽而挪动的元素:三个区域里的各项,和滚动区里夹在中间的分隔线、新标签页按钮等
export const flowItems = () => [...document.querySelectorAll('#favs > *, #pins > *, #tabs > *, #scroll > :not(#pins, #tabs)')];

// ---------- 切空间:整个侧边栏(空间名 + 固定标签 + 标签页列表)左右滑动,底色跟着过渡 ----------
// render.js 画新空间之前调用 beginSlide:把旧的内容复制一份(幻影)盖在原处,真的内容画成新空间、放到旁边,
// 然后进度 p 从 0 走到 1:幻影滑出去,新内容滑进来。触控板横扫时 p 由手指决定(见 swipe.js)

let slide = null;
// 由手势驱动:下一次 beginSlide 只准备好、不自己播
let manual = false;
export const setManualSlide = (v) => (manual = v);
export const currentSlide = () => slide;

const mixColor = (from, to, p) => (p <= 0 ? from : p >= 1 ? to : `color-mix(in oklch, ${to} ${(p * 100).toFixed(2)}%, ${from})`);

// 宽度在切换开始时量一次(s.W):每帧都去量会逼浏览器当场把整页样式重算一遍(底色变量整页都在用),标签页多了会卡。
// 幻影从 x0 滑到一整屏外(-dir × W),新内容始终紧挨在它旁边。一般 x0 = 0;快速连点时上一次还没滑完,
// x0 是被滑走的那一页现在所在的位置(见 beginSlide),更早的几页(trails)跟在后面一起走
function applySlide(s) {
  const W = s.W;
  // 弹簧到终点时可能略微冲过头一点点,画面上不冲过去(否则另一侧会露出一条空白)
  const p = Math.min(1, Math.max(0, s.p.value));
  const g = s.x0 + (-s.dir * W - s.x0) * p;
  s.ghost.style.transform = `translate3d(${g}px, 0, 0)`;
  for (const t of s.trails) t.el.style.transform = `translate3d(${g + t.off}px, 0, 0)`;
  $('#pane').style.transform = `translate3d(${g + s.dir * W}px, 0, 0)`;
  document.documentElement.style.setProperty('--accent', mixColor(s.fromMix, s.to.color, p));
  markAt(s);
}
const ghostAt = (s) => s.x0 + (-s.dir * s.W - s.x0) * Math.min(1, Math.max(0, s.p.value));

// from / to:{ id, color, index }。返回这次切换;不需要动画时返回 null
export function beginSlide(from, to) {
  const dir = Math.sign(to.index - from.index);
  const old = slide;
  // 快速连点:上一次点出来的切换还在滑,这次从现在看到的位置接着滑,不先跳到终点再滑(手势驱动的不接,见 swipe.js 的 begin)
  const carry = old && !old.manual && !manual && dir && from.index >= 0 && !reduceMotion() ? handOff(old, dir) : null;
  if (old) endSlide(old, old.to, carry?.keep);
  if (!dir || from.index < 0 || reduceMotion()) return null;
  // 底部标记的起止位置在放幻影之前量(这时排版还是干净的,不多逼浏览器重算一次)
  const mark = planMark(to.id, 0, from.id);
  const ghost = cloneGhost();
  placeGhost(ghost, from, to);
  const p = new Spring(0, SPRING.slide, 0.0005);
  slide = { ghost, dir, from, to, fromMix: carry?.mix ?? from.color, x0: carry?.x0 ?? 0, trails: carry?.trails ?? [], W: carry?.W ?? $('#stage').clientWidth, p, manual, mark };
  if (carry) {
    // 速度接上:被滑走的那一页原来每秒走多少像素,换算成这次的进度速度
    const d = -dir * slide.W - slide.x0;
    if (Math.abs(d) > 1) p.velocity = carry.v / d;
  }
  // 点圆点时的起步速度:每秒 SLIDE_KICK 个面板宽,和这次要走多远无关(快速连点时要走的不一定是一整屏,换算成进度)
  slide.kick = Math.min(40, (SLIDE_KICK * slide.W) / Math.max(1, Math.abs(-dir * slide.W - slide.x0)));
  manual = false;
  applySlide(slide);
  return slide;
}

// 接手还没滑完的切换:被滑走的那一页(上次的新内容)现在在 x0、每秒走 v 像素;方向不变时更早那一页(上次的幻影)跟在它后面接着走,
// 方向反了它正好在新内容要出现的地方,去掉。再早的几页(上次的 trails)两种方向都照样跟着
function handOff(old, dir) {
  const W = old.W;
  const g = ghostAt(old);
  const x0 = g + old.dir * W;
  const v = (-old.dir * W - old.x0) * old.p.velocity;
  const p = Math.min(1, Math.max(0, old.p.value));
  const same = dir === old.dir;
  // 跟在后面的几页,位置换成相对这次幻影(上次的新内容)的偏移。这次滑动从头到尾都碰不到屏幕的不留
  // (幻影从 x0 走到 -dir × W,一页在 幻影 + off,和屏幕 (-W, W) 有交集就留着)
  const trails = [...old.trails.map((t) => ({ el: t.el, off: t.off - old.dir * W })), ...(same ? [{ el: old.ghost, off: -old.dir * W }] : [])].filter(
    (t) => Math.min(x0 + t.off, -dir * W + t.off) < W && Math.max(x0 + t.off, -dir * W + t.off) > -W
  );
  return { W, x0, v, trails, keep: new Set(trails.map((t) => t.el)), mix: mixColor(old.fromMix, old.to.color, p) };
}

// 把现在的内容复制一份当幻影(记下滚动位置),还没放进页面。
// 列表下面滚出屏幕、看不见的行不复制:幻影只用来滑出去,少一半行,排版就快一半(标签页多时切空间不卡)
function cloneGhost() {
  const ghost = $('#pane').cloneNode(true);
  // 正在收起、长出来的行(见 render.js 的列表过渡):复制出来的 CSS 动画会从头再播一遍,在复制品里按现在的样子定住
  const live = [...$('#pane').querySelectorAll('.leave, .enter')];
  const copied = [...ghost.querySelectorAll('.leave, .enter')];
  live.forEach((el, i) => {
    const cs = getComputedStyle(el);
    copied[i].classList.remove('leave', 'enter');
    Object.assign(copied[i].style, { height: cs.height, opacity: cs.opacity, marginBottom: cs.marginBottom, overflow: 'hidden', animation: 'none' });
  });
  const bottom = $('#stage').getBoundingClientRect().bottom;
  const rows = [...$('#pane').querySelectorAll('#tabs > *')];
  const copies = [...ghost.querySelectorAll('#tabs > *')];
  rows.forEach((el, i) => el.getBoundingClientRect().top > bottom && copies[i].remove());
  ghost.removeAttribute('id');
  ghost.classList.add('pane-ghost');
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');
  ghost.dataset.scroll = $('#scroll').scrollTop;
  return ghost;
}
function placeGhost(ghost, from, to) {
  // 幻影放在真的内容后面:按 id 找元素时总是先找到真的
  $('#pane').after(ghost);
  ghost.querySelector('#scroll').scrollTop = +ghost.dataset.scroll;
  // 底色跟着进度过渡,但两边空间名前的小圆点、足迹竖条各用自己空间的颜色
  ghost.style.setProperty('--accent', from.color);
  $('#pane').style.setProperty('--accent', to.color);
}

// 手势退回原空间:把这次切换倒过来接着播。先把预览的空间复制成新的幻影,再让 redraw 把原空间画回真的内容里,
// 两层位置不变、进度从 p 换成 1 - p,然后播到 1。这样退回的那一刻数据和画面就一致了,中途来什么重画都不会错。
// redraw 没画成(重画被推迟)就返回 null,由调用方把原来的切换播回原位、等补画
export function reverseSlide(s, redraw) {
  if (s !== slide) return null;
  // 底部标记和两头圆点的亮暗在 redraw 之前记下(redraw 会换掉圆点按钮,逐帧设的亮暗就没了),退回时从现在的样子接着走
  const mark = planMark(s.from.id, 1 - s.p.value, s.to.id);
  const ghost = cloneGhost();
  if (!redraw()) return null;
  s.ghost.remove();
  for (const t of s.trails) t.el.remove();
  placeGhost(ghost, s.to, s.from);
  const p = new Spring(1 - s.p.value, SPRING.slide, 0.0005);
  p.velocity = -s.p.velocity;
  slide = { ghost, dir: -s.dir, from: s.to, to: s.from, fromMix: s.to.color, x0: 0, trails: [], W: s.W, p, manual: false, mark };
  applySlide(slide);
  return slide;
}

// 播到 target(1 = 切过去,0 = 退回来),velocity 是每秒走多少进度(手势松手时的速度)
export function playSlide(s, target = 1, velocity, done) {
  if (s !== slide) return;
  s.p.target = target;
  if (velocity != null) s.p.velocity = velocity;
  s.onDone = done;
  if (s.task) return;
  s.task = onFrame((dt) => {
    if (s !== slide) return false;
    const moving = s.p.step(dt);
    applySlide(s);
    if (moving) return true;
    s.task = null;
    const cb = s.onDone;
    if (target === 1 || !cb) endSlide(s);
    cb?.();
    return false;
  });
}

// 手势拖动时直接设进度
export function setSlideProgress(s, p) {
  if (s !== slide) return;
  s.p.value = s.p.target = p;
  s.p.velocity = 0;
  applySlide(s);
}

// shown:结束后真的内容区显示的是哪个空间,底色跟它走。一般是 to;手势退回、内容已经画回原空间时是 from。
// keep:快速连点时交给下一次切换接着用的幻影,不拿掉
export function endSlide(s, shown = s?.to, keep) {
  if (!s || s !== slide) return;
  slide = null;
  for (const el of [s.ghost, ...s.trails.map((t) => t.el)]) if (!keep?.has(el)) el.remove();
  $('#pane').style.transform = '';
  $('#pane').style.removeProperty('--accent');
  document.documentElement.style.setProperty('--accent', shown.color);
  // 交给下一次切换接着滑的,标记也从现在的位置接着走,不先跳到终点
  if (!keep) settleMark(shown.id);
}

// ---------- 底部当前空间的标记 ----------
// 当前空间在底部那一排里的标记是单独一个元素(.space-mark),不画在圆点自己身上:切空间时跟着滑动的进度从旧空间移到新空间,
// 触控板横扫时跟着手指走,快速连点时从现在的位置接着走。圆点空间是一个细环,emoji 空间是一块浅底加细环,途中大小、颜色、底色一起过渡
const mark = { el: null, cur: null };
// 圆点空间的环:和原来画在圆点上的一样大——8 像素的圆点隔 2 像素画 1.5 像素的环,再和圆点一起放大 1.2 倍(环宽 1.8,见 sidepanel.css)
const RING = (8 + 2 * 2 + 1.5 * 2) * 1.2;
export function spaceMark() {
  if (!mark.el) {
    mark.el = document.createElement('span');
    mark.el.className = 'space-mark';
    mark.el.setAttribute('aria-hidden', 'true');
  }
  return mark.el;
}
// 位置都相对 #spaces 量(offsetLeft):只在切换开始、重画后量一次,滑动途中每帧不量,免得逼浏览器整页重排
function markTarget(id) {
  const btn = dotOf(id);
  if (!btn?.offsetWidth) return null;
  const w = btn.offsetWidth;
  const emoji = !!btn.querySelector('i.emoji');
  const sp = $('#spaces').getBoundingClientRect(), ib = (btn.querySelector('i') ?? btn).getBoundingClientRect(), bw = btn.getBoundingClientRect().width; return { x: ib.left + ib.width / 2 - sp.left, y: ib.top + ib.height / 2 - sp.top, size: emoji ? w : Math.min(RING, bw + 1), fill: emoji ? 1 : 0, color: btn.style.getPropertyValue('--c') }; // 中心按实心点算(offsetLeft/offsetWidth 取整,窄圆点时环偏半点);环最多比按钮大 1,不伸进邻居
}
function drawMark(m) {
  const st = spaceMark().style;
  st.width = st.height = `${m.size}px`;
  st.transform = `translate(${m.x - m.size / 2}px, ${m.y - m.size / 2}px)`;
  st.setProperty('--c', m.color);
  st.setProperty('--mf', m.fill);
  st.opacity = '';
  mark.cur = m;
}
const dotOf = (id) => id && $('#spaces').querySelector(`.space-dot[data-space="${CSS.escape(id)}"]`);
// 圆点现在「被选中」的程度:途中逐帧设的(.em)按设的值,不然当前空间是 1、其余是 0
function emOf(id) {
  const btn = dotOf(id);
  if (!btn) return 0;
  return btn.classList.contains('em') ? +btn.style.getPropertyValue('--em') : btn.classList.contains('on') ? 1 : 0;
}
// 从标记现在的样子到 id 那个空间;p0 是这次切换起步时的进度(手势退回时不是 0)。fromId 是滑走的那个空间:它的圆点跟着进度变淡。
// 两头圆点的亮暗也从现在的样子出发(快速连点、手势退回时不是 0 和 1),不先跳一下
function planMark(id, p0, fromId) {
  const to = markTarget(id);
  const from = mark.cur ?? markTarget($('#spaces .space-dot.on')?.dataset.space);
  if (!to || !from) return null;
  fromId = fromId !== id ? fromId : null;
  return { from, to, p0, fromId, toId: id, fromEm: emOf(fromId), toEm: emOf(id) };
}
// 圆点「被选中」的程度(见 sidepanel.css 的 --em):途中逐帧设,结束时拿掉,回到按 .on 来
function emphasize(id, v) {
  const btn = dotOf(id);
  if (!btn) return;
  btn.classList.add('em');
  btn.style.setProperty('--em', v);
}
function clearEmphasis() {
  for (const btn of $('#spaces').querySelectorAll('.space-dot.em')) {
    btn.classList.remove('em');
    btn.style.removeProperty('--em');
  }
}
function markAt(s) {
  const m = s.mark;
  if (!m) return;
  const t = Math.min(1, Math.max(0, m.p0 >= 1 ? 1 : (s.p.value - m.p0) / (1 - m.p0)));
  const lerp = (k) => m.from[k] + (m.to[k] - m.from[k]) * t;
  drawMark({ x: lerp('x'), y: lerp('y'), size: lerp('size'), fill: lerp('fill'), color: mixColor(m.from.color, m.to.color, t) });
  emphasize(m.fromId, m.fromEm * (1 - t));
  emphasize(m.toId, m.toEm + (1 - m.toEm) * t);
}
function settleMark(id) {
  clearEmphasis();
  const m = markTarget(id);
  if (m) drawMark(m);
}
// render.js 重画底部那一排后马上调用:正在切换就按进度画到新的圆点按钮上(不量排版)
export function syncSpaceMark() {
  if (slide?.mark) markAt(slide);
}
// 重画后那一帧的开头(和收藏格列数一起量,见 render.js 的 measureLater)、侧边栏变宽变窄时调用:不在切换时放到当前空间上;
// 一个都没选中(不该出现)就藏起来
export function placeSpaceMark() {
  if (slide?.mark) return;
  clearEmphasis();
  const m = markTarget($('#spaces .space-dot.on')?.dataset.space);
  if (m) drawMark(m);
  else spaceMark().style.opacity = '0';
}

// 没有下一个空间时的橡皮筋:越拉越拉不动(和 iOS 滚到头一样)
export function rubber(x, W) {
  const d = W * 0.5;
  return Math.sign(x) * (1 - 1 / ((Math.abs(x) * 0.55) / d + 1)) * d;
}
export function setPaneOffset(x) {
  $('#pane').style.transform = x ? `translate3d(${x}px, 0, 0)` : '';
}
