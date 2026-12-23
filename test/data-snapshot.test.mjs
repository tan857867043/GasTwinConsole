/* js/state/data-snapshot.js 数据快照入口单元测试（node:test，零依赖）
   覆盖：白名单字段归一化、LIVE 默认标记与 DEMO 保留、原子拒绝非法/越界/未知站/重复站、
        事件校验、纯函数性（不改 meta/raw）、knownIds 校验。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/state/data-snapshot.js'), 'utf8');
vm.runInThisContext(SRC, { filename: 'js/state/data-snapshot.js' });
const DS = globalThis.DT_STATE.DataSnapshot;

const baseMeta = () => ({
  project: '川渝输气管网数字孪生', version: '1.0.0', dataMode: 'DEMO', dataLabel: '演示数据',
  source: '演示样例', updated: '2026-11-25'
});

test('合法快照归一化并标记 LIVE，不修改入参', () => {
  const meta = baseMeta();
  const raw = {
    meta: { updated: '2026-12-24', version: '1.1.0' },
    stations: [
      { id: 'pj', pIn: 6.1, flow: 66.2, status: 'alarm', events: [{ level: 'warn', time: '10:00', text: '壓力波動' }] },
      { id: 'dk', status: 'normal' }
    ]
  };
  const m0 = JSON.stringify(meta), r0 = JSON.stringify(raw);
  const res = DS.normalize(meta, raw, ['pj', 'dk', 'zx']);
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.equal(JSON.stringify(meta), m0, '不得修改 meta');
  assert.equal(JSON.stringify(raw), r0, '不得修改 raw');
  assert.equal(res.meta.dataMode, 'LIVE');
  assert.equal(res.meta.dataLabel, '实时数据');
  assert.equal(res.meta.updated, '2026-12-24');
  assert.equal(res.meta.version, '1.1.0');
  assert.equal(res.meta.project, '川渝输气管网数字孪生', '未覆盖字段保留');
  assert.deepEqual(res.stations, [
    { id: 'pj', patch: { pIn: 6.1, flow: 66.2, status: 'alarm', events: [{ level: 'warn', time: '10:00', text: '壓力波動' }] } },
    { id: 'dk', patch: { status: 'normal' } }
  ]);
});

test('显式 DEMO 快照保持演示模式并保留标签', () => {
  const res = DS.normalize(baseMeta(), { meta: { dataMode: 'DEMO', dataLabel: '演示数据' }, stations: [{ id: 'pj', pIn: 5.9 }] }, ['pj']);
  assert.equal(res.ok, true);
  assert.equal(res.meta.dataMode, 'DEMO');
  assert.equal(res.meta.dataLabel, '演示数据');
});

test('非对象/空stations/超上限整包拒绝', () => {
  assert.equal(DS.normalize(baseMeta(), null).ok, false);
  assert.equal(DS.normalize(baseMeta(), []).ok, false);
  const empty = DS.normalize(baseMeta(), { stations: [] });
  assert.equal(empty.ok, false);
  assert.match(empty.errors.join(';'), /stations/);
  const many = { stations: Array.from({ length: DS.MAX_STATIONS + 1 }, (_, i) => ({ id: 's' + i, pIn: 1 })) };
  assert.equal(DS.normalize(baseMeta(), many).ok, false);
});

test('越界数值、非法状态、未知字段与未知站点被原子拒绝', () => {
  const cases = [
    [{ id: 'pj', pIn: -1 }, /pIn/],
    [{ id: 'pj', pOut: '5' }, /pOut/],
    [{ id: 'pj', temp: NaN }, /temp/],
    [{ id: 'pj', status: 'offline' }, /status/],
    [{ id: 'nope', status: 'normal' }, /未知站点/],
    [{ id: 'pj' }, /无可更新字段/],
    [{ id: 'pj', name: '改名' }, /无可更新字段/]
  ];
  for (const [item, re] of cases) {
    const res = DS.normalize(baseMeta(), { stations: [item] }, ['pj', 'dk']);
    assert.equal(res.ok, false, JSON.stringify(item));
    assert.equal(res.meta, null);
    assert.deepEqual(res.stations, []);
    assert.match(res.errors.join(';'), re);
  }
  const dup = DS.normalize(baseMeta(), { stations: [{ id: 'pj', pIn: 1 }, { id: 'pj', pIn: 2 }] }, ['pj']);
  assert.equal(dup.ok, false);
  assert.match(dup.errors.join(';'), /重复/);
});

test('meta 与 events 非法被拒绝', () => {
  const badMeta1 = DS.normalize(baseMeta(), { meta: { dataMode: 'UNKNOWN' }, stations: [{ id: 'pj', pIn: 1 }] }, ['pj']);
  assert.equal(badMeta1.ok, false);
  const badMeta2 = DS.normalize(baseMeta(), { meta: { source: '' }, stations: [{ id: 'pj', pIn: 1 }] }, ['pj']);
  assert.equal(badMeta2.ok, false);
  const badEv = DS.normalize(baseMeta(), { stations: [{ id: 'pj', events: [{ level: 'info', text: 'x' }] }] }, ['pj']);
  assert.equal(badEv.ok, false);
  const tooMany = DS.normalize(baseMeta(), { stations: [{ id: 'pj', events: Array.from({ length: DS.MAX_EVENTS + 1 }, () => ({ level: 'ok', text: 'x' })) }] }, ['pj']);
  assert.equal(tooMany.ok, false);
});

test('未提供 knownIds 时允许任意站点 id', () => {
  const res = DS.normalize(baseMeta(), { stations: [{ id: 'new-station', flow: 12 }] });
  assert.equal(res.ok, true);
  assert.equal(res.stations[0].id, 'new-station');
});
