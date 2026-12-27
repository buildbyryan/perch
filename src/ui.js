// 提示条、撤销栈、右键菜单的外壳和对话框。

import { $, h, icon } from './dom.js';
import { t } from './i18n.js';
import { COLORS } from './store.js';

let toastTimer;
// 底部提示条;给了 action 就带一个按钮(比如「撤销」)
// opts.ms:停多久(默认有按钮 8 秒、没有 2 秒);opts.wrap:文字放不下时换行(默认一行,放不下用省略号);
// opts.light:轻的样式(小字、宽度跟着字、按钮只是一段字),日常可撤销的操作用(见 pushUndo)
// 轻提示:鼠标停在上面时不消失,移开后再停 1.5 秒(别的提示照旧按时消失)
export function toast(text, action, run, opts = {}) {
  const el = $('#toast');
  el.replaceChildren(h('span', {}, text), ...(action ? [h('button', { onclick: () => ((el.hidden = true), run()) }, action)] : []));
  el.classList.toggle('wrap', !!opts.wrap);
  el.classList.toggle('light', !!opts.light);
  // 上一条还没消失就换成这一条(比如提示还在时按了 ⌘Z):弹出动画重新播一次,不是原地突然变形
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
  el.hidden = false;
  const hide = (ms) => {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), ms);
  };
  el.onmouseenter = opts.light ? () => clearTimeout(toastTimer) : null;
  el.onmouseleave = opts.light ? () => hide(1500) : null;
  // 鼠标本来就停在提示条上时来了新的一条(比如悬停时按了 ⌘Z):先不计时,等移开
  if (opts.light && el.matches(':hover')) return clearTimeout(toastTimer);
  hide(opts.ms ?? (action ? 8000 : 2000));
}

// 可撤销的操作都进这个栈:提示条上的「撤销」和 Ctrl/Cmd+Z 走同一条路,后做的先撤。
// 提示条默认是轻的、3 秒消失(消失以后照样能按 Ctrl/Cmd+Z 撤销);opts 传给 toast,从 Arc 导入、恢复这种大操作用原来的样式和时长
const undoStack = [];
export function pushUndo(text, run, opts = { light: true, ms: 3000 }, canUndo) {
  const entry = { run, canUndo, time: Date.now() };
  undoStack.push(entry);
  if (undoStack.length > 30) undoStack.shift();
  toast(text, t('undo'), () => undo(entry), opts);
}
// entry 为空 = 按了 Ctrl/Cmd+Z:撤销最近的一步。
// 在浏览器自己的标签栏里关掉的标签页不经过这个栈,所以先看浏览器的「最近关闭」:比栈顶更晚关掉的,先恢复它
export async function undo(entry) {
  // 等待确认时不允许同一条提示和快捷键同时执行。取消后可重试。
  const next = entry ?? undoStack.at(-1);
  if (!next?.canUndo) return performUndo(entry);
  if (next.pending) return;
  next.pending = true;
  try {
    await performUndo(entry);
  } finally {
    next.pending = false;
  }
}
async function performUndo(entry) {
  if (!entry) {
    entry = undoStack.at(-1);
    const [closed] = await chrome.sessions.getRecentlyClosed().catch(() => []);
    // lastModified 是秒;侧边栏自己关掉的标签页,关闭时间不会晚于它那一步的记录时间
    if (closed?.tab && closed.lastModified * 1000 > (entry?.time ?? 0)) {
      await chrome.sessions.restore(closed.tab.sessionId).catch(() => {});
      return toast(t('restored', { title: closed.tab.title || closed.tab.url }), null, null, { light: true });
    }
  }
  if (!entry) return toast(t('nothingToUndo'), null, null, { light: true });
  if (entry.canUndo) {
    if (undoStack.at(-1) !== entry || !(await entry.canUndo())) return;
    if (undoStack.at(-1) !== entry) return;
  }
  // 同一步被撤销了两次(按 ⌘Z 等待时又点了提示条上的「撤销」):第二次什么都不做,也不误删栈里别的项
  const i = undoStack.indexOf(entry);
  if (i < 0) return;
  undoStack.splice(i, 1);
  await entry.run();
  toast(t('undone'), null, null, { light: true });
}

// 返回有没有复制上
export async function copyText(text, done) {
  let ok = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 面板没拿到焦点时 Clipboard API 会拒绝,退回老办法。对话框开着时它外面的页面选不中,要放进对话框里
    const ta = h('textarea', { value: text, style: 'position:fixed;opacity:0' });
    ($('dialog[open]') ?? document.body).append(ta);
    ta.select();
    ok = document.execCommand('copy');
    ta.remove();
  }
  if (done && ok) toast(done);
  return ok;
}

export function hideMenu() {
  $('#menu').hidden = true;
}

