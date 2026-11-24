// 拖拽:标签页排序和嵌套、拖进收藏夹或固定标签、拖到空间圆点上。
// 用指针事件自己做(上游 Sidearc 用浏览器自带的 HTML5 拖拽,拖着的只是一张半透明截图,其他项也不会动):
// 这一项被「拿起来」(.lift,一份复制)跟着指针走,原来的元素变成看不见的占位(.placeholder)留在列表里,
// 占位实时挪到落点,其他项用弹簧让开(motion.js 的 flip);松手后拿起来的那一项落到占位上,再按落点改数据、重画。
// 落点怎么算还是下面这几个函数(overSelf、nestElement、folderEnd、refElement),只是不用指针的位置,
// 而用拿起来那一项的中心:拖过邻居的一半就换位,和 Arc 一样

import { itemFromTab, removeItem } from './items.js';
import { dropBefore, dropInto, isFolder } from './logic.js';
import { render, schedule } from './render.js';
import { $ } from './dom.js';
import { flip, flowItems, layoutRect, onFrame, Spring, SPRING } from './motion.js';
import { activeSpace, dragging, findItem, listedParent, listedTabs, refreshTabs, renderPending, save, setDragging, setPressing, setTabParent, state, subtreeIds, tabs, takeItem, visibleTabs } from './store.js';
import { switchSpace } from './spaces.js';
import { moveTabToSpace } from './tabs.js';
import { hideMenu } from './ui.js';

function clearMarks() {
  for (const el of document.querySelectorAll('.drop-before, .drop-after, .drop-end, .drop-on, .drop-into'))
    el.classList.remove('drop-before', 'drop-after', 'drop-top', 'drop-end', 'drop-on', 'drop-into');
}

// 判断落点用布局里的位置(不含正在播的让位动画),不然一边让位一边判断,落点会来回跳
const rectsOf = (els) => els.map(layoutRect);
// 多选拖动时 dragging.ids 是一起拖的所有标签页(字符串 id,按列表顺序)
const draggedIds = () => dragging.ids ?? [dragging.id];
// 带着走、暂时收起来的子标签和文件夹里的项也算被拖的
const isDragged = (el) => (el?.dataset.kind === dragging.kind && draggedIds().includes(el.dataset.id)) || !!el?.classList.contains('carried');

// 指针还在被拖的那一项(多选时任何一项)自己身上:原地不动。
// 否则它会被当成不存在,落点算到下一项去,拖文件夹最后一项时就会掉到文件夹外面
function overSelf(zone, e) {
  return [...zone.querySelectorAll('[data-kind]')].filter(isDragged).some((el) => {
    const r = layoutRect(el);
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  });
}

// 拖标签页时,指针落在某一行的中间部分 = 要成为它的子标签;上下边缘仍是排序。
// 但只在「嵌套模式」下才算:默认只排序(和 Arc 一样),不然往下拖每经过一行都要先穿过它的「嵌套区」,列表让位会发粘。
// 进入嵌套模式要有意往右拨一下:NEST_MS 毫秒内往右 NEST_DX 以上、上下不超过 NEST_DY(手往下拖时自然往右漂不算);
// 往回拨 NEST_DX / 2 就退出。见 trackNest
const NEST_DX = 24;
const NEST_DY = 12;
const NEST_MS = 250;
const nesting = (zone) => dragging.kind === 'tab' && zone.dataset.zone === 'tab' && !!drag?.nest;
function nestElement(zone, e) {
  // 固定区:拖到文件夹那一行的中间 = 放进文件夹
  if (zone.dataset.zone === 'pin' && dragging.kind !== 'folder') {
    const folders = [...zone.querySelectorAll('[data-kind="folder"]')];
    return folders[dropInto(rectsOf(folders), e.clientY)] ?? null;
  }
  if (!nesting(zone)) return null;
  const els = [...zone.querySelectorAll('[data-kind="tab"]')].filter((el) => !isDragged(el));
  return els[dropInto(rectsOf(els), e.clientY)] ?? null;
}

