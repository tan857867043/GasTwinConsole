# -*- coding: utf-8 -*-
"""
UI v3：彻底移除旧页签面板，重组为专业编辑器布局
- 左：场景大纲 OUTLINER（构件清单 + 工程统计）
- 中：视口 + 浮动工具栏 + 视角立方
- 右：属性检查器 + 参数/视图/模型/文件 属性标签页
- 顶：文件/编辑/视图/帮助 下拉菜单
关键：所有旧功能节点通过 JS appendChild 搬移，ID 与事件绑定保持不变。
"""
import io, sys

P = r'E:/PY/管道建模工具/管道程序化建模工具.html'
s = io.open(P, encoding='utf-8').read()

if 'UI v3 — 专业编辑器重构' in s:
    print('already patched v3')
    sys.exit(0)

# ---- 1) CSS v3（插在 </style> 前，位于 v2 之后）----
CSS = r'''
  /* ================================================================
     UI v3 — 专业编辑器重构：场景大纲 / 属性标签 / 下拉菜单
     ================================================================ */
  :root{ --ui-left:278px; --ui-right:312px; }

  /* 旧页签面板整体隐藏（功能节点由 JS 搬移到新容器，ID 与事件保留） */
  .panel > .tabs,
  .panel > .tabbody,
  .panel > .foot { display:none !important; }
  #rightbar > .rb-sec { display:none !important; }
  .panel .head::before{ content:'场景大纲'; }
  .panel .head::after{ content:'OUTLINER'; }

  /* 左侧场景大纲 */
  .ol-head{
    flex:0 0 auto; display:flex; align-items:center; gap:8px; padding:11px 13px 10px;
    border-bottom:1px solid var(--ui-line); background:#141a20;
  }
  .ol-head .ol-mark{ width:3px; height:12px; border-radius:2px; background:var(--ui-acc); }
  .ol-head b{ font-size:10px; font-weight:600; letter-spacing:.13em; color:var(--txt-2); text-transform:uppercase; }
  .ol-head small{ margin-left:auto; font-size:8.5px; letter-spacing:.14em; color:var(--txt-4); }
  #olListSlot{ flex:1 1 auto; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
  #olListSlot .listhead{ padding:9px 13px 7px; }
  #olListSlot #listBox{
    flex:1 1 auto; min-height:0; max-height:none; border:0;
    background:linear-gradient(180deg,rgba(255,255,255,.012),transparent);
  }
  #olListSlot .row{ padding:7px 9px; }
  #olStatsSlot{ flex:0 0 auto; max-height:42%; overflow-y:auto; border-top:1px solid var(--ui-line); }
  #olStatsSlot .stats{ border:0; }

  /* 右侧属性标签页 */
  #rightbar .inspector{ border-bottom:1px solid var(--ui-line); max-height:46%; overflow-y:auto; }
  #rightbar .inspector .props{ padding:11px 14px 12px; }
  .pi-tabs{
    flex:0 0 auto; display:grid; grid-template-columns:repeat(4,1fr); gap:2px;
    padding:5px 7px 0; background:#141a20; border-bottom:1px solid var(--ui-line);
  }
  .pi-tabs button{
    height:29px; border:0; border-bottom:2px solid transparent; border-radius:4px 4px 0 0;
    background:transparent; color:var(--txt-3); font-size:11px; cursor:pointer; font-family:inherit; transition:.14s;
  }
  .pi-tabs button:hover{ color:var(--txt); background:rgba(255,255,255,.04); }
  .pi-tabs button.on{ color:#FFD24A; border-bottom-color:var(--ui-acc); background:rgba(242,185,15,.07); }
  .pi-body{ flex:1 1 auto; min-height:0; overflow-y:auto; overflow-x:hidden; }
  .pi-pane{ display:none; }
  .pi-pane.on{ display:block; }
  .pi-pane .sect{ border-bottom:1px solid rgba(255,255,255,.05); padding:11px 13px 13px; }
  .pi-pane .kv{ margin-bottom:7px; }

  /* 顶部下拉菜单 */
  .tb-dd{ position:relative; flex:0 0 auto; }
  .tb-dd > button{
    height:27px; padding:0 11px; border:0; border-radius:5px; background:transparent; color:var(--txt-2);
    font-size:11.5px; cursor:pointer; font-family:inherit; transition:.14s;
  }
  .tb-dd > button:hover, .tb-dd.open > button{ background:rgba(255,255,255,.06); color:var(--txt); }
  .tb-dd.open > button{ color:#FFD24A; }
  .tb-pop{
    display:none; position:absolute; top:calc(100% + 7px); left:0; min-width:186px; z-index:70;
    padding:5px; background:#1a2129; border:1px solid var(--line-2); border-radius:7px;
    box-shadow:0 16px 44px rgba(0,0,0,.62);
  }
  .tb-dd.open .tb-pop{ display:block; animation:cardIn .14s ease-out; }
  .tb-pop button{
    display:flex; align-items:center; gap:8px; width:100%; height:28px; padding:0 9px;
    border:0; border-radius:4px; background:transparent; color:var(--txt-2);
    font-size:11.5px; cursor:pointer; font-family:inherit; text-align:left; transition:.12s;
  }
  .tb-pop button:hover{ background:rgba(242,185,15,.13); color:#FFD24A; }
  .tb-pop button.danger:hover{ background:rgba(240,113,106,.14); color:#F0716A; }
  .tb-pop .sep{ height:1px; margin:4px 6px; background:var(--line); }

  /* 让视口顶部模式标签更克制 */
  .vp-hud{ opacity:.85; }
'''
s = s.replace('</style>', CSS + '\n</style>', 1)

