// 触控板两指左右横扫切换空间(和 Arc 一样):内容跟着手指走,露出旁边的空间;松手后按拉开的距离和速度决定切过去还是退回来。
// 网页拿不到「手指离开触控板」的事件,只有一串滚轮事件(松手后还跟着一段越来越小的惯性滚动),所以这样判断:
//   - 一串事件开头横向多于纵向,才当作横扫;否则这一串都留给上下滚动
//   - 停了 QUIET 毫秒没有新事件,或者惯性已经小到几乎不动,算松手
//   - 拉过一半直接切过去,剩下的路由弹簧走完
//   - 判定过一次之后,惯性的尾巴全部吞掉,直到停够 LOCK 毫秒,或者明显是手指又开始划了

import { $ } from './dom.js';
import { currentSlide, endSlide, onFrame, playSlide, reduceMotion, reverseSlide, rubber, setManualSlide, setPaneOffset, setSlideProgress, Spring, SPRING } from './motion.js';
import { render, renderQuiet } from './render.js';
import { focusSpace, switchSpace } from './spaces.js';
import { dragging, endPreview, preview, save, startPreview, state } from './store.js';

const QUIET = 90; // 多久没有新事件算松手(毫秒)
const LOCK = 160; // 判定之后,至少停这么久才接受下一次横扫
const COMMIT = 0.5; // 拉过宽度的一半:不等松手,直接切过去
const DECIDE = 0.22; // 松手时拉开超过这么多就切过去,否则退回
const FLICK = 0.3; // 或者松手时还在往外走、速度超过这么多(像素/毫秒):甩一下也算

let mode = 'idle'; // idle 等着 | track 跟着手指 | vertical 这一串是上下滚动 | locked 吞掉惯性
let offset = 0; // 内容跟着手指走了多少像素:负 = 往左,去下一个空间
let samples = []; // 最近的 { t, offset },算松手时的速度
let recent = []; // 最近几个事件的横向大小,认惯性用
let lastAt = -Infinity;
let lastAbs = 0;
let quietTimer;
let dir = 0; // 正在预览哪边:1 = 下一个空间,-1 = 上一个,0 = 还没有
let slide = null; // 预览中的切换;那边没有空间时为 null,只做橡皮筋
let back = null; // 橡皮筋弹回去的弹簧

// 面板宽度在每次手势开始时量一次(见 begin):每个滚轮事件都去量会逼浏览器反复重算整页样式
let W = 1;
const width = () => W;
const homeIndex = () => state.spaces.findIndex((s) => s.id === (preview?.from ?? state.activeSpaceId));

// 一帧里会来好几个滚轮事件:位置只在下一帧画一次
let applyQueued = false;
function apply() {
  if (applyQueued) return;
  applyQueued = true;
  requestAnimationFrame(() => {
    applyQueued = false;
    if (mode !== 'track') return;
    if (slide) setSlideProgress(slide, Math.min(1, Math.abs(offset) / width()));
    else setPaneOffset(rubber(offset, width()));
  });
}

// 换一边预览:先把原来那边的撤掉,再把这边的空间画出来(只在内存里,不存)
function previewSide(want) {
  if (slide) {
    endSlide(slide);
    endPreview(false);
    renderQuiet();
    slide = null;
  }
  setPaneOffset(0);
  dir = want;
  const next = want && state.spaces[homeIndex() + want];
  if (!next) return;
  const before = currentSlide();
  startPreview(next.id);
  setManualSlide(true);
  render();
  setManualSlide(false);
  slide = currentSlide();
  // 只认这次重画新建出来的切换。没建出来(比如正按着鼠标,重画被推迟了):撤掉预览,这次只做橡皮筋
  if (!slide || slide === before || slide.to.id !== next.id) {
    if (slide && slide !== before) endSlide(slide);
    endPreview(false);
    renderQuiet();
    slide = null;
  }
}

function begin() {
  // 上一次切换的动画还没播完:直接到终点,从静止的画面开始这次
  endSlide(currentSlide());
  W = $('#stage').clientWidth || 1;
  mode = 'track';
  offset = 0;
  samples = [];
  recent = [];
  dir = 0;
  if (back) back = null;
  setPaneOffset(0);
}