// items: [{ label, run, danger? } | { header } | { el } | '-' | 假值(跳过)]
export function showMenu(e, items) {
  e.preventDefault();
  const menu = $('#menu');
  // 哪个按钮打开的菜单(样式里用),由调用方在之后设置
  delete menu.dataset.from;
  // 条件不满足的项是 false;分隔线不出现在开头、结尾,也不连着出现
  const list = items.filter(Boolean).filter((it, i, all) => it !== '-' || (i > 0 && i < all.length - 1 && all[i + 1] !== '-'));
  menu.replaceChildren(
    ...list.map((it) => {
      if (it === '-') return h('hr');
      if (it.header) return h('div', { class: 'menu-head' }, it.header);
      // 自己画的一整行(比如足迹个数的选择条)
      if (it.el) return it.el;
      // 图标:icon 是内置图标名,img 是图片地址(比如网站图标);note 是右侧的灰色小字
      const ico = it.img ? h('img', { class: 'i', src: it.img, alt: '' }) : it.icon && icon(it.icon);
      if (ico && it.color) ico.style.color = it.color;
      return h(
        'button',
        // disabled:显示但点不了,置灰;不用原生 disabled 属性,否则鼠标提示(说明为什么不能用)出不来
        {
          class: it.disabled ? 'disabled' : it.danger ? 'danger' : it.link && 'link',
          title: it.title,
          'aria-disabled': it.disabled ? 'true' : null,
          onclick: () => it.disabled || (hideMenu(), it.run()),
        },
        ico || h('span', { class: 'i' }),
        h('span', { class: 'label' }, it.label),
        it.note && h('span', { class: 'note' }, it.note)
      );
    })
  );
  menu.hidden = false;
  // 用 offsetWidth/Height:弹出动画还在缩放时,getBoundingClientRect 量到的尺寸偏小,菜单会超出侧边栏被裁掉
  menu.style.left = Math.max(4, Math.min(e.clientX, innerWidth - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(e.clientY, innerHeight - menu.offsetHeight - 4)) + 'px';
}

// close() 会先清掉 open，再异步触发 close。在上一次请求完成前不能复用同一个对话框。
let dialogPending = false;

// fields: [{key,label,value}];color 非空时显示颜色选择。取消返回 null。
// opts.body:标题下面放的一块内容(比如导入时的统计表);opts.cancel 为 false 时只有确定按钮
export function ask(title, fields, color, okLabel = t('save'), { body, cancel = true } = {}) {
  if (dialogPending) return Promise.resolve(null);
  dialogPending = true;
  return new Promise((resolve) => {
    const dlg = $('#dlg');
    const inputs = {};
    let picked = color;
    const swatches =
      color &&
      h(
        'div',
        { class: 'swatches' },
        COLORS.map((c) =>
          h('button', {
            type: 'button',
            class: 'swatch' + (c === color ? ' on' : ''),
            style: `background:${c};color:${c}`,
            onclick: (e) => {
              picked = c;
              for (const s of e.currentTarget.parentNode.children) s.classList.toggle('on', s === e.currentTarget);
            },
          })
        )
      );
    dlg.replaceChildren(
      h(
        'form',
        { method: 'dialog' },
        h('h3', {}, title),
        body,
        fields.map((f) => h('label', {}, f.label, (inputs[f.key] = h('input', { type: 'text', value: f.value ?? '', placeholder: f.placeholder ?? '', required: !f.optional })))),
        swatches,
        h(
          'div',
          { class: 'btns' },
          cancel && h('button', { type: 'button', onclick: () => dlg.close('cancel') }, t('cancel')),
          h('button', { value: 'ok', class: 'primary' }, okLabel)
        )
      )
    );
    dlg.returnValue = '';
    dlg.addEventListener(
      'close',
      () => {
        if (dlg.returnValue !== 'ok') return resolve(null);
        const out = { color: picked };
        for (const [k, input] of Object.entries(inputs)) out[k] = input.value.trim();
        resolve(out);
      },
      { once: true }
    );
    dlg.showModal();
    // 有输入框时选中第一个;没有输入框、内容里有能滚的统计表(从 Arc 导入)时先聚焦主按钮,不让那块能滚的区域拿到焦点、带一圈焦点框;别的(删空间、恢复到导入之前)照旧焦点在“取消”,回车不会直接执行
    if (fields.length) Object.values(inputs)[0]?.select(); else if (body?.matches?.('.arc-table, :has(.arc-table)')) dlg.querySelector('.btns .primary')?.focus();
  }).finally(() => { dialogPending = false; });
}

// 搜索框平时收起来(顶部只有空间名那一行的放大镜),要用时展开并聚焦。
// 框里还有搜索词时不收,免得过滤着的列表突然没了来由
export function openSearch() {
  document.body.classList.add('searching');
  $('#search').focus();
}
export function closeSearch() {
  if ($('#search').value) return;
  document.body.classList.remove('searching');
  $('#search').blur();
}
