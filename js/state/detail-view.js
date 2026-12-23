/* ============================================================
   js/state/detail-view.js — 详情页模板纯函数（P2 detail-orchestrator 拆分）

   约定：
     - 只做字符串模板生成，不触碰 DOM / 全局状态；esc / ph 由宿主注入，便于单测与转义约束。
     - 导出挂 window.DT_STATE.DetailView；index.html 在启动控制器前静态引入。
   ============================================================ */
(function (root) {
  'use strict';

  var NS = root.DT_STATE = root.DT_STATE || {};
  var DEFAULT_FLOW_NODES = ['进站总阀', '过滤分离器', '计量橇', '调压支路', '出站总阀'];
  var KPIS = [
    { k: '进站压力', u: 'MPa' },
    { k: '出站压力', u: 'MPa' },
    { k: '瞬时流量', u: '万Nm³/d' },
    { k: '介质温度', u: '°C' }
  ];

  function flowSvg(esc, ph, nodes) {
    nodes = nodes || DEFAULT_FLOW_NODES;
    var y0 = 34, gap = 68;
    var svg = '<svg class="flow-svg" viewBox="0 0 252 340">';
    var bottom = y0 + gap * (nodes.length - 1);
    svg += '<line class="fl-line" x1="24" y1="' + y0 + '" x2="24" y2="' + bottom + '"/>';
    svg += '<line class="fl-flow" x1="24" y1="' + y0 + '" x2="24" y2="' + bottom + '"/>';
    nodes.forEach(function (name, i) {
      var y = y0 + gap * i;
      svg += '<circle class="fl-ring" cx="24" cy="' + y + '" r="8"/>';
      svg += '<circle cx="24" cy="' + y + '" r="3" fill="#37c08a"/>';
      svg += '<text class="fl-name" x="43" y="' + (y - 1) + '">' + esc(name) + '</text>';
      svg += '<text class="fl-sub" x="43" y="' + (y + 13) + '">' + ph + '</text>';
      svg += '<text class="fl-val" x="238" y="' + (y + 3) + '" text-anchor="end">' + ph + '</text>';
    });
    svg += '</svg>';
    return svg;
  }

  function kpiHtml(ph, kpis) {
    return (kpis || KPIS).map(function (x) {
      return '<div class="kpi"><div class="k-label"><span>' + x.k + '</span><span class="k-delta">' + ph + '</span></div>' +
        '<div class="k-val">' + ph + '<em>' + x.u + '</em></div></div>';
    }).join('');
  }

  function equipmentRows(st, defaultEquip, esc, ph) {
    return ((st && st.equipment) || defaultEquip || []).map(function (e) {
      return '<div class="eq-row"><i></i>' + esc(e.name || e[0]) + '<span>' + ph + '</span></div>';
    }).join('');
  }

  function alarmRows(st, ph) {
    var n = ((st && st.events) || []).length || 3;
    var rows = '';
    for (var i = 0; i < n; i++) rows += '<div class="alarm-row"><i style="background:var(--ok)"></i><p>' + ph + '</p></div>';
    return rows;
  }

  function infoRows(st, esc, ph) {
    return [
      ['站场类型', st.type],
      ['投运年份', ph],
      ['设计压力', ph],
      ['设计输量', ph],
      ['值班定员', ph],
      ['站场坐标', st.lon.toFixed(4) + ', ' + st.lat.toFixed(4)]
    ].map(function (r) {
      return '<div class="info-row"><span>' + r[0] + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join('');
  }

  function trendSvg(w, h) {
    w = w || 286;
    h = h || 86;
    var grid = '';
    for (var g = 1; g <= 3; g++) {
      var gy = (h / 4 * g).toFixed(1);
      grid += '<line class="t-grid" x1="0" y1="' + gy + '" x2="' + w + '" y2="' + gy + '"/>';
    }
    var y1 = (h * 0.4).toFixed(1), y2 = (h * 0.66).toFixed(1);
    return grid +
      '<line class="t-line ph" x1="6" y1="' + y1 + '" x2="' + (w - 6) + '" y2="' + y1 + '" stroke="#5ab9e6"/>' +
      '<line class="t-line ph" x1="6" y1="' + y2 + '" x2="' + (w - 6) + '" y2="' + y2 + '" stroke="#8798a8"/>';
  }

  NS.DetailView = {
    VERSION: 1,
    DEFAULT_FLOW_NODES: DEFAULT_FLOW_NODES,
    KPIS: KPIS,
    flowSvg: flowSvg,
    kpiHtml: kpiHtml,
    equipmentRows: equipmentRows,
    alarmRows: alarmRows,
    infoRows: infoRows,
    trendSvg: trendSvg
  };
})(typeof window !== 'undefined' ? window : globalThis);