function move(delta, now) {
  offset += delta;
  samples.push({ t: now, offset });
  while (samples.length > 2 && now - samples[0].t > 80) samples.shift();
  const want = offset < 0 ? 1 : offset > 0 ? -1 : 0;
  if (want !== dir) previewSide(want);
  apply();
  if (slide && Math.abs(offset) >= width() * COMMIT) return release(true);
  clearTimeout(quietTimer);
  quietTimer = setTimeout(release, QUIET);
  // 惯性:事件越来越小、已经几乎不动了。手指慢慢划时大小会忽大忽小,不会连着 5 个一路变小
  const r = recent;
  if (r.length >= 5 && r.every((x, i) => i === 0 || x <= r[i - 1]) && r[0] > r[4] && r[4] <= 3) release();
}

function velocity() {
  if (samples.length < 2) return 0;
  const a = samples[0];
  const b = samples.at(-1);
  return b.t > a.t ? (b.offset - a.offset) / (b.t - a.t) : 0;
}

function release(force) {
  clearTimeout(quietTimer);
  if (mode !== 'track') return;
  mode = 'locked';
  const W = width();
  const v = velocity();
  // 往外走的速度(远离原位为正)
  const out = Math.sign(offset) === Math.sign(v) ? Math.abs(v) : -Math.abs(v);
  const s = slide;
  slide = null;
  dir = 0;
  if (!s) return springBack(rubber(offset, W));
  const p = Math.min(1, Math.abs(offset) / W);
  const pv = (out * 1000) / W;
  if (force === true || p > DECIDE || (out > FLICK && p > 0.03)) {
    // 切过去:马上存、马上让网页区域切到那个空间,侧边栏的滑动同时走完
    const to = s.to.id;
    endPreview(true);
    save();
    focusSpace(to);
    playSlide(s, 1, Math.max(0, pv));
  } else {
    endPreview(false);
    const back = reverseSlide(s, () => renderQuiet());
    if (back) playSlide(back, 1, Math.max(0, -pv));
    else {
      // 重画被推迟了(正按着鼠标):原来的切换播回原位,幻影(原空间)先盖着;等那次补画把原空间画回来再收尾
      playSlide(s, 0, Math.min(0, pv), () => {});
      renderQuiet(() => endSlide(s, s.from));
    }
  }
}

function springBack(from) {
  if (!from) return setPaneOffset(0);
  const sp = new Spring(from, SPRING.slide);
  sp.target = 0;
  back = sp;
  onFrame((dt) => {
    if (back !== sp) return false;
    const moving = sp.step(dt);
    setPaneOffset(sp.value);
    if (!moving) back = null;
    return moving;
  });
}

function onWheel(e) {
  if (e.ctrlKey || dragging || $('#dlg').open || e.target.closest?.('#menu, input')) return;
  const now = performance.now();
  const gap = now - lastAt;
  lastAt = now;
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width() : 1;
  const dx = e.deltaX * scale;
  const dy = e.deltaY * scale;
  const ax = Math.abs(dx);
  if (gap > LOCK && mode !== 'track') mode = 'idle';
  if (mode === 'locked') {
    // 比上一个明显大 = 手指又开始划了(惯性只会越来越小)
    if (ax > lastAbs * 2 + 4) mode = 'idle';
    else {
      lastAbs = ax;
      if (ax > Math.abs(dy)) e.preventDefault();
      return;
    }
  }
  lastAbs = ax;
  if (mode === 'vertical') return;
  if (mode === 'idle') {
    if (ax < 1) return;
    if (ax <= Math.abs(dy)) return void (mode = 'vertical');
    // 减少动态效果:不跟手,拉够了直接切
    if (reduceMotion()) return reducedSwipe(e, dx);
    begin();
  }
  e.preventDefault();
  recent.push(ax);
  if (recent.length > 5) recent.shift();
  // 自然滚动:手指往左划时 deltaX 为正,内容跟着往左
  move(-dx, now);
}

let reducedSum = 0;
function reducedSwipe(e, dx) {
  e.preventDefault();
  W = $('#stage').clientWidth || 1;
  reducedSum -= dx;
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => (reducedSum = 0), QUIET);
  if (Math.abs(reducedSum) < width() * DECIDE) return;
  const next = state.spaces[homeIndex() + (reducedSum < 0 ? 1 : -1)];
  reducedSum = 0;
  mode = 'locked';
  if (next) switchSpace(next.id);
}

export function bindSwipe() {
  document.addEventListener('wheel', onWheel, { passive: false });
}
