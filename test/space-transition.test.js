import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isPristine, mergeArc, parseArc, startsGrouping } from '../src/arc.js';

const fixture = (name) => parseArc(JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')));
const single = fixture('arc-sample');
const batch = fixture('arc-complex');
const personal = { id: 'personal', name: 'Personal', pinned: [] };
const empty = { spaces: [personal], favorites: [], activeSpaceId: personal.id };
const used = { ...empty, favorites: [{ id: 'fav', url: 'https://example.com' }] };
const multi = { ...empty, spaces: [personal, { id: 'work', name: 'Work', pinned: [] }] };

test('没有收藏或固定项的“不记录历史”空间也要保留，导入一个空间前先提示分组', () => {
  const before = { ...empty, spaces: [{ ...personal, noHistory: true }] };
  assert.equal(isPristine(before), false);
  for (const parsed of [single, batch]) {
    assert.equal(startsGrouping(before, parsed), true);
    const { state } = mergeArc(before, parsed, { uid: () => crypto.randomUUID(), colors: ['#6b7cff'] });
    assert.deepEqual(state.spaces[0], before.spaces[0]);
    assert.equal(state.activeSpaceId, personal.id);
    assert.equal(state.spaces.length, 1 + parsed.spaces.length);
  }
});

test('Arc 分组提示与合并结果一致，首次安装、已有收藏或固定项、多空间分别判断', () => {
  const pinned = { ...empty, spaces: [{ ...personal, pinned: used.favorites }] };
  for (const state of [undefined, { spaces: [] }, empty, used, pinned, multi]) {
    const before = state?.spaces.length ? state : empty;
    for (const parsed of [single, batch]) {
      const { state: after } = mergeArc(before, parsed, { uid: () => crypto.randomUUID(), colors: ['#6b7cff'] });
      assert.equal(startsGrouping(state, parsed), before.spaces.length === 1 && after.spaces.length > 1);
    }
  }
});

test('Arc 预览后其他窗口退回单空间，未确认分组就不写入或打开标签页', async (t) => {
  // 模拟扩展存储。故意不提供 tabs 接口，拒绝路径若尝试打开网页，测试也会失败。
  const writes = [];
  let current = used;
  globalThis.window = {};
  globalThis.document = { addEventListener() {} };
  globalThis.chrome = { storage: {
    local: { get: async () => ({ state: current }), set: async (data) => writes.push(data) },
    onChanged: { addListener() {} },
  } };
  t.after(() => {
    delete globalThis.chrome;
    delete globalThis.document;
    delete globalThis.window;
  });
  const { moveArc } = await import('../src/arcmove.js');
  assert.equal(await moveArc(batch, { previewPristine: false, groupingConfirmed: startsGrouping(multi, batch) }), null);
  assert.equal(await moveArc(single, { previewPristine: false }), null);
  // 同样都从一变多，但替换和追加两种模式不能共用确认。
  assert.equal(await moveArc(batch, { previewPristine: true, groupingConfirmed: true }), null);
  current = empty;
  assert.equal(await moveArc(single, { previewPristine: false, groupingConfirmed: true }), null);
  assert.deepEqual(writes, []);
  current = used;
  await moveArc(single, { previewPristine: false, groupingConfirmed: true });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].state.spaces.length, 2);
  assert.deepEqual(writes[0].stateBeforeArcImport, used);
});

test('共享对话框一次确认只放行一个请求，等待 close 事件时也不接受新请求', async (t) => {
  const dlg = Object.assign(new EventTarget(), {
    replaceChildren(form) { this.form = form; },
    showModal() { this.open = true; },
  });
  globalThis.window = {};
  globalThis.document = {
    addEventListener() {},
    querySelector: () => dlg,
    createElement: () => ({ addEventListener() {}, setAttribute() {}, append() {} }),
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const { ask } = await import('../src/ui.js');
  const first = ask('新建空间', [], null);
  const original = dlg.form;
  const second = ask('导入', [], null);
  assert.equal(dlg.form, original);
  dlg.open = false;
  dlg.returnValue = 'ok';
  const third = ask('第二次导入', [], null);
  assert.equal(dlg.form, original);
  dlg.dispatchEvent(new Event('close'));
  assert.deepEqual(await Promise.all([first, second, third]), [{ color: null }, null, null]);
  const retry = ask('重新导入', [], null);
  assert.notEqual(dlg.form, original);
  dlg.open = false;
  dlg.returnValue = 'cancel';
  dlg.dispatchEvent(new Event('close'));
  assert.equal(await retry, null);
});
