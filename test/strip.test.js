// 网页左边的悬浮条(inpage.js)里判断 iframe 能不能用、能不能重建的那几个纯函数。
// inpage.js 是 content script,不能用模块:这里按注释标记把那一段原样取出来执行
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const src = readFileSync(new URL('../inpage.js', import.meta.url), 'utf8');
const start = src.indexOf('// ---------- 判断 iframe 能不能用');
const end = src.indexOf('// ---------- 纯函数到此为止');
assert.ok(start > 0 && end > start, 'inpage.js 里找不到纯函数那一段的标记');
const S = new Function(`${src.slice(start, end)}; return { FRESH, PING_WAIT, INTENT, INTENT_CARRY, CHECK_EVERY, REBUILD_MAX, REBUILD_WINDOW, REBUILD_GAP, healthyAt, intentAlive, rebuildPlan };`)();

test('悬浮条:iframe 报过到、1 秒内问过它、问了以后回过话,才算活着', () => {
  // 1000 问,1003 回
  assert.equal(S.healthyAt(true, 1003, 1000, 1120), true, '问了马上回:算');
  assert.equal(S.healthyAt(true, 1003, 1000, 1000 + S.FRESH - 1), true);
  assert.equal(S.healthyAt(true, 1003, 1000, 1000 + S.FRESH), false, '问是 1 秒以前的事了:不算,要再问');
  assert.equal(S.healthyAt(true, 999, 1000, 1050), false, '回话在问之前(问了还没回,可能已经崩了):不算');
  assert.equal(S.healthyAt(false, 1003, 1000, 1010), false, '没报到:不算');
  assert.equal(S.healthyAt(true, -Infinity, -Infinity, 5), false, '从没问过、没回过:不算');
});

test('悬浮条:用户要滑出的意思,停左边缘的看鼠标在不在,其余的 1 秒内有效', () => {
  const now = 10000;
  assert.equal(S.intentAlive(null, now, true), false);
  assert.equal(S.intentAlive({ hover: true, until: 0 }, now, true), true, '鼠标还在左边缘:不看时间');
  assert.equal(S.intentAlive({ hover: true, until: now + 999 }, now, false), false, '鼠标离开了左边缘:作废');
  assert.equal(S.intentAlive({ pin: true, until: now + 1 }, now, false), true, '点图标、快捷键:还没过期');
  assert.equal(S.intentAlive({ pin: true, until: now }, now, true), false, '点图标、快捷键:过期了(和鼠标在哪无关)');
  assert.equal(S.INTENT, 1000);
  assert.ok(S.INTENT_CARRY > S.INTENT, '从别的标签页点过来的:新网页里的 iframe 要先载入,多等一会儿');
});

test('悬浮条:重建预算,一分钟最多 3 次、两次至少隔 1 秒', () => {
  assert.deepEqual(S.rebuildPlan([], 5000), { ok: true, wait: 0, recent: [] });
  // 上一次在 0.4 秒前:还要等 0.6 秒
  assert.deepEqual(S.rebuildPlan([4600], 5000), { ok: true, wait: 600, recent: [4600] });
  // 上一次在 2 秒前:不用等
  assert.equal(S.rebuildPlan([3000], 5000).wait, 0);
  // 一分钟里已经 3 次:不能再自动重建
  const three = [1000, 2000, 3000];
  assert.equal(S.rebuildPlan(three, 4000).ok, false);
  // 最早那次过了一分钟:又能重建,过期的从记录里去掉
  const later = S.rebuildPlan(three, 1000 + S.REBUILD_WINDOW);
  assert.equal(later.ok, true);
  assert.deepEqual(later.recent, [2000, 3000]);
  assert.equal(S.REBUILD_MAX, 3);
  assert.equal(S.REBUILD_GAP, 1000);
});

test('悬浮条:开着期间每 2 秒查一次,滑出前问了 1.5 秒不回算坏', () => {
  assert.equal(S.CHECK_EVERY, 2000);
  assert.equal(S.PING_WAIT, 1500);
  assert.ok(S.PING_WAIT < S.CHECK_EVERY);
});
