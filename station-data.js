/* 川渝输气管网 · 统一站场数据层（演示数据）
 * 所有页面共享这一份数据，避免总览与站场详情口径不一致。
 * 接入 SCADA / 生产数据库时，替换本文件的加载来源即可。 */
(function (global) {
  'use strict';

  var meta = {
    project: '川渝输气管网数字孪生',
    version: '1.0.0',
    dataMode: 'DEMO',
    dataLabel: '演示数据',
    source: '站场工艺参数、运行趋势与事件均为演示样例，非实时生产数据',
    updated: '2026-11-25',
    area: '川东北 — 渝东'
  };

  var stations = [
    {
      id: 'dk', name: '渡口河输气站', short: '渡口河', type: '输气站', code: 'CK-01',
      lon: 107.97128629, lat: 31.36387420, status: 'normal',
      pIn: 6.28, pOut: 5.46, flow: 92.6, temp: 16.8, delta: 0.04,
      year: 2012, designP: 6.3, capacity: 120, staff: 4,
      equipment: [
        { name: '过滤分离器', count: '2 台', note: 'A/B 双路' },
        { name: '计量橇', count: '1 套', note: '双流量计' },
        { name: '调压阀组', count: '2 组', note: '工作 + 备用' },
        { name: '清管球筒', count: '1 座', note: '接收端' }
      ],
      events: [
        { level: 'ok', time: '12:40', text: 'A 路计量支路校核完成，偏差 0.12%' },
        { level: 'ok', time: '09:15', text: '出站调压支路切换（备用 → 工作）' },
        { level: 'ok', time: '', text: '全部工艺参数在正常范围内' }
      ],
      model: { kind: 'gateway', lanes: 4, vessels: 2, scale: 1.00, alarmLane: -1, radius: 86 }
    },
    {
      id: 'nb', name: '南坝输气站', short: '南坝', type: '输气站', code: 'NB-02',
      lon: 107.98134397, lat: 31.36398306, status: 'normal',
      pIn: 6.24, pOut: 5.41, flow: 88.2, temp: 17.1, delta: -0.02,
      year: 2013, designP: 6.3, capacity: 120, staff: 3,
      equipment: [
        { name: '过滤分离器', count: '2 台', note: '立式' },
        { name: '增压机组', count: '1 套', note: '备用' },
        { name: '计量橇', count: '1 套', note: '在线' },
        { name: '放空立管', count: '1 座', note: '12 m' }
      ],
      events: [
        { level: 'ok', time: '13:02', text: '增压机组例行盘车完成' },
        { level: 'ok', time: '10:28', text: '过滤器排污作业完成' },
        { level: 'ok', time: '', text: '全部工艺参数在正常范围内' }
      ],
      model: { kind: 'compressor', lanes: 3, vessels: 2, scale: 0.94, alarmLane: -1, radius: 82 }
    },
    {
      id: 'pj', name: '屏锦输气站', short: '屏锦', type: '输气站', code: 'PJ-03',
      lon: 107.55966578, lat: 30.59202300, status: 'normal',
      pIn: 5.96, pOut: 5.12, flow: 64.8, temp: 17.4, delta: -0.06,
      year: 2010, designP: 6.3, capacity: 90, staff: 4,
      equipment: [
        { name: '过滤分离器', count: '2 台', note: '2# 差压正常' },
        { name: '计量橇', count: '1 套', note: 'A/B 切换' },
        { name: '调压阀组', count: '2 组', note: '工作 + 备用' },
        { name: '清管球筒', count: '1 座', note: '收发一体' }
      ],
      events: [
        { level: 'ok', time: '14:06', text: '2# 过滤分离器差压 0.06 MPa，运行正常' },
        { level: 'ok', time: '14:11', text: '值班人员现场巡检确认无异常' },
        { level: 'ok', time: '11:32', text: 'A 路计量支路自动切换完成' }
      ],
      model: { kind: 'filter', lanes: 3, vessels: 2, scale: 0.90, alarmLane: 1, radius: 68 }
    },
    {
      id: 'zx', name: '忠县输气站', short: '忠县', type: '输气站', code: 'ZX-04',
      lon: 108.05741066, lat: 30.34776021, status: 'normal',
      pIn: 5.82, pOut: 4.98, flow: 71.5, temp: 18.6, delta: 0.03,
      year: 2011, designP: 6.3, capacity: 100, staff: 4,
      equipment: [
        { name: '过滤分离器', count: '1 台', note: '卧式' },
        { name: '调压阀组', count: '2 组', note: '串级调压' },
        { name: '计量橇', count: '1 套', note: '在线' },
        { name: '放空立管', count: '1 座', note: '9 m' }
      ],
      events: [
        { level: 'ok', time: '11:20', text: '调压阀组阀位巡检完成' },
        { level: 'ok', time: '08:46', text: '站控系统通讯链路自检通过' },
        { level: 'ok', time: '', text: '全部工艺参数在正常范围内' }
      ],
      model: { kind: 'regulation', lanes: 2, vessels: 1, scale: 0.86, alarmLane: -1, radius: 60 }
    },
    {
      id: 'wz', name: '万州输气站', short: '万州输气', type: '输气站', code: 'WZ-05',
      lon: 108.31906835, lat: 30.70260303, status: 'normal',
      pIn: 5.74, pOut: 4.62, flow: 83.9, temp: 19.2, delta: -0.01,
      year: 2009, designP: 6.3, capacity: 110, staff: 5,
      equipment: [
        { name: '过滤分离器', count: '3 台', note: '并联' },
        { name: '计量橇', count: '2 套', note: '双路' },
        { name: '调压阀组', count: '2 组', note: '工作 + 备用' },
        { name: '清管球筒', count: '1 座', note: '发送端' }
      ],
      events: [
        { level: 'ok', time: '13:55', text: '3# 过滤器切换备用完成' },
        { level: 'ok', time: '10:05', text: '出站压力表校验完成' },
        { level: 'ok', time: '', text: '全部工艺参数在正常范围内' }
      ],
      model: { kind: 'gateway', lanes: 5, vessels: 3, scale: 1.10, alarmLane: -1, radius: 96 }
    },
    {
      id: 'wzp', name: '万州配气站', short: '万州配气', type: '配气站', code: 'WP-06',
      lon: 108.40194473, lat: 30.74724897, status: 'normal',
      pIn: 4.62, pOut: 1.62, flow: 46.3, temp: 19.5, delta: 0.02,
      year: 2009, designP: 4.0, capacity: 60, staff: 3,
      equipment: [
        { name: '调压撬', count: '2 组', note: '中压 → 低压' },
        { name: '计量橇', count: '3 套', note: '分路计量' },
        { name: '安全阀', count: '4 只', note: '定压校核' },
        { name: '放空立管', count: '1 座', note: '7 m' }
      ],
      events: [
        { level: 'ok', time: '12:18', text: '低压管网压力曲线平稳' },
        { level: 'ok', time: '09:30', text: '用户分路用气量核对完成' },
        { level: 'ok', time: '', text: '全部工艺参数在正常范围内' }
      ],
      model: { kind: 'distribution', lanes: 4, vessels: 0, scale: 0.72, alarmLane: -1, radius: 56 }
    }
  ];

  var links = [
    { a: 'dk', b: 'nb', name: '渡口河—南坝联络线', dn: 500, km: 1.2 },
    { a: 'nb', b: 'pj', name: '南坝—屏锦干线', dn: 400, km: 62.0 },
    { a: 'pj', b: 'zx', name: '屏锦—忠县干线', dn: 400, km: 58.0 },
    { a: 'zx', b: 'wz', name: '忠县—万州干线', dn: 400, km: 44.0 },
    { a: 'wz', b: 'wzp', name: '万州—配气支线', dn: 250, km: 9.6 }
  ];

  var byId = {};
  stations.forEach(function (s) { byId[s.id] = s; });

  global.GAS_DATA = {
    meta: meta,
    stations: stations,
    links: links,
    byId: byId,
    get: function (id) { return byId[id] || null; }
  };
})(window);
