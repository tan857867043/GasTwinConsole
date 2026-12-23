/* ============================================================
   js/state/data-snapshot.js — 展示端数据快照入口（P2，零依赖纯 JS）

   约定：
     - normalize(meta, raw, knownIds?) → { ok, errors, meta, stations }
       校验并归一化外部数据快照；不修改入参、不触碰 DOM，可直接 node --test。
     - 只接受运行期白名单字段（压力/流量/温度/压差/状态/事件）与 meta 元信息，
       站场 id 必须存在于当前数据（knownIds 提供时）；任一字段非法整包拒绝（原子）。
     - 提供 stations 且未显式声明 dataMode=DEMO 时，meta.dataMode 标记为 LIVE。
     - 导出挂在 window.DT_STATE.DataSnapshot；index.html 在启动控制器前静态引入。
   ============================================================ */
(function (root) {
  'use strict';

  var NS = root.DT_STATE = root.DT_STATE || {};
  var MAX_STATIONS = 64;
  var MAX_EVENTS = 20;
  var NUM_FIELDS = {
    pIn: [0, 50], pOut: [0, 50], flow: [0, 100000], temp: [-60, 120], delta: [-10, 10]
  };
  var STATUSES = ['normal', 'alarm'];
  var LEVELS = ['ok', 'warn', 'alarm'];
  var META_STR = { version: 20, dataLabel: 40, source: 200, updated: 40 };

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function strField(v, max, name, errors) {
    if (typeof v !== 'string') { errors.push(name + ' 必须为字符串'); return null; }
    var s = v.trim();
    if (!s || s.length > max) { errors.push(name + ' 长度非法（1–' + max + '）'); return null; }
    return s;
  }

  function normalize(meta, raw, knownIds) {
    var errors = [];
    if (!isObj(raw)) return { ok: false, errors: ['快照必须为对象'], meta: null, stations: [] };
    if (!Array.isArray(raw.stations) || !raw.stations.length) errors.push('stations 必须为非空数组');
    else if (raw.stations.length > MAX_STATIONS) errors.push('stations 数量超过上限 ' + MAX_STATIONS);

    var nextMeta = {};
    if (meta && typeof meta === 'object') {
      Object.keys(meta).forEach(function (k) { nextMeta[k] = meta[k]; });
    }
    var m = raw.meta;
    if (m !== undefined) {
      if (!isObj(m)) errors.push('meta 必须为对象');
      else {
        if (m.dataMode !== undefined) {
          if (m.dataMode !== 'LIVE' && m.dataMode !== 'DEMO') errors.push('meta.dataMode 仅支持 LIVE/DEMO');
          else nextMeta.dataMode = m.dataMode;
        }
        Object.keys(META_STR).forEach(function (k) {
          if (m[k] === undefined) return;
          var s = strField(m[k], META_STR[k], 'meta.' + k, errors);
          if (s !== null) nextMeta[k] = s;
        });
      }
    }
    if (!(isObj(m) && m.dataMode !== undefined)) nextMeta.dataMode = 'LIVE';
    if (nextMeta.dataMode === 'LIVE') {
      if (!isObj(m) || m.dataLabel === undefined) nextMeta.dataLabel = '实时数据';
      if (!isObj(m) || m.source === undefined) nextMeta.source = '数据来自外部实时快照';
    }

    var known = null;
    if (Array.isArray(knownIds)) {
      known = {};
      knownIds.forEach(function (id) { known[id] = true; });
    }

    var stations = [];
    var seen = {};
    var list = Array.isArray(raw.stations) ? raw.stations : [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var at = 'stations[' + i + ']';
      if (!isObj(it)) { errors.push(at + ' 必须为对象'); continue; }
      var id = typeof it.id === 'string' ? it.id.trim() : '';
      if (!id) { errors.push(at + '.id 缺失'); continue; }
      if (seen[id]) { errors.push('站点重复：' + id); continue; }
      seen[id] = true;
      if (known && !known[id]) { errors.push('未知站点：' + id); continue; }

      var patch = {};
      Object.keys(NUM_FIELDS).forEach(function (k) {
        if (it[k] === undefined) return;
        var r = NUM_FIELDS[k];
        if (!isNum(it[k]) || it[k] < r[0] || it[k] > r[1]) {
          errors.push(at + '.' + k + ' 超出范围 [' + r[0] + ', ' + r[1] + ']');
        } else patch[k] = it[k];
      });
      if (it.status !== undefined) {
        if (STATUSES.indexOf(it.status) < 0) errors.push(at + '.status 仅支持 normal/alarm');
        else patch.status = it.status;
      }
      if (it.events !== undefined) {
        if (!Array.isArray(it.events) || it.events.length > MAX_EVENTS) {
          errors.push(at + '.events 必须为不超过 ' + MAX_EVENTS + ' 条的事件数组');
        } else {
          var evs = [];
          for (var j = 0; j < it.events.length; j++) {
            var e = it.events[j];
            var ep = at + '.events[' + j + ']';
            if (!isObj(e)) { errors.push(ep + ' 必须为对象'); continue; }
            if (LEVELS.indexOf(e.level) < 0) { errors.push(ep + '.level 仅支持 ok/warn/alarm'); continue; }
            var text = typeof e.text === 'string' ? e.text.trim() : '';
            if (!text || text.length > 200) { errors.push(ep + '.text 长度非法（1–200）'); continue; }
            var time = e.time === undefined ? '' : String(e.time).trim();
            if (time.length > 16) { errors.push(ep + '.time 过长'); continue; }
            evs.push({ level: e.level, time: time, text: text });
          }
          patch.events = evs;
        }
      }
      if (!Object.keys(patch).length) errors.push('站点 ' + id + ' 无可更新字段');
      stations.push({ id: id, patch: patch });
    }

    if (errors.length) return { ok: false, errors: errors, meta: null, stations: [] };
    return { ok: true, errors: [], meta: nextMeta, stations: stations };
  }

  NS.DataSnapshot = {
    normalize: normalize,
    NUM_FIELDS: NUM_FIELDS,
    MAX_STATIONS: MAX_STATIONS,
    MAX_EVENTS: MAX_EVENTS
  };
})(typeof window !== 'undefined' ? window : globalThis);