// 展开的文件夹里,最后一项的下半部分 = 放到这个文件夹的末尾。
// 这个位置和「文件夹后面」在界面上是同一处,不单独判断的话就只能落到文件夹外面。
// 返回 { folder: 文件夹那一行, last: 最后一项 },不是这种情况返回 null
function folderEnd(zone, e) {
  if (zone.dataset.zone !== 'pin' || dragging.kind === 'folder') return null;
  const inFolder = (el) => el && (el.style.getPropertyValue('--depth') || el.classList.contains('folder-empty'));
  // 被拖的那一项不算:拖的正是最后一项时,它上面那一项才是「最后一项」
  const next = (el) => {
    let n = el.nextElementSibling;
    while (n && isDragged(n)) n = n.nextElementSibling;
    return n;
  };
  let folder = null;
  // 最后一项下面那道行距(.list 的 gap)也算在文件夹里
  const gap = parseFloat(getComputedStyle(zone).rowGap) || 0;
  for (const el of zone.children) {
    if (el.dataset.kind === 'folder') folder = el.classList.contains('expanded') ? el : null;
    if (!folder || isDragged(el) || !inFolder(el) || inFolder(next(el))) continue;
    // 空文件夹的提示整行都算,有内容时只算最后一项的下半部分
    const r = layoutRect(el);
    const top = el.classList.contains('folder-empty') ? r.top : r.top + r.height / 2;
    if (e.clientY >= top && e.clientY <= r.bottom + gap) return { folder, last: el };
  }
  return null;
}

// 拖到 zone 里时,应插在哪个元素之前(null = 末尾)
function refElement(zone, e) {
  let els = [...zone.querySelectorAll('[data-kind]')].filter((el) => !isDragged(el));
  // 文件夹只能在顶层排序:不拿文件夹里的项当参照
  if (dragging.kind === 'folder') els = els.filter((el) => !el.style.getPropertyValue('--depth'));
  const ph = drag?.el;
  if (zone.dataset.zone === 'tab' && ph?.parentNode === zone) {
    // 占位就在标签页列表里:拿起来的那一项盖住邻居约六成就换位(中心越过邻居靠近自己那条边 10%),
    // 不等中心越过邻居的中线(那时已经整个盖住了)。上下两个方向的换位点错开约 9 像素,来回不会抖
    const below = (el) => ph.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
    return els.find((el) => {
      const r = layoutRect(el);
      return e.clientY < (below(el) ? r.top + r.height * 0.1 : r.bottom - r.height * 0.1);
    }) ?? null;
  }
  return els[dropBefore(rectsOf(els), e.clientX, e.clientY, zone.classList.contains('grid'))] ?? null;
}

// 在浏览器的标签栏里把 ids 挪成紧挨着的一串:第一个放到 where 指定的位置,其余依次跟在后面
async function moveGroup(ids, where) {
  const index = async (id) => (await chrome.tabs.get(id)).index;
  const move = (id, to, from) => (to === from ? null : chrome.tabs.move(id, { index: to }).catch(() => {}));
  const from = await index(ids[0]);
  if (where.before != null) {
    const r = await index(where.before);
    await move(ids[0], from < r ? r - 1 : r, from);
  } else if (where.after != null) {
    const a = await index(where.after);
    await move(ids[0], from < a ? a : a + 1, from);
  }
  let prev = ids[0];
  for (const id of ids.slice(1)) {
    const [p, f] = [await index(prev), await index(id)];
    await move(id, f < p ? p : p + 1, f);
    prev = id;
  }
  schedule();
}

// 一起移动的标签页:拖的这些,连同各自的子标签,按列表顺序,不重复
const withSubtrees = (tabIds) => [...new Set(tabIds.flatMap(subtreeIds))];

// 把标签页(连同子标签)拖到 refId 之前:和 refId 同级;refId 为空则放到末尾并成为顶级
async function dropTab(tabIds, refId) {
  const moving = withSubtrees(tabIds);
  if (refId != null && moving.includes(refId)) return;
  const rest = listedTabs().filter((t) => !moving.includes(t.id));
  const parent = refId != null ? listedParent(refId) : null;
  // 放到顶级:父标签不在这批里的成为顶级,其余的子标签还跟着自己的父标签。
  // 放进别人名下:最多两级,带着的子标签一起并为同级
  for (const id of moving) if (parent != null || !moving.includes(listedParent(id))) await setTabParent(id, parent);
  const last = rest.reduce((a, b) => (a && a.index > b.index ? a : b), null);
  await moveGroup(moving, refId != null ? { before: refId } : { after: last?.id });
}

