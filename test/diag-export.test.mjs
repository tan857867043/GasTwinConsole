/* 诊断包导出纯逻辑单元测试（node:test，零依赖）
   覆盖：对象校验 / 512KB 上限 / 不可序列化（BigInt、循环引用）/ 美化与紧凑降级 /
        文件名时间戳与去重后缀 / 独占写不覆盖既有文件 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  DIAG_MAX_BYTES,
  serializeDiag,
  formatDiagStamp,
  diagFileName,
  writeDiagFile
} = require('../desktop/diag-export.js');

const tmpDir = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('serializeDiag：只接受对象，非对象/数组/null 一律拒绝', () => {
  for (const bad of [null, undefined, 'text', 123, true, ['a'], []]) {
    const r = serializeDiag(bad);
    assert.equal(r.ok, false);
    assert.match(r.error, /诊断数据需为对象/);
  }
  const ok = serializeDiag({ a: 1 });
  assert.equal(ok.ok, true);
  assert.equal(ok.body, '{\n  "a": 1\n}');
  assert.equal(ok.bytes, Buffer.byteLength(ok.body, 'utf8'));
});

test('serializeDiag：紧凑形式超过上限即拒绝，且报错带 KB 数字', () => {
  const big = { blob: 'x'.repeat(DIAG_MAX_BYTES) };
  const r = serializeDiag(big);
  assert.equal(r.ok, false);
  assert.match(r.error, /512 KB/);
  // 边界：恰好在上限内可写
  const small = serializeDiag({ blob: 'x' }, 1024);
  assert.equal(small.ok, true);
  assert.equal(small.bytes <= 1024, true);
});

test('serializeDiag：美化后超限时退回紧凑 JSON（写盘字节数不超上限）', () => {
  // 构造紧凑 ≤ 上限、美化 > 上限的数据：大量短键值对会因缩进放大
  const payload = {};
  for (let i = 0; i < 40; i++) payload['k' + i] = 'v';
  const compactLen = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  const prettyLen = Buffer.byteLength(JSON.stringify(payload, null, 2), 'utf8');
  assert.ok(prettyLen > compactLen, '前提：美化确实更长');
  const max = compactLen + 5;
  assert.ok(prettyLen > max, '前提：美化超过该上限');
  const r = serializeDiag(payload, max);
  assert.equal(r.ok, true);
  assert.equal(r.body, JSON.stringify(payload), '应退回紧凑形式');
  assert.equal(r.bytes <= max, true);
});

test('serializeDiag：循环引用 / BigInt 不可序列化时返回错误而不抛', () => {
  const cyclic = { name: 'x' };
  cyclic.self = cyclic;
  const r1 = serializeDiag(cyclic);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /无法序列化/);
  const r2 = serializeDiag({ n: BigInt(1) });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /无法序列化/);
});

test('formatDiagStamp：YYYYMMDD-HHMMSS 本地时间、两位补零', () => {
  assert.equal(formatDiagStamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102-030405');
  assert.equal(formatDiagStamp(new Date(2026, 11, 31, 23, 59, 59)), '20261231-235959');
  assert.match(formatDiagStamp(new Date()), /^\d{8}-\d{6}$/);
  assert.match(formatDiagStamp(new Date(NaN)), /^\d{8}-\d{6}$/, '非法日期回退当前时间');
});

test('diagFileName：首份无后缀，重复加 -1 / -2', () => {
  assert.equal(diagFileName('20261231-235959', 0), 'diag-20261231-235959.json');
  assert.equal(diagFileName('20261231-235959', 1), 'diag-20261231-235959-1.json');
  assert.equal(diagFileName('20261231-235959', 2), 'diag-20261231-235959-2.json');
});

test('writeDiagFile：写入 dir，同秒重复写不覆盖且返回递进后缀', () => {
  const dir = tmpDir('gastwin-diag-');
  const when = new Date(2026, 5, 7, 8, 9, 10);
  const w1 = writeDiagFile(dir, '{"n":1}', when);
  const w2 = writeDiagFile(dir, '{"n":2}', when);
  const w3 = writeDiagFile(dir, '{"n":3}', when);
  assert.equal(w1.ok, true);
  assert.equal(path.basename(w1.path), 'diag-20260607-080910.json');
  assert.equal(path.basename(w2.path), 'diag-20260607-080910-1.json');
  assert.equal(path.basename(w3.path), 'diag-20260607-080910-2.json');
  assert.equal(path.dirname(w1.path), dir);
  assert.equal(fs.readFileSync(w1.path, 'utf8'), '{"n":1}', '首份内容不被后续写入覆盖');
  assert.equal(fs.readFileSync(w2.path, 'utf8'), '{"n":2}');
  assert.equal(fs.readFileSync(w3.path, 'utf8'), '{"n":3}');
});

test('writeDiagFile：目录为空 / body 非字符串 / 目录不存在 时返回错误不抛', () => {
  assert.equal(writeDiagFile('', '{}').ok, false);
  assert.equal(writeDiagFile(tmpDir('gastwin-diag-'), null).ok, false);
  const missing = path.join(tmpDir('gastwin-diag-'), 'no-such-dir');
  const r = writeDiagFile(missing, '{}');
  assert.equal(r.ok, false);
  assert.match(r.error, /写入诊断包失败/);
});
