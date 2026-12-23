/* ==========================================================================
   诊断包导出（S-02 链路面板）· 纯逻辑与落盘
   --------------------------------------------------------------------------
   边界：
     · payload 只接受对象（非 null / 非数组），序列化结果 UTF-8 字节数 ≤ 512 KB
     · 文件名与目录由调用方（主进程）给定，格式固定 diag-YYYYMMDD-HHMMSS.json，
       同秒重复写入时加 -1 / -2 … 后缀，绝不覆盖既有诊断包（flag 'wx'）
     · 任何失败都返回 {ok:false,error}，不抛异常
   被 desktop/main.js（app:export-diag）与 test/diag-export.test.mjs 共用。
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');

const DIAG_MAX_BYTES = 512 * 1024;
const DIAG_DEDUP_MAX = 100;

function diagMaxLabel(maxBytes) {
  return Math.round(maxBytes / 1024) + ' KB';
}

// 把一个值序列化成诊断包正文：先校验紧凑形式 ≤ 上限，美化后超限则退回紧凑形式
function serializeDiag(payload, maxBytes) {
  const max = maxBytes == null ? DIAG_MAX_BYTES : maxBytes;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: '非法参数：诊断数据需为对象' };
  }
  let compact;
  try { compact = JSON.stringify(payload); } catch (e) { compact = null; }
  if (typeof compact !== 'string') return { ok: false, error: '非法参数：诊断数据无法序列化' };
  if (Buffer.byteLength(compact, 'utf8') > max) {
    return { ok: false, error: '非法参数：诊断数据超过 ' + diagMaxLabel(max) + ' 上限' };
  }
  let body = compact;
  try {
    const pretty = JSON.stringify(payload, null, 2);
    if (typeof pretty === 'string' && Buffer.byteLength(pretty, 'utf8') <= max) body = pretty;
  } catch (e) { /* 美化失败用紧凑形式 */ }
  return { ok: true, body, bytes: Buffer.byteLength(body, 'utf8') };
}

// 本机时间戳 YYYYMMDD-HHMMSS（本地时区，文件名只依赖主进程时钟）
function formatDiagStamp(d) {
  const t = d instanceof Date && !isNaN(d.getTime()) ? d : new Date();
  const p2 = n => String(n).padStart(2, '0');
  return '' + t.getFullYear() + p2(t.getMonth() + 1) + p2(t.getDate()) +
    '-' + p2(t.getHours()) + p2(t.getMinutes()) + p2(t.getSeconds());
}

function diagFileName(stamp, index) {
  const i = Number(index) || 0;
  return 'diag-' + stamp + (i > 0 ? '-' + i : '') + '.json';
}

// 写入 dir：独占创建（'wx'）避免同秒覆盖；EEXIST 时递增后缀直到 DIAG_DEDUP_MAX
function writeDiagFile(dir, body, date) {
  const base = String(dir || '');
  if (!base) return { ok: false, error: '诊断包目录不可用' };
  if (typeof body !== 'string') return { ok: false, error: '诊断数据为空' };
  const stamp = formatDiagStamp(date);
  for (let i = 0; i <= DIAG_DEDUP_MAX; i++) {
    const name = diagFileName(stamp, i);
    const file = path.join(base, name);
    try {
      fs.writeFileSync(file, body, { encoding: 'utf8', flag: 'wx' });
      return { ok: true, path: file, name };
    } catch (e) {
      if (e && e.code === 'EEXIST') continue;
      return { ok: false, error: '写入诊断包失败' };
    }
  }
  return { ok: false, error: '写入诊断包失败：同名文件过多' };
}

module.exports = {
  DIAG_MAX_BYTES,
  DIAG_DEDUP_MAX,
  serializeDiag,
  formatDiagStamp,
  diagFileName,
  writeDiagFile
};