// 把标签页拖到另一个标签页上:成为它的子标签,排在它现有子标签的最后。
// 最多两级:目标本身是子标签时,挂到目标的父标签下;自己带着的子标签一起并为同级
async function nestTab(tabIds, targetId) {
  const parent = listedParent(targetId) ?? targetId;
  const moving = withSubtrees(tabIds);
  if (moving.includes(parent)) return;
  const after = subtreeIds(parent).filter((id) => !moving.includes(id)).at(-1);
  for (const id of moving) await setTabParent(id, parent);
  await moveGroup(moving, { after });
}

// d 是被拖的东西({ kind, id }),zone 是落下的区域(tab / fav / pin)
async function performDrop(d, zone, refId, intoId) {
  // 文件夹只能在固定区里挪位置
  if (d.kind === 'folder') {
    if (zone !== 'pin' || refId === d.id) return;
    const pinned = activeSpace().pinned;
    const folder = pinned.find((x) => x.id === d.id);
    if (!folder) return;
    // 参照是文件夹里的项时,放到那个文件夹前面
    const ref = refId && (pinned.find((x) => x.id === refId) ?? findItem(refId)?.folder);
    pinned.splice(pinned.indexOf(folder), 1);
    const i = ref ? pinned.indexOf(ref) : -1;
    pinned.splice(i < 0 ? pinned.length : i, 0, folder);
    await save();
    return render();
  }
  if (zone === 'tab') {
    const ids = (d.ids ?? [d.id]).map(Number);
    if (d.kind === 'tab') return intoId != null ? nestTab(ids, +intoId) : dropTab(ids, refId == null ? null : +refId);
    return removeItem(d.id, true);
  }
  // 多选的标签页按顺序变成多项,一起放进去
  let added;
  if (d.kind === 'tab') {
    added = [];
    for (const id of d.ids ?? [d.id]) {
      const tab = tabs.find((x) => x.id === +id);
      const item = tab && (await itemFromTab(tab));
      if (item) added.push(item);
    }
  } else {
    added = [takeItem(d.id)].filter(Boolean);
  }
  if (!added.length) return;
  let arr = zone === 'fav' ? state.favorites : activeSpace().pinned;
  if (zone === 'pin') {
    const pinned = activeSpace().pinned;
    const into = intoId && pinned.find((x) => isFolder(x) && x.id === intoId);
    if (into) {
      // 拖到文件夹上:放进去,排在最后
      into.items.push(...added);
      into.open = true;
      await save();
      return render();
    }
    // 参照是文件夹里的项:放进那个文件夹,排在它前面
    arr = (refId && pinned.find((f) => isFolder(f) && f.items.some((x) => x.id === refId))?.items) || pinned;
  }
  const i = refId ? arr.findIndex((x) => x.id === refId) : -1;
  arr.splice(i < 0 ? arr.length : i, 0, ...added);
  await save();
  render();
}

// 落点所在的区域。拖固定项时,固定区下面的分隔线(「清理」那一行)也算固定区的末尾:
// 文件夹排在最后时,它下面没有别的位置能表示「放到文件夹外面」。
// 从下面列表拖上来的标签页不算,免得拖过分隔线就被意外固定
const dropTarget = (e) =>
  e.target.closest?.('.zone, [data-space]') ??
  (dragging.kind !== 'tab' && e.target.closest?.('.divider') ? document.getElementById('pins') : null);

