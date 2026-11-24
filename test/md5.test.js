import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { md5 } from '../src/md5.js';

test('md5:RFC 1321 附录里的测试向量', () => {
  const vectors = {
    '': 'd41d8cd98f00b204e9800998ecf8427e',
    a: '0cc175b9c0f1b6a831c399e269772661',
    abc: '900150983cd24fb0d6963f7d28e17f72',
    'message digest': 'f96b697d7cb7938d525a2f31aaf161d0',
    abcdefghijklmnopqrstuvwxyz: 'c3fcd3d76192e4007dfb496cca67e13b',
    ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789: 'd174ab98d277d9f5a5611c2c9f419d9f',
    '12345678901234567890123456789012345678901234567890123456789012345678901234567890': '57edf4a22be3c955ac49da2e2107b67a',
  };
  for (const [text, hex] of Object.entries(vectors)) assert.equal(md5(text), hex, JSON.stringify(text));
});

test('md5:和 node 自带的一样(长度 0–130 跨过补位的边界,加上中文、emoji、Arc 那种大写 UUID)', () => {
  const ref = (s) => createHash('md5').update(s, 'utf8').digest('hex');
  for (let n = 0; n <= 130; n++) {
    const s = Array.from({ length: n }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join('');
    assert.equal(md5(s), ref(s), `长度 ${n}`);
  }
  for (const s of ['空间 Space', '🦊🦊🦊', 'é', '0A1B2C3D-4E5F-6789-ABCD-EF0123456789', 'x'.repeat(1000)]) assert.equal(md5(s), ref(s), s);
});
