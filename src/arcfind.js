// 自动找 Arc 的东西(只在 Mac 上,欢迎页用):用户在 Chrome 里给 Perch 打开「允许访问文件网址」以后,扩展页面能直接读本机文件(file://)。
// 不知道用户名:列出 /Users 下的文件夹,挨个看哪个里面有 Arc 的侧边栏文件(别的用户的「资源库」读不了,自然跳过)。
// 只读,不改任何文件。测试时用 chrome.storage.local 的 devArcRoot 换掉 /Users(指到一个假的目录树)。
// 读目录用 XMLHttpRequest:Chrome 把 file:// 的目录显示成一页 HTML,每一项是一行 addRow("名字", "网址里的名字", 是不是文件夹, ...)

const ARC = 'Library/Application%20Support/Arc/';
// /Users 下面不是用户的文件夹
const NOT_USERS = new Set(['Shared', 'Guest', 'Deleted Users']);

export const fileAccess = () => new Promise((ok) => chrome.extension.isAllowedFileSchemeAccess(ok));
export const isMac = () => /Mac/.test(navigator.platform);

// 读一个本机文件或目录。读不到(没有、没权限、没打开开关)返回 null
function read(url, type = 'text') {
  return new Promise((ok) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.responseType = type;
    x.onload = () => ok(x.response ?? null);
    x.onerror = () => ok(null);
    try {
      x.send();
    } catch {
      ok(null);
    }
  });
}

// 目录里的项:[{ name, path(网址里的写法), dir }]
export function parseListing(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/addRow\("((?:[^"\\]|\\.)*)","((?:[^"\\]|\\.)*)",(\d)/g)) {
    try {
      out.push({ name: JSON.parse(`"${m[1]}"`), path: JSON.parse(`"${m[2]}"`), dir: m[3] === '1' });
    } catch {}
  }
  return out;
}
const listDir = async (url) => parseListing(await read(url));
// 读 Arc 存的图标(arcicons.js)也用这两个
export { listDir, read as readLocal };
const root = async () => (await chrome.storage.local.get('devArcRoot')).devArcRoot ?? 'file:///Users/';

// 找 Arc 的侧边栏文件:[{ user(/Users 下的文件夹名), home(Arc 文件夹的网址), text }],一个都没有是空的。
// 正常只读得到自己的(别的用户的「资源库」只有他自己能读);万一读到了好几份,不替用户猜是哪一份,由欢迎页让他选
export async function findArc() {
  const base = await root();
  const users = (await listDir(base)).filter((e) => e.dir && !e.name.startsWith('.') && !NOT_USERS.has(e.name));
  const found = [];
  for (const u of users) {
    const home = `${base}${u.path.replace(/\/?$/, '/')}${ARC}`;
    const text = await read(home + 'StorableSidebar.json');
    if (text) found.push({ user: u.name, home, text });
  }
  return found;
}

// Arc 里装过的扩展:[{ id, name, icon(图片的 blob 网址,没有为 null) }],按名字排。
// Arc 的浏览器资料在 Arc 文件夹的 User Data 里,每个资料一个文件夹(Default、Profile 1……),扩展在各自的 Extensions 里,
// 一个扩展一个文件夹(32 个 a–p 的字母),里面按版本分。只要从 Chrome 应用商店装的(manifest 里的 update_url 指向 Google),
// Arc 自带的、用户自己从文件夹装的不算。这个目录结构是按 Chrome 的惯例推断的,读不到就是空的
export async function arcExtensions(home) {
  const data = `${home}User%20Data/`;
  const profiles = (await listDir(data)).filter((e) => e.dir && (e.name === 'Default' || /^Profile \d+$/.test(e.name)));
  const found = new Map();
  for (const p of profiles) {
    const dir = `${data}${p.path.replace(/\/?$/, '/')}Extensions/`;
    for (const e of await listDir(dir)) {
      if (!e.dir || !/^[a-p]{32}$/.test(e.name) || found.has(e.name)) continue;
      const versions = (await listDir(`${dir}${e.name}/`)).filter((v) => v.dir);
      const v = versions.at(-1);
      if (!v) continue;
      const at = `${dir}${e.name}/${v.path.replace(/\/?$/, '/')}`;
      const ext = await describe(at, e.name);
      if (ext) found.set(e.name, ext);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function describe(at, id) {
  let m;
  try {
    m = JSON.parse(await read(at + 'manifest.json'));
  } catch {
    return null;
  }
  if (!/google\.com/.test(m?.update_url ?? '') || m.theme) return null;
  const name = await message(at, m, m.name);
  if (!name) return null;
  const sizes = Object.keys(m.icons ?? {})
    .map(Number)
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  const size = sizes.find((n) => n >= 48) ?? sizes.at(-1);
  const blob = size ? await read(at + m.icons[size].replace(/^\//, ''), 'blob') : null;
  return { id, name, icon: blob?.size ? URL.createObjectURL(blob) : null };
}

// 名字写成 __MSG_xxx__ 的,到 _locales 里按界面语言找(找不到用默认语言),键不分大小写
async function message(at, m, text) {
  const key = /^__MSG_(.+)__$/.exec(text ?? '')?.[1];
  if (!key) return text;
  const ui = chrome.i18n.getUILanguage().replace('-', '_');
  for (const lang of [...new Set([ui, ui.split('_')[0], m.default_locale].filter(Boolean))]) {
    let msgs;
    try {
      msgs = JSON.parse(await read(`${at}_locales/${lang}/messages.json`));
    } catch {
      continue;
    }
    const hit = Object.entries(msgs ?? {}).find(([k]) => k.toLowerCase() === key.toLowerCase());
    if (hit?.[1]?.message) return hit[1].message;
  }
  return null;
}
