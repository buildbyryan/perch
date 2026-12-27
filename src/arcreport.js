// 从 Arc 搬家时给人看的两张表(侧边栏的对话框和欢迎页都用):导入前的预览、导入后的对照表和说明。只拼元素,样式各自定
import { h } from './dom.js';
import { t } from './i18n.js';

// 导入前给看的:每个空间几个固定项、几个文件夹,收藏几个
export function preview(arc, grouping) {
  return h(
    'div',
    { class: 'arc-table' },
    grouping && h('p', { class: 'grouping-notice' }, t('arcGroupingNotice')),
    h('p', {}, t('arcPreviewLead', { spaces: arc.spaces.length, favs: arc.favorites })),
    h(
      'table',
      {},
      h('tr', {}, h('th', {}, t('arcColSpace')), h('th', {}, t('arcColPinned')), h('th', {}, t('arcColFolders'))),
      arc.spaces.map((s) => h('tr', {}, h('td', {}, s.name), h('td', {}, String(s.pinned)), h('td', {}, String(s.folders))))
    ),
    h('p', { class: 'note' }, t('arcPreviewNote'))
  );
}

// 导入后的对照表和说明。每个空间一行:两边数目一样只写一个数,不一样写「Arc → 导入后」并标红
export function report(rows, parsed, arc, done) {
  const cell = (r) => (r.ok ? String(r.arc) : h('span', { class: 'diff' }, `${r.arc} → ${r.perch}`));
  const fav = rows[0];
  const bySpace = arc.spaces.map((s, i) => ({ name: s.name, pinned: rows[1 + i * 2], folders: rows[2 + i * 2] }));
  const total = arc.spaces.reduce((n, s) => n + s.pinned, 0);
  const notes = [];
  if (done.opened.length) notes.push(t('arcNoteToday', { n: done.opened.length }));
  if (parsed.nested) notes.push(t('arcNoteNested', { n: parsed.nested }));
  const skipped = Object.entries(parsed.skipped);
  // Arc 侧边栏文件里的项目类型换成人话(没认识的照原样)
  const kind = (k) => (t(`arcKind_${k}`) === `arcKind_${k}` ? k : t(`arcKind_${k}`));
  if (skipped.length) notes.push(t('arcNoteSkipped', { list: skipped.map(([k, n]) => `${kind(k)} × ${n}`).join(', ') }));
  const noColor = arc.spaces.filter((s) => !s.color).map((s) => s.name);
  if (noColor.length) notes.push(t('arcNoteNoColor', { list: noColor.join(', ') }));
  if (parsed.favContainers > 1) notes.push(t('arcNoteProfiles', { n: parsed.favContainers }));
  if (done.dupFavs) notes.push(t('arcNoteDupFavs', { n: done.dupFavs }));
  if (!done.pristine) notes.push(t('arcNoteAppended'));
  return h(
    'div',
    { class: 'arc-table' },
    h('p', { class: 'sum' }, t('arcSummary', { spaces: arc.spaces.length, favs: arc.favorites, pinned: total })),
    // 收藏是所有空间共用的,单独一行写在表格上面
    h('p', { class: 'fav' + (fav.ok ? '' : ' bad') }, t('arcFavLine'), cell(fav), fav.ok ? ' ✓' : ' ✗'),
    h(
      'table',
      {},
      h('tr', {}, h('th', {}, t('arcColSpace')), h('th', {}, t('arcColPinned')), h('th', {}, t('arcColFolders')), h('th', {})),
      bySpace.map((s) => {
        const ok = s.pinned.ok && s.folders.ok;
        return h('tr', { class: ok ? '' : 'bad' }, h('td', { title: s.name }, s.name), h('td', {}, cell(s.pinned)), h('td', {}, cell(s.folders)), h('td', {}, ok ? '✓' : '✗'));
      })
    ),
    notes.map((n) => h('p', { class: 'note' }, n))
  );
}