export function bindDrag() {
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || e.target.closest?.('#menu, dialog, .pane-ghost')) return;
    const el = e.target.closest?.('[data-kind]');
    if (el?.draggable) press = { el, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
  });
  document.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (drag && !drag.landing) {
      // 松手的地方在侧边栏外面、没收到 pointerup:按钮已经没按着了,当作取消(和上游一样)
      if (!(e.buttons & 1)) return drop(true);
      trackNest();
    }
    if (!press) return;
    // 松手的地方在侧边栏外面、没收到 pointerup:按钮已经没按着了,不算
    if (!(e.buttons & 1)) return void (press = null);
    if (!drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > START) startDrag();
  });
  document.addEventListener('pointerup', (e) => {
    press = null;
    if (!drag || drag.landing) return;
    pointer = { x: e.clientX, y: e.clientY };
    swallowClick();
    drop(false);
  });
  const cancel = () => {
    press = null;
    if (drag && !drag.landing) drop(true);
  };
  document.addEventListener('pointercancel', cancel);
  addEventListener('blur', cancel);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !drag || drag.landing) return;
    e.stopPropagation();
    cancel();
  }, true);
  // 行上还设着 draggable(浏览器自带的拖拽),这里不让它开始,全部交给上面的指针拖拽
  document.addEventListener('dragstart', (e) => {
    if (e.target.closest?.('[data-kind]')) e.preventDefault();
  });
}

// ---------- 指针拖拽 ----------

const START = 4; // 按下后移动超过这么多像素才算开始拖,否则还是点击
const EDGE = 40; // 拖到列表上下边缘这么近时自动滚动
const SCROLL_SPEED = 900; // 自动滚动最快每秒多少像素

let press = null; // 按下了、还没开始拖:{ el, x, y, pointerId }
let drag = null; // 正在拖,到松手后的落下动画播完为止
let pointer = { x: 0, y: 0 };

// 形状:收藏是磁贴,其他是行。形状一样的区域里占位直接挪过去、其他项让位;
// 不一样(行拖进收藏夹、磁贴拖进列表)就画插入线,松手时再变过去
const shapeOf = (kind) => (kind === 'fav' ? 'grid' : 'list');
const zoneShape = (zone) => (zone.classList.contains('grid') ? 'grid' : 'list');
const depthOf = (el) => +(el.style.getPropertyValue('--depth') || 0);

// 拖完松手后浏览器还会补一个 click,别让它点开下面的标签页
function swallowClick() {
  const stop = (e) => {
    e.stopPropagation();
    e.preventDefault();
  };
  addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', stop, { capture: true }));
}

// 拖一个父标签页时子标签跟着走,拖展开的文件夹时里面的项跟着走:拖拽期间先收起来
function carriedBy(el) {
  const out = [];
  if (el.dataset.kind === 'folder' && el.classList.contains('expanded')) {
    for (let n = el.nextElementSibling; n && (depthOf(n) || n.classList.contains('folder-empty')); n = n.nextElementSibling) out.push(n);
  } else if (el.dataset.kind === 'tab' && el.parentNode.id === 'tabs') {
    for (let n = el.nextElementSibling; n && depthOf(n) > depthOf(el); n = n.nextElementSibling) out.push(n);
  }
  return out;
}

function startDrag() {
  const { el, x, y, pointerId } = press;
  press = null;
  hideMenu();
  const kind = el.dataset.kind;
  // 拖的是多选里的一个:选中的标签页一起拖(和顶部标签栏一样,选中 = 浏览器里高亮的标签页)
  const selected = kind === 'tab' ? visibleTabs().filter((v) => v.tab.highlighted).map((v) => String(v.tab.id)) : [];
  const multi = selected.length > 1 && selected.includes(el.dataset.id);
  setDragging({ kind, id: el.dataset.id, ids: multi ? selected : undefined });
  // 按着鼠标时暂停重画是为了不吞点击(见 events.js 的 bindRows);拖起来就不是点击了,放开,
  // 不然按着鼠标时按 Esc 取消,要等松手才收得了尾
  setPressing(false);

  const r = el.getBoundingClientRect();
  const lift = el.cloneNode(true);
  // 列表过渡里的类名和位移也去掉(还在飞、还在长出来的行刚好被按住时,复制出来会带着它们,卡片会跑到屏幕外)
  lift.classList.remove('dragging', 'selected', 'kb-focus', 'kb-pop', 'fp', 'fp-grow', 'fp-out', 'hold-hover', 'jumping', 'just-slept', 'flying', 'enter', 'leave');
  lift.style.translate = '';
  lift.style.animationDelay = '';
  // 收藏格列数刚变过、还在变宽变窄或正在露出来时被按住:缩放、圆角校正、裁剪也去掉(宽度下面按看到的宽度设)
  lift.style.scale = lift.style.borderRadius = lift.style.clipPath = '';
  for (const c of lift.children) c.style.scale = '';
  lift.classList.add('lift');
  lift.removeAttribute('title');
  for (const c of lift.querySelectorAll('canvas')) c.remove();
  Object.assign(lift.style, { left: '0px', top: '0px', width: `${r.width}px`, height: `${r.height}px` });
  lift.style.setProperty('--grab-x', `${x - r.left}px`);
  lift.style.setProperty('--grab-y', `${y - r.top}px`);
  if (multi) lift.dataset.count = selected.length;
  document.body.append(lift);

  const scale = new Spring(1, SPRING.lift, 0.0005);
  scale.target = 1.03;
  drag = { el, lift, scale, nest: false, nestX: 0, trace: [], indent: 0, grabX: x - r.left, grabY: y - r.top, w: r.width, home: { parent: el.parentNode, next: el.nextElementSibling, depth: depthOf(el) }, plan: null, key: '' };
  const carried = carriedBy(el);
  flip(flowItems(), () => {
    el.classList.add('placeholder');
    for (const c of carried) c.classList.add('carried');
  });
  if (multi) for (const row of document.querySelectorAll('#tabs [data-kind="tab"]')) if (row !== el && isDragged(row)) row.classList.add('dragging');
  document.body.classList.add('drag-active');
  try {
    document.body.setPointerCapture(pointerId);
  } catch {}
  placeLift();
  onFrame(dragFrame);
}

