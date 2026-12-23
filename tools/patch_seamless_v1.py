# -*- coding: utf-8 -*-
"""幂等补丁：把进站改为预加载 + 消息切换，消除三维模型等待。"""
import io, re

# ---------- 建模工具：接收切换消息并上报 ready ----------
p = r'E:/PY/管道建模工具/管道程序化建模工具.html'
s = io.open(p, encoding='utf-8').read()
log = []

def rep(text, old, new, label):
    global s
    if new in text and old not in text:
        log.append('SKIP  ' + label); return text
    if old not in text:
        log.append('MISS  ' + label); return text
    text = text.replace(old, new, 1)
    log.append('OK    ' + label); return text

BRIDGE = '''
  /* 供上层数字孪生页面无缝切换站场：不重新加载页面，直接重建场景 */
  if (VIEWER) {
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || d.type !== 'pf-switch-station') return;
      var cfg = window.GAS_DATA && window.GAS_DATA.get(d.id);
      if (cfg && cfg.model) buildStationScene(d.id, cfg.model);
    });
    setTimeout(function () {
      try { window.parent.postMessage({ type: 'pf-viewer-ready' }, '*'); } catch (err) {}
    }, 80);
  }

'''
s = rep(s, '  if (/selftest/.test(location.search)) {', BRIDGE + '  if (/selftest/.test(location.search)) {', 'viewer 消息桥接')
io.open(p, 'w', encoding='utf-8').write(s)

# ---------- 总览页：预加载 + 即时切换 ----------
p2 = r'E:/PY/管道建模工具/index.html'
t = io.open(p2, encoding='utf-8').read()
log2 = []

def rep2(old, new, label):
    global t
    if new in t and old not in t:
        log2.append('SKIP  ' + label); return
    if old not in t:
        log2.append('MISS  ' + label); return
    t = t.replace(old, new, 1)
    log2.append('OK    ' + label)

rep2('''  var frameLoadedFor = null;
  var EDITOR = encodeURI('管道程序化建模工具.html');''',
    '''  var frameLoadedFor = null;
  var viewerReady = false;
  var pendingStation = null;
  var EDITOR = encodeURI('管道程序化建模工具.html');

  // 三维视图只加载一次，后续通过消息切换站场，避免每次进入都重新解析 3D 引擎
  function switchViewerStation(st) {
    if (!viewerReady || !modelFrame.contentWindow) {
      pendingStation = st.id;
      stageSkel.classList.remove('hide');
      return;
    }
    try { modelFrame.contentWindow.postMessage({ type: 'pf-switch-station', id: st.id }, '*'); } catch (err) {}
    pendingStation = null;
    stageSkel.classList.add('hide');
  }
  window.addEventListener('message', function (e) {
    if (!e.data || e.data.type !== 'pf-viewer-ready') return;
    if (e.source !== modelFrame.contentWindow) return;
    viewerReady = true;
    if (pendingStation) {
      var s = STATIONS.find(function (x) { return x.id === pendingStation; });
      if (s) switchViewerStation(s);
    } else {
      stageSkel.classList.add('hide');
    }
  });''', '注入预加载与消息切换逻辑')

rep2('''    if (frameLoadedFor !== st.id) {
      frameLoadedFor = st.id;
      stageSkel.classList.remove('hide');
      modelFrame.src = EDITOR + '?viewer=1&station=' + encodeURIComponent(st.id);
    }''',
    '''    switchViewerStation(st);''', '详情改为即时切换')

rep2('''    animateTo(s.lon, s.lat, 14.5, 1350, null, easeOutCubic, easeInOut);
    setTimeout(function () { openDetail(s); }, 950);''',
    '''    animateTo(s.lon, s.lat, 14.5, 1100, null, easeOutCubic, easeInOut);
    // 详情层提前淡入，地图俯冲在背景继续进行，形成连续切入而非“等加载”
    setTimeout(function () { openDetail(s); }, 320);''', '缩短进站转场')

rep2('''  function init() {
    resize();
    renderList();
    fillAbout();''',
    '''  function init() {
    resize();
    renderList();
    fillAbout();
    // 后台预载三维视图；用户点击站点时通常已就绪
    setTimeout(function () { modelFrame.src = EDITOR + '?viewer=1&station=dk'; }, 0);''', '启动时预载三维视图')

io.open(p2, 'w', encoding='utf-8').write(t)

print('\n'.join(log))
print('\n'.join(log2))

for path in (p, p2):
    text = io.open(path, encoding='utf-8').read()
    o, c = text.count('<div'), text.count('</div>')
    ids = re.findall(r'id="([^"]+)"', text)
    dup = sorted(set(i for i in ids if ids.count(i) > 1))
    print(path, 'div', o, c, 'dup', dup)
print('PATCH_RESULT=%s' % ('PASS' if all('MISS' not in x for x in log + log2) else 'FAIL'))