# ---- 2) 顶栏：把四个页签按钮替换为下拉菜单 ----
OLD_MENU = '''  <nav class="tb-menu" id="tbMenu">
    <button data-go="tabBuild" class="on">建模</button>
    <button data-go="tabParam">参数</button>
    <button data-go="tabList">清单</button>
    <button data-go="tabOut">文件</button>
  </nav>'''
NEW_MENU = '''  <nav class="tb-menu" id="tbMenu"></nav>'''
if s.count(OLD_MENU) != 1:
    raise SystemExit('tbMenu not found: %d' % s.count(OLD_MENU))
s = s.replace(OLD_MENU, NEW_MENU, 1)

# ---- 3) 左侧：插入场景大纲容器（旧内容保留但隐藏，稍后由 JS 搬移）----
OLD_PANEL = '''  <div class="tabs" id="tabs">'''
NEW_PANEL = '''  <div class="ol-head"><span class="ol-mark"></span><b>场景大纲</b><small>SCENE OUTLINER</small></div>
  <div id="olListSlot"></div>
  <div id="olStatsSlot"></div>

  <div class="tabs" id="tabs">'''
if s.count(OLD_PANEL) != 1:
    raise SystemExit('panel tabs not found: %d' % s.count(OLD_PANEL))
s = s.replace(OLD_PANEL, NEW_PANEL, 1)

# ---- 4) 右侧：在属性卡后插入属性标签页容器 ----
OLD_RB = '''  <div class="inspector" id="propsWrap">
    <button id="propsClose" title="关闭属性卡">×</button>
    <div class="props" id="props"></div>
  </div>
  <div class="rb-sec">'''
NEW_RB = '''  <div class="inspector" id="propsWrap">
    <button id="propsClose" title="关闭属性卡">×</button>
    <div class="props" id="props"></div>
  </div>
  <div class="pi-tabs" id="piTabs">
    <button data-pi="piParam" class="on">参数</button>
    <button data-pi="piView">视图</button>
    <button data-pi="piModel">模型</button>
    <button data-pi="piFile">文件</button>
  </div>
  <div class="pi-body" id="piBody">
    <div class="pi-pane on" id="piParam"></div>
    <div class="pi-pane" id="piView"></div>
    <div class="pi-pane" id="piModel"></div>
    <div class="pi-pane" id="piFile"></div>
  </div>
  <div class="rb-sec">'''
if s.count(OLD_RB) != 1:
    raise SystemExit('rightbar props not found: %d' % s.count(OLD_RB))
s = s.replace(OLD_RB, NEW_RB, 1)

# ---- 5) 移除 v2 桥接里对旧页签按钮的绑定（旧按钮已不存在）----
OLD_BIND = '''    bindClick('#tbMenu button', b => { const t = document.querySelector('.tabs button[data-tab="'+b.dataset.go+'"]'); if(t) t.click(); });
'''
if s.count(OLD_BIND) != 1:
    raise SystemExit('v2 tbMenu bind not found: %d' % s.count(OLD_BIND))
s = s.replace(OLD_BIND, '', 1)