function trackNest() {
  const now = performance.now();
  const tr = drag.trace;
  tr.push({ t: now, x: pointer.x, y: pointer.y });
  while (now - tr[0].t > NEST_MS) tr.shift();
  if (drag.nest) {
    drag.nestX = Math.max(drag.nestX, pointer.x);
    if (pointer.x < drag.nestX - NEST_DX / 2) drag.nest = false;
    return;
  }
  const ys = tr.map((p) => p.y);
  if (pointer.x - Math.min(...tr.map((p) => p.x)) >= NEST_DX && Math.max(...ys) - Math.min(...ys) <= NEST_DY) {
    drag.nest = true;
    drag.nestX = pointer.x;
  }
}

// 拿起来的那一项跟着指针走,但不出侧边栏的左右边(出去了会被切掉一截)。
// 要嵌套成某一行的子标签时,左边缩进一级(drag.indent),一眼看出松手会变成子标签
function placeLift() {
  const { lift, grabX: gx, grabY, scale, w, indent } = drag;
  const s = scale.value;
  const min = 8 + gx * (s - 1);
  const max = innerWidth - 8 - gx - (w - gx) * s;
  drag.x = (min > max ? (min + max) / 2 : Math.min(max, Math.max(min, pointer.x - gx))) + indent;
  drag.y = pointer.y - grabY;
  lift.style.width = `${w - indent}px`;
  lift.style.transform = `translate3d(${drag.x}px, ${drag.y}px, 0) scale(${s})`;
}

function dragFrame(dt) {
  if (!drag || drag.landing) return false;
  drag.scale.step(dt);
  autoScroll(dt);
  placeLift();
  // 指针没动、列表也没滚:落点不会变,不用重算
  const key = `${pointer.x},${pointer.y},${$('#scroll').scrollTop}`;
  if (key !== drag.key) {
    drag.key = key;
    applyPlan(plan(probe()));
  }
  return true;
}

function autoScroll(dt) {
  const sc = $('#scroll');
  const r = sc.getBoundingClientRect();
  const { x, y } = pointer;
  if (x < r.left || x > r.right) return;
  const up = (r.top + EDGE - y) / EDGE;
  const down = (y - (r.bottom - EDGE)) / EDGE;
  const v = up > 0 && y > r.top - EDGE ? -Math.min(1, up) : down > 0 && y < r.bottom + EDGE ? Math.min(1, down) : 0;
  if (v) sc.scrollTop += v * SCROLL_SPEED * dt;
}

// 判断落点用的「事件」:位置是拿起来那一项的中心,下面是什么元素看指针
function probe() {
  const { x, y } = pointer;
  return {
    clientX: x - drag.grabX + drag.w / 2,
    clientY: y - drag.grabY + drag.lift.offsetHeight / 2,
    target: document.elementFromPoint(x, y) ?? document.body,
  };
}

