import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FROM, fromOwnPage, hasPrefix, isWebUrl, KEY, MSG, PREFIX, RESTORE_WINDOW, restoring } from '../src/protocol.js';

test('KEY:按前缀拼出会话存储的键', () => {
  assert.equal(KEY.space(12), 't:12');
  assert.equal(KEY.alias(12), 'a:12');
  assert.equal(KEY.parent(12), 'c:12');
  assert.equal(KEY.bind('ab12cd34'), 'b:ab12cd34');
  assert.equal(KEY.fresh(12), 'n:12');
});

test('前缀都是单个字符且互不相同(store.js 的 applySession 按第一个字符分发)', () => {
  const prefixes = Object.values(PREFIX);
  assert.ok(prefixes.every((p) => p.length === 1));
  assert.equal(new Set(prefixes).size, prefixes.length);
});

test('hasPrefix', () => {
  assert.equal(hasPrefix('c:5', PREFIX.parent), true);
  assert.equal(hasPrefix('b:x', PREFIX.parent), false);
  assert.equal(hasPrefix('_restore', PREFIX.bind), false);
});

test('restoring:还有没对上的网页才等,新标签页不等,过了时间不等', () => {
  const r = (urls, claimed = {}, boot = Date.now()) => ({ boot, tabs: urls.map((u) => ({ u })), claimed });
  assert.equal(restoring(undefined), true);
  assert.equal(restoring(r(['https://a.com/', 'chrome://newtab/'])), true);
  assert.equal(restoring(r(['https://a.com/', 'chrome://newtab/'], { 0: 5 })), false);
  assert.equal(restoring(r(['https://a.com/'], {}, Date.now() - RESTORE_WINDOW)), false);
});

test('MSG:消息名互不相同', () => {
  assert.equal(new Set(Object.values(MSG)).size, Object.keys(MSG).length);
});

test('fromOwnPage:只认本扩展这几页发来的,问号井号后面的不管', () => {
  const ID = 'abcdefghijklmnopabcdefghijklmnop';
  const s = (url, id = ID) => ({ id, url });
  const pages = FROM[MSG.keepTab];
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/sidepanel.html`), ID, pages), true);
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/welcome.html#move`), ID, pages), true);
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/sidepanel.html?x=1`), ID, FROM[MSG.openDup]), true);
  // 欢迎页只能发 keepTab;命令栏一样都不发
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/welcome.html`), ID, FROM[MSG.openDup]), false);
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/welcome.html`), ID, FROM[MSG.openCommand]), false);
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/command.html?win=3`), ID, pages), false);
  // 网页里的 content script:编号是本扩展的,网址是网页的
  assert.equal(fromOwnPage(s('https://example.com/sidepanel.html'), ID, pages), false);
  // 别的扩展、编号对不上网址、没有网址
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/sidepanel.html`, 'other'), ID, pages), false);
  assert.equal(fromOwnPage(s('chrome-extension://other/sidepanel.html'), ID, pages), false);
  assert.equal(fromOwnPage({ id: ID }, ID, pages), false);
  assert.equal(fromOwnPage(undefined, ID, pages), false);
  assert.equal(fromOwnPage(s(`chrome-extension://${ID}/src/sidepanel.html`), ID, pages), false);
});

test('isWebUrl:只认 http 和 https', () => {
  assert.equal(isWebUrl('https://example.com/a'), true);
  assert.equal(isWebUrl('http://127.0.0.1:8080/'), true);
  for (const u of ['javascript:alert(1)', 'data:text/html,hi', 'chrome://settings', 'file:///etc/hosts', 'chrome-extension://x/a.html', 'about:blank', 'not a url', '', null, 42]) assert.equal(isWebUrl(u), false, String(u));
});