# ---- 6) v3 桥接脚本：搬移节点 + 菜单 + 属性标签 ----
JS = r'''
<script>
/* UI v3 桥接：搬移既有功能节点到专业布局容器，保留 ID 与事件绑定 */
(function(){
  const $ = id => document.getElementById(id);
  function move(node, targetId){ if(node){ const t=$(targetId); if(t) t.appendChild(node); } }
  function moveSect(tabId, title, targetId){
    const tab = $(tabId); if(!tab) return;
    const list = Array.from(tab.querySelectorAll(':scope > .sect'));
    const hit = list.find(x => { const t = x.querySelector('.ttl'); return t && t.textContent.trim() === title; });
    move(hit, targetId);
  }

  function boot(){
    /* --- 左侧场景大纲：清单 + 统计 --- */
    const tl = $('tabList');
    if(tl){
      move(tl.querySelector('.listhead'), 'olListSlot');
      move($('listBox'), 'olListSlot');
      move(tl.querySelector('.stats'), 'olStatsSlot');
    }

    /* --- 工具选项（吸附 / 方向吸附）→ 参数页 --- */
    const tb = $('tabBuild');
    if(tb){
      const first = tb.querySelector(':scope > .sect');
      if(first) Array.from(first.querySelectorAll(':scope > .kv')).forEach(k => $('piParam').appendChild(k));
    }

    /* --- 参数 / 视图 / 模型 / 文件 分区 --- */
    moveSect('tabParam', '新建默认参数', 'piParam');
    moveSect('tabBuild', '视角', 'piView');
    moveSect('tabBuild', '显示', 'piView');
    moveSect('tabOut',  '底图对照', 'piView');
    moveSect('tabBuild', '外部模型 FBX', 'piModel');
    moveSect('tabBuild', '手柄图例', 'piModel');
    moveSect('tabOut',  '文件', 'piFile');
    moveSect('tabOut',  '导出模型', 'piFile');

    /* --- 属性标签切换 --- */
    const tabs = $('piTabs');
    if(tabs) tabs.addEventListener('click', e => {
      const b = e.target.closest('button[data-pi]'); if(!b) return;
      tabs.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      const body = $('piBody');
      if(body) Array.from(body.children).forEach(p => p.classList.toggle('on', p.id === b.dataset.pi));
    });

    /* --- 顶栏下拉菜单 --- */
    const menu = $('tbMenu');
    if(menu){
      const MENU = [
        ['文件', [
          ['保存本机','btnSave'],['读取本机','btnLoadLocal'],null,
          ['导出 JSON','btnExport'],['导入 JSON','fileImp'],null,
          ['项目管理器','btnProjMgr'],['重载参考站场','btnDemo'],['清空当前站点','btnClear','danger']
        ]],
        ['编辑', [
          ['撤销','btnUndo'],['重做','btnRedo'],null,
          ['检查连接','btnCheck'],['导出清单 / BOM','btnBOM']
        ]],
        ['视图', [
          ['顶视','vTop'],['轴测 45°','vIso'],['全览','vFit'],['对准选中','vSel'],['复位视角','vReset']
        ]],
        ['帮助', [
          ['操作指引','btnHelp'],['手柄图例 → 模型页','','piModel']
        ]]
      ];
      menu.innerHTML = MENU.map(([label, items]) => {
        const pop = items.map(it => {
          if(!it) return '<div class="sep"></div>';
          const [txt, id, cls] = it;
          const act = id ? ('data-act="'+id+'"') : (it[2] ? ('data-pi-go="'+it[2]+'"') : '');
          return '<button '+act+(cls?' class="'+cls+'"':'')+'>'+txt+'</button>';
        }).join('');
        return '<div class="tb-dd"><button>'+label+'</button><div class="tb-pop">'+pop+'</div></div>';
      }).join('');

      menu.addEventListener('click', e => {
        const dd = e.target.closest('.tb-dd');
        const item = e.target.closest('.tb-pop button');
        if(item){
          const id = item.dataset.act, pi = item.dataset.piGo;
          if(id){ const t = $(id); if(t) t.click(); }
          if(pi){ const b = document.querySelector('#piTabs button[data-pi="'+pi+'"]'); if(b) b.click(); }
          menu.querySelectorAll('.tb-dd').forEach(d => d.classList.remove('open'));
          return;
        }
        if(dd && e.target === dd.querySelector(':scope > button')){
          const was = dd.classList.contains('open');
          menu.querySelectorAll('.tb-dd').forEach(d => d.classList.remove('open'));
          dd.classList.toggle('open', !was);
          return;
        }
        if(!dd) menu.querySelectorAll('.tb-dd').forEach(d => d.classList.remove('open'));
      });
      document.addEventListener('click', e => {
        if(!menu.contains(e.target)) menu.querySelectorAll('.tb-dd').forEach(d => d.classList.remove('open'));
      });
    }
  }

  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
</script>
'''
s = s.replace('</body>', JS + '\n</body>', 1)

io.open(P, 'w', encoding='utf-8').write(s)
print('patched UI v3, bytes=', len(s.encode('utf-8')))