// 落点:{ space } 空间圆点 | { zone, self / end / into / ref } 区域里的位置 | null 哪里都不是
function plan(e) {
  // 固定标签折叠着:拖到空间名那一行或固定区上时临时放出来,方便拖进去(样式见 sidepanel.css 的 body.drag-on)
  if (e.target.closest?.('.space-head, #pins') && !document.body.classList.contains('drag-on')) flip(flowItems(), () => document.body.classList.add('drag-on'));
  const target = dropTarget(e);
  if (!target) return null;
  if (target.dataset.space) return dragging.kind === 'tab' ? { space: target } : null;
  // 文件夹只能在固定区里挪位置
  if (dragging.kind === 'folder' && target.dataset.zone !== 'pin') return null;
  if (overSelf(target, e)) return { zone: target, self: true };
  const end = folderEnd(target, e);
  if (end) return { zone: target, end };
  const into = nestElement(target, e);
  if (into) return { zone: target, into };
  // 往右拨着找要嵌进去的那一行:列表先不动,免得目标行被让位挪走
  if (nesting(target)) return { zone: target, self: true };
  return { zone: target, ref: refElement(target, e) };
}

const live = (p) => !!p?.zone && zoneShape(p.zone) === shapeOf(dragging.kind);

function applyPlan(p) {
  clearMarks();
  drag.plan = p;
  // 缩进一级的宽度和列表里一样(sidepanel.css 的 --indent)
  drag.indent = p?.into && p.zone.dataset.zone === 'tab' ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--indent')) || 16 : 0;
  if (!p || p.self) return;
  if (p.space) return p.space.classList.add('drop-on');
  if (!live(p)) return markLine(p);
  if (p.into) return p.into.classList.add('drop-into');
  if (p.end) return movePlaceholder(p.zone, p.end.last.nextElementSibling, 1);
  movePlaceholder(p.zone, p.ref, p.ref ? depthOf(p.ref) : 0);
}

// 形状不一样时画插入线(上游原来的样子)
function markLine(p) {
  if (p.end) return p.end.last.classList.add(p.end.last.dataset.kind ? 'drop-after' : 'drop-into');
  if (p.into) return p.into.classList.add('drop-into');
  if (p.ref) return p.ref.classList.add('drop-before');
  // 放到末尾:列表在最后一行下面画顶层的插入线,收藏夹网格在最后一个磁贴右边画竖线;区域是空的才高亮整个区域
  const grid = p.zone.classList.contains('grid');
  const last = [...p.zone.children].filter((el) => el.matches(grid ? '.tile' : '.row, .folder-empty') && !isDragged(el)).at(-1);
  if (last) last.classList.add(...(grid ? ['drop-after'] : ['drop-after', 'drop-top']));
  else p.zone.classList.add('drop-end');
}

// 占位后面紧跟着的(跳过占位自己和收起来的项)
function skipHidden(el) {
  while (el && (el === drag.el || el.classList.contains('carried'))) el = el.nextElementSibling;
  return el;
}

function movePlaceholder(zone, before, depth) {
  const ph = drag.el;
  before = skipHidden(before);
  if (ph.parentNode === zone && skipHidden(ph.nextElementSibling) === before && depthOf(ph) === depth) return;
  flip(
    flowItems().filter((el) => el !== ph),
    () => {
      zone.insertBefore(ph, before);
      if (depth) ph.style.setProperty('--depth', depth);
      else ph.style.removeProperty('--depth');
    }
  );
}

const atHome = () => drag.el.parentNode === drag.home.parent && skipHidden(drag.el.nextElementSibling) === skipHidden(drag.home.next) && depthOf(drag.el) === drag.home.depth;

// 占位现在的位置换算成 performDrop 要的参数:排在哪一项前面(refId),或者放进哪个文件夹的最后(intoId)
function placeholderTarget() {
  const ph = drag.el;
  let next = ph.nextElementSibling;
  while (next && (isDragged(next) || !next.dataset.kind)) next = next.nextElementSibling;
  if (ph.parentNode.dataset.zone === 'pin' && depthOf(ph) && !(next && depthOf(next))) {
    let folder = ph.previousElementSibling;
    while (folder && folder.dataset.kind !== 'folder') folder = folder.previousElementSibling;
    return { intoId: folder?.dataset.id };
  }
  return { refId: next?.dataset.id };
}

