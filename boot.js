// 打开侧边栏时先把上次的样子显示出来(render.js 存的快照),真正的数据读好后会整体重画。
// 这是普通脚本而不是模块,在页面解析到这里时立刻执行,比模块和异步读取都早。
// 被嵌在网页里(悬浮条,见 inpage.js)时:整页先藏起来(不占位、点不到),快照也先不画;
// 握手通过后 sidepanel.js 再把整页放出来、调 paintSnapshot 画快照。握手不通过就一直藏着、清空,什么都不画
function paintSnapshot() {
  try {
    const snap = JSON.parse(localStorage.getItem('snapshot'));
    if (!snap) return;
    for (const [id, html] of Object.entries(snap.html)) document.getElementById(id).innerHTML = html;
    document.documentElement.style.setProperty('--accent', snap.accent);
    document.getElementById('favs').style.setProperty('--cols', snap.cols);
    const pinsToggle = document.getElementById('pins-toggle-area');
    pinsToggle.dataset.emoji = snap.emoji ?? '';
    pinsToggle.setAttribute('aria-expanded', String(!snap.pinsCollapsed));
    document.getElementById('pins').classList.toggle('pins-collapsed', !!snap.pinsCollapsed);
    if (snap.lang) document.documentElement.lang = snap.lang;
    const text = snap.text || {};
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = text[el.dataset.i18n] ?? el.textContent;
    for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = text[el.dataset.i18nTitle] ?? el.title;
    for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = text[el.dataset.i18nPlaceholder] ?? el.placeholder;
  } catch {}
}
if (window.top !== window) document.documentElement.style.setProperty('display', 'none', 'important');
else paintSnapshot();
