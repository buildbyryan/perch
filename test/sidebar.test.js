import assert from 'node:assert/strict';
import { test } from 'node:test';

// 用真实的 bindKeys 模拟焦点切换。原生 Tab 顺序和按钮回车行为另在浏览器中检查。
test('虚拟选中收藏后把焦点移到折叠按钮，回车不打开原收藏也不拦截按钮', async (t) => {
  const controls = new Map();
  const element = (id) => {
    const handlers = {};
    const el = {
      id, handlers, addEventListener: (name, cb) => (handlers[name] = cb),
      closest: () => null, blur() {}, scrollIntoView() {},
    };
    controls.set('#' + id, el);
    return el;
  };
  const button = element('pins-toggle-area');
  const search = element('search');
  element('dlg');
  const doc = element('document');
  const fav = element('favorite');
  const classes = new Set();
  let opened = 0, prevented = false;
  fav.dataset = { id: 'favorite', kind: 'fav' };
  fav.offsetParent = doc;
  fav.click = () => opened++;
  fav.classList = {
    add: (...names) => names.forEach((name) => classes.add(name)),
    remove: (...names) => names.forEach((name) => classes.delete(name)),
  };
  doc.documentElement = {};
  doc.querySelector = (sel) => controls.get(sel);
  doc.querySelectorAll = (sel) => sel.startsWith('#favs') || (sel === '.kb-focus' && classes.has('kb-focus')) ? [fav] : [];
  const win = {};
  win.top = win;
  for (const [k, value] of Object.entries({ window: win, document: doc, addEventListener() {}, setInterval() {} })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, k);
    t.after(() => saved ? Object.defineProperty(globalThis, k, saved) : delete globalThis[k]);
    globalThis[k] = value;
  }
  const { bindKeys } = await import('../src/keys.js');
  bindKeys();
  search.handlers.keydown({ key: 'ArrowDown', target: search, preventDefault() {} });
  assert.equal(classes.has('kb-focus'), true);
  button.handlers.focus?.({ target: button });
  doc.handlers.keydown({ key: 'Enter', target: button, preventDefault: () => (prevented = true) });
  assert.equal(opened, 0);
  assert.equal(prevented, false);
  assert.equal(classes.has('kb-focus'), false);
});
