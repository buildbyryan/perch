import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseListing } from '../src/arcfind.js';

test('parseListing:读 Chrome 显示 file:// 目录的那页,认出每一项的名字、网址里的写法、是不是文件夹', () => {
  // Chrome 156 实际给的样子(页面开头那段 function addRow(...) 的定义不是项)
  const html = [
    'function addRow(name, url, isdir,',
    '<script>addRow("Shared","Shared",1,64,"64 B",1767225600,"1/1/26, 12:00:00 AM");</script>',
    '<script>addRow("Application Support","Application%20Support",1,96,"96 B",1767225600,"1/1/26, 12:00:00 AM");</script>',
    '<script>addRow("say \\"hi\\".json","say%20%22hi%22.json",0,12,"12 B",1767225600,"1/1/26, 12:00:00 AM");</script>',
  ].join('\n');
  assert.deepEqual(parseListing(html), [
    { name: 'Shared', path: 'Shared', dir: true },
    { name: 'Application Support', path: 'Application%20Support', dir: true },
    { name: 'say "hi".json', path: 'say%20%22hi%22.json', dir: false },
  ]);
  assert.deepEqual(parseListing(null), []);
});