// 拿起来的那一项落下去:位置、宽度、大小、透明度一起用弹簧走到 to,走完 resolve
function land(to) {
  const { lift } = drag;
  const from = { x: drag.x, y: drag.y, w: lift.offsetWidth, scale: drag.scale.value, opacity: 1 };
  const sp = {};
  for (const [k, v] of Object.entries(from)) {
    sp[k] = new Spring(v, SPRING.land, k === 'scale' || k === 'opacity' ? 0.001 : 0.1);
    sp[k].target = to[k] ?? v;
  }
  return new Promise((resolve) => {
    onFrame((dt) => {
      let moving = false;
      for (const s of Object.values(sp)) moving = s.step(dt) || moving;
      lift.style.transform = `translate3d(${sp.x.value}px, ${sp.y.value}px, 0) scale(${sp.scale.value})`;
      lift.style.width = `${sp.w.value}px`;
      lift.style.opacity = Math.max(0, Math.min(1, sp.opacity.value));
      if (!moving) resolve();
      return moving;
    });
  });
}

const onto = (el) => {
  const r = layoutRect(el);
  return { x: r.left, y: r.top, w: r.width, scale: 1 };
};
// 落进别的东西里(嵌套到标签页下、放进文件夹、拖到空间圆点、变成收藏):缩小、淡掉
const fadeAt = (el) => {
  if (!el) return { scale: 0.9, opacity: 0 };
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2 - drag.grabX, y: r.top + r.height / 2 - drag.grabY, scale: 0.6, opacity: 0 };
};

async function drop(cancelled) {
  const d = dragging;
  drag.landing = true;
  document.body.classList.remove('drag-active');
  let p = null;
  if (!cancelled) {
    p = plan(probe());
    applyPlan(p);
  }
  clearMarks();
  let action = null;
  let after = null;
  let to;
  if (p?.space) {
    to = fadeAt(p.space);
    // 移过去之后跟着切到那个空间,看着刚移过去的标签页(和右键「移到空间」一样)。切空间的滑动要等拖拽收尾之后再画
    after = async () => {
      const ids = (d.ids ?? [d.id]).map(Number);
      for (const id of ids) await moveTabToSpace(id, p.space.dataset.space);
      await switchSpace(p.space.dataset.space, ids[0]);
    };
  } else if (live(p) && p.into) {
    to = fadeAt(p.into);
    action = () => performDrop(d, p.zone.dataset.zone, p.ref?.dataset.id, p.into.dataset.id);
  } else if (p?.zone && !live(p)) {
    to = fadeAt(null);
    const intoId = (p.end?.folder ?? p.into)?.dataset.id;
    action = () => performDrop(d, p.zone.dataset.zone, p.ref?.dataset.id, intoId);
  } else {
    // 落在占位上。拖到哪里都不是(或者按了 Esc):占位回到原处,落回去
    if (!p) movePlaceholder(drag.home.parent, drag.home.next, drag.home.depth);
    if (!atHome()) {
      const { refId, intoId } = placeholderTarget();
      const zone = drag.el.parentNode.dataset.zone;
      action = () => performDrop(d, zone, refId, intoId);
    }
    to = onto(drag.el);
  }
  // 改数据出错也要收尾:不然 dragging 一直不清,侧边栏从此不再重画
  try {
    await Promise.all([land(to), action?.()]);
    await refreshTabs();
  } catch (e) {
    console.error(e);
  } finally {
    finish();
  }
  after?.();
}

// 收尾:清掉拖拽状态,重画成数据里的样子;画出来了再拿掉拿起来的那一项(这样不会闪一下空位)
function finish() {
  const { lift } = drag;
  setDragging(null);
  drag = null;
  document.body.classList.remove('drag-on');
  // 多选一起拖的那几项(.dragging)等重画时再去掉:重画要靠它认出哪些是刚放下的,不再给它们播列表过渡(见 render.js 的 measureList)
  const done = () => {
    render();
    if (renderPending) return setTimeout(done, 30);
    for (const el of document.querySelectorAll('.dragging')) el.classList.remove('dragging');
    lift.remove();
  };
  done();
}
