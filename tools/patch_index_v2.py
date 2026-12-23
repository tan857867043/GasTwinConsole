# -*- coding: utf-8 -*-
"""幂等补丁：为站场详情加入实时模拟刷新与运行简报标识。"""
import io, re

PATH = r'E:/PY/管道建模工具/index.html'
with io.open(PATH, 'r', encoding='utf-8') as f:
    src = f.read()
log = []

def rep(old, new, label):
    global src
    if new in src and old not in src:
        log.append('SKIP  ' + label); return
    if old not in src:
        log.append('MISS  ' + label); return
    src = src.replace(old, new, 1)
    log.append('OK    ' + label)

LIVE_FN = r'''
  /* 详情打开期间的运行参数模拟刷新（演示数据，不写入数据源） */
  var liveTimer = null, livePhase = 0;
  function kpiHtml(st, phase) {
    var d = DETAILS[st.id];
    var w = phase ? Math.sin(phase) * 0.008 : 0;
    var kpis = [
      { k: '进站压力', v: (d.pIn + w).toFixed(2), u: 'MPa', dl: '+' + Math.abs(d.delta).toFixed(2), cls: 'up' },
      { k: '出站压力', v: (d.pOut + w * 0.7).toFixed(2), u: 'MPa', dl: (d.delta >= 0 ? '-' : '+') + Math.abs(d.delta).toFixed(2), cls: 'down' },
      { k: '瞬时流量', v: (d.flow + w * 12).toFixed(1), u: '万Nm³/d', dl: '+1.8', cls: 'up' },
      { k: '介质温度', v: (d.temp + w * 2).toFixed(1), u: '°C', dl: '-0.4', cls: 'down' }
    ];
    return kpis.map(function (x) {
      return '<div class="kpi"><div class="k-label"><span>' + x.k + '</span><span class="k-delta ' + x.cls + '">' + x.dl + '</span></div>' +
        '<div class="k-val">' + x.v + '<em>' + x.u + '</em></div></div>';
    }).join('');
  }
  function startLive(st) {
    stopLive();
    livePhase = 0;
    $('#dtTime').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    liveTimer = setInterval(function () {
      if (!detailOpen || currentStation !== st) { stopLive(); return; }
      livePhase += 0.38;
      $('#kpiWrap').innerHTML = kpiHtml(st, livePhase);
      $('#dtTime').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' LIVE';
    }, 2200);
  }
  function stopLive() { if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } }
'''
rep('  function renderDetail(st) {', LIVE_FN + '\n  function renderDetail(st) {', '注入实时模拟函数')

OLD_KPI = '''    var kpis = [
      { k: '进站压力', v: d.pIn.toFixed(2), u: 'MPa', dl: '+' + Math.abs(d.delta).toFixed(2), cls: 'up' },
      { k: '出站压力', v: d.pOut.toFixed(2), u: 'MPa', dl: (d.delta >= 0 ? '-' : '+') + Math.abs(d.delta).toFixed(2), cls: 'down' },
      { k: '瞬时流量', v: d.flow.toFixed(1), u: '万Nm³/d', dl: '+1.8', cls: 'up' },
      { k: '介质温度', v: d.temp.toFixed(1), u: '°C', dl: '-0.4', cls: 'down' }
    ];
    $('#kpiWrap').innerHTML = kpis.map(function (x) {
      return '<div class="kpi"><div class="k-label"><span>' + x.k + '</span><span class="k-delta ' + x.cls + '">' + x.dl + '</span></div>' +
        '<div class="k-val">' + x.v + '<em>' + x.u + '</em></div></div>';
    }).join('');

    renderTrend(st, d);'''
rep(OLD_KPI, '''    $('#kpiWrap').innerHTML = kpiHtml(st, 0);

    renderTrend(st, d);
    startLive(st);''', '详情 KPI 接入实时模拟')

rep('''  function closeDetail() {
    if (!detailOpen) return;
    detailOpen = false;''', '''  function closeDetail() {
    if (!detailOpen) return;
    stopLive();
    detailOpen = false;''', '关闭详情时停止模拟')

rep('''    $('#infoRows').innerHTML = [
      ['站场类型', st.type],''', '''    $('#infoRows').innerHTML = [
      ['数据模式', GAS_DATA.meta.dataLabel],
      ['站场类型', st.type],''', '详情中标注数据模式')

with io.open(PATH, 'w', encoding='utf-8') as f:
    f.write(src)

o, c = src.count('<div'), src.count('</div>')
ids = re.findall(r'id="([^"]+)"', src)
dup = sorted(set(i for i in ids if ids.count(i) > 1))
print('\n'.join(log))
print('div 开 %d / 闭 %d / 差 %d' % (o, c, o - c))
print('重复 id: %s' % (dup if dup else '无'))
print('PATCH_RESULT=%s' % ('PASS' if all('MISS' not in x for x in log) and o == c and not dup else 'FAIL'))
