import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MESSAGE_KEYS } from '../src/i18n.js';

// 设置菜单里不再有足迹、落叶两个选择条(按固定默认值运行),只留语言、久未查看的标签页自动关闭、从 Arc 导入
test('设置菜单:没有足迹、落叶的选择条,也不再读存着的 trail、leaves', () => {
  const src = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const menus = src('../src/menus.js');
  assert.doesNotMatch(menus, /trailPicker|leafPicker|storage\.local\.set\(\{ (trail|leaves):/);
  const start = menus.indexOf('export function settingsMenu');
  const body = menus.slice(start, menus.indexOf('\n}\n', start));
  assert.match(body, /archivePicker\(\)/);
  assert.doesNotMatch(src('../sidepanel.js'), /'trail'|'leaves'/);
  assert.doesNotMatch(src('../src/events.js'), /changes\.(trail|leaves)\b/);
  for (const lang of ['zh', 'en']) for (const k of ['footprints', 'footprintsTip', 'footprintsOff', 'leaves', 'leavesTip', 'leavesOff']) assert.ok(!MESSAGE_KEYS[lang].includes(k), `${lang}.${k}`);
});
