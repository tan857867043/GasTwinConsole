/* js/state/detail-view.js 详情模板纯函数单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js/state/detail-view.js'), 'utf8'), { filename: 'detail-view.js' });
const DV = globalThis.DT_STATE.DetailView;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PH = '—';

test('flowSvg：生成 5 个工艺节点并对节点名转义', () => {
  const svg = DV.flowSvg(esc, PH);
  assert.match(svg, /^<svg class="flow-svg" viewBox="0 0 252 340">/);
  assert.equal((svg.match(/fl-ring/g) || []).length, 5);
  assert.ok(svg.includes('进站总阀') && svg.includes('出站总阀'));
  assert.ok(svg.includes('>' + PH + '<'));
  const custom = DV.flowSvg(esc, PH, ['A<b>']);
  assert.ok(custom.includes('A&lt;b&gt;'));
  assert.equal((custom.match(/fl-ring/g) || []).length, 1);
});

test('kpiHtml：默认 4 项占位 KPI，可注入自定义列表', () => {
  const html = DV.kpiHtml(PH);
  assert.equal((html.match(/class="kpi"/g) || []).length, 4);
  assert.ok(html.includes('进站压力') && html.includes('万Nm³/d'));
  const one = DV.kpiHtml(PH, [{ k: 'X', u: 'U' }]);
  assert.equal((one.match(/class="kpi"/g) || []).length, 1);
});

test('equipmentRows/infoRows：优先站点字段并做转义', () => {
  const rows = DV.equipmentRows({ equipment: [{ name: 'A&B' }, ['C<D']] }, [], esc, PH);
  assert.ok(rows.includes('A&amp;B') && rows.includes('C&lt;D'));
  assert.equal((rows.match(/eq-row/g) || []).length, 2);
  const fallback = DV.equipmentRows({}, [['仅默认']], esc, PH);
  assert.ok(fallback.includes('仅默认'));
  const info = DV.infoRows({ type: '分输站', lon: 108.12, lat: 30.86 }, esc, PH);
  assert.ok(info.includes('分输站') && info.includes('108.1200, 30.8600'));
  assert.equal((info.match(/info-row/g) || []).length, 6);
});

test('alarmRows/trendSvg：事件数回退 3，趋势图网格与占位线完整', () => {
  assert.equal((DV.alarmRows({}, PH).match(/alarm-row/g) || []).length, 3);
  assert.equal((DV.alarmRows({ events: [1, 2, 3, 4, 5] }, PH).match(/alarm-row/g) || []).length, 5);
  const trend = DV.trendSvg(286, 86);
  assert.equal((trend.match(/t-grid/g) || []).length, 3);
  assert.equal((trend.match(/t-line ph/g) || []).length, 2);
  assert.ok(trend.includes('x2="280"'));
  assert.equal(DV.VERSION, 1);
});
