# -*- coding: utf-8 -*-
"""
UI v2：把管道编辑器重构成专业编辑器四区布局
- 顶部应用栏（品牌 / 页签快捷 / 项目 / 撤销重做保存 / 帮助）
- 视口左侧浮动工具栏（工具 + 视角）
- 右侧停靠属性检查器 + 视图 + 统计 + 导航提示
- 底部状态栏（模式 / 站点 / 统计 / 快捷键）
所有新按钮复用已有元素 click / PF API；状态同步用 MutationObserver，零侵入核心逻辑。
"""
import io, os, sys

P = r'E:/PY/管道建模工具/管道程序化建模工具.html'
s = io.open(P, encoding='utf-8').read()

if 'UI v2 — 专业编辑器布局' in s:
    print('already patched')
    sys.exit(0)

# ----------------------------------------------------------------------------
# 1) CSS 覆盖（插到 </style> 前，位于原 CSS 之后，优先级最高；viewer-hud 不受影响）
# ----------------------------------------------------------------------------
CSS = r'''
  /* ================================================================
     UI v2 — 专业编辑器布局（应用栏 / 工作区 / 视口 / 检查器 / 状态栏）
     ================================================================ */
  :root{
    --ui-top:46px; --ui-status:26px; --ui-left:300px; --ui-right:290px;
    --ui-line:#222b34; --ui-s1:#12171d; --ui-s2:#171e25; --ui-s3:#1d252d;
    --ui-acc:#F2B90F;
  }
  html,body{height:100%;}
  body{
    display:grid !important;
    grid-template-columns:var(--ui-left) minmax(0,1fr) var(--ui-right);
    grid-template-rows:var(--ui-top) minmax(0,1fr) var(--ui-status);
    grid-template-areas:"top top top" "left view right" "status status status";
    overflow:hidden;
  }

  /* ---- 顶部应用栏 ---- */
  #topbar{
    grid-area:top; display:flex; align-items:center; gap:12px; padding:0 14px; z-index:20;
    background:linear-gradient(180deg,#1b222a 0%,#151b22 100%);
    border-bottom:1px solid var(--ui-line); box-shadow:0 1px 0 rgba(0,0,0,.45),0 6px 18px rgba(0,0,0,.22);
  }
  .tb-brand{display:flex;align-items:center;gap:8px;flex:0 0 auto;}
  .tb-logo{
    width:27px;height:27px;flex:0 0 27px;border-radius:6px;display:grid;place-items:center;
    background:linear-gradient(145deg,rgba(242,185,15,.26),rgba(242,185,15,.05));
    border:1px solid rgba(242,185,15,.48);color:var(--ui-acc);box-shadow:inset 0 1px 0 rgba(255,255,255,.07);
  }
  .tb-logo svg{width:15px;height:15px;}
  .tb-name{font-size:13px;font-weight:700;letter-spacing:.09em;color:var(--txt);white-space:nowrap;}
  .tb-name span{color:var(--ui-acc);}
  .tb-ver{font-size:8.5px;letter-spacing:.12em;color:var(--txt-4);border:1px solid var(--line-2);border-radius:3px;padding:1px 4px;}
  .tb-sep{width:1px;height:20px;background:var(--line-2);flex:0 0 1px;opacity:.7;}
  .tb-menu{display:flex;align-items:center;gap:2px;flex:0 0 auto;}
  .tb-menu button{
    height:27px;padding:0 11px;border:0;border-radius:5px;background:transparent;color:var(--txt-2);
    font-size:11.5px;cursor:pointer;font-family:inherit;transition:.14s;position:relative;
  }
  .tb-menu button:hover{background:rgba(255,255,255,.06);color:var(--txt);}
  .tb-menu button.on{color:var(--ui-acc-hi, #FFD24A);background:rgba(242,185,15,.1);}
  .tb-menu button.on::after{content:'';position:absolute;left:9px;right:9px;bottom:1px;height:2px;border-radius:2px;background:var(--ui-acc);}
  .tb-proj{
    display:flex;align-items:center;gap:7px;height:27px;max-width:230px;padding:0 9px;flex:0 1 auto;
    border:1px solid rgba(242,185,15,.3);border-radius:5px;background:rgba(242,185,15,.055);
    color:var(--ui-acc);font-size:11.5px;cursor:pointer;font-family:inherit;transition:.14s;
  }
  .tb-proj:hover{background:rgba(242,185,15,.13);border-color:rgba(242,185,15,.55);}
  .tb-proj .tb-pdot{width:6px;height:6px;border-radius:50%;background:var(--ui-acc);box-shadow:0 0 6px rgba(242,185,15,.6);flex:0 0 6px;}
  .tb-proj #projChipTop{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px;}
  .tb-proj .tb-caret{color:var(--txt-4);font-size:14px;line-height:1;}
  .tb-right{margin-left:auto;display:flex;align-items:center;gap:4px;flex:0 0 auto;}
  .tb-ico{
    width:28px;height:28px;border:1px solid transparent;border-radius:5px;background:transparent;
    color:var(--txt-3);font-size:15px;line-height:1;cursor:pointer;font-family:inherit;transition:.14s;
    display:grid;place-items:center;
  }
  .tb-ico:hover{background:rgba(255,255,255,.07);border-color:var(--line-2);color:var(--txt);}
  .tb-ico.acc:hover{color:var(--ui-acc);border-color:rgba(242,185,15,.4);background:var(--acc-dim);}

  /* ---- 左侧工作区 ---- */
  .panel{
    grid-area:left;width:auto;flex:none;background:var(--ui-s1);
    border-right:1px solid var(--ui-line);box-shadow:2px 0 14px rgba(0,0,0,.28);z-index:9;
  }
  .panel .head{padding:11px 13px 10px;background:linear-gradient(180deg,#171e25,#141a20);position:relative;}
  .panel .head .brand{display:none;}
  .panel .head .desc{display:none;}
  .panel .head::before{
    content:'工作区';display:block;font-size:10px;font-weight:600;letter-spacing:.14em;
    color:var(--txt-3);margin-bottom:8px;text-transform:uppercase;
  }
  .panel .head::after{
    content:'WORKSPACE';position:absolute;right:14px;top:11px;font-size:8.5px;letter-spacing:.16em;color:var(--txt-4);
  }
  .projbar{margin-top:0;background:rgba(242,185,15,.05);border-color:rgba(242,185,15,.2);}
  .tabs{margin:9px 10px 0;padding:3px;background:#0e1318;border-color:var(--ui-line);border-radius:6px;}
  .tabs button{height:29px;font-size:11.5px;}
  .tabs button.on{background:#202932;box-shadow:inset 0 0 0 1px #38434e,0 1px 2px rgba(0,0,0,.3);}
  .sect{padding:11px 12px 12px;}
  .sect .ttl{font-size:9.5px;letter-spacing:.14em;color:var(--txt-3);margin-bottom:8px;}
  .sect .ttl::before{width:2px;height:10px;background:var(--ui-acc);}
  .modes button{height:32px;font-size:11.5px;border-radius:5px;}
  .modes button.on{background:rgba(242,185,15,.11);border-color:rgba(242,185,15,.55);color:#FFD24A;box-shadow:inset 0 0 0 1px rgba(242,185,15,.12);}
  .kv label{font-size:11px;}
  .kv input[type=number],.kv select,.kv input[type=text]{height:27px;background:#0e1318;}
  .btns button,.btns .filelab{height:29px;font-size:11px;border-radius:5px;}
  .foot{background:#10161c;}

  /* ---- 视口 ---- */
  #app{grid-area:view;min-width:0;min-height:0;overflow:hidden;background:#0a0e12;}
  .vp-hud{left:16px;top:14px;gap:9px;}
  .vp-hud::before{display:none;}
  .vp-chip{
    padding:6px 12px;border-radius:5px;border:1px solid rgba(242,185,15,.35);
    background:rgba(12,16,20,.9);letter-spacing:.08em;box-shadow:0 4px 14px rgba(0,0,0,.35);
  }
  #hint{
    left:66px;bottom:14px;max-width:calc(100% - 210px);font-size:10.5px;color:var(--txt-3);
    padding:7px 12px;border-radius:5px;border-color:rgba(255,255,255,.07);
  }
  #count{display:none !important;}

  /* 视口左侧浮动工具栏 */
  .vp-tools{
    position:absolute;left:14px;top:50%;transform:translateY(-50%);z-index:6;
    display:flex;flex-direction:column;gap:3px;padding:5px;
    background:rgba(15,20,26,.92);border:1px solid rgba(255,255,255,.09);border-radius:8px;
    box-shadow:0 10px 30px rgba(0,0,0,.45);backdrop-filter:blur(10px);
  }
  .vp-tools button{
    width:34px;height:34px;border:1px solid transparent;border-radius:5px;background:transparent;
    color:var(--txt-3);cursor:pointer;display:grid;place-items:center;transition:.13s;
  }
  .vp-tools button svg{width:17px;height:17px;}
  .vp-tools button:hover{background:rgba(255,255,255,.07);color:var(--txt);border-color:var(--line-2);}
  .vp-tools button.on{
    background:rgba(242,185,15,.14);color:#FFD24A;border-color:rgba(242,185,15,.45);
    box-shadow:inset 0 0 0 1px rgba(242,185,15,.1);
  }
  .vp-tools .vt-sep{height:1px;background:var(--line);margin:3px 5px;}

  /* 视口右下视角导航块 */
  .viewcube{position:absolute;right:16px;bottom:14px;width:64px;height:64px;z-index:6;opacity:.92;}
  .viewcube svg{width:100%;height:100%;overflow:visible;filter:drop-shadow(0 4px 10px rgba(0,0,0,.5));}
  .viewcube .vc-face{cursor:pointer;transition:filter .14s,opacity .14s;}
  .viewcube .vc-face:hover{filter:brightness(1.5);}
  .viewcube text{font-family:var(--mono);font-size:7px;fill:#93a7b8;letter-spacing:.06em;pointer-events:none;}

  /* ---- 右侧检查器 ---- */
  #rightbar{
    grid-area:right;display:flex;flex-direction:column;min-height:0;overflow-y:auto;overflow-x:hidden;
    background:var(--ui-s1);border-left:1px solid var(--ui-line);
    box-shadow:-2px 0 14px rgba(0,0,0,.28);z-index:9;
  }
  .rb-head{
    flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:13px 14px 12px;
    font-size:10px;font-weight:600;letter-spacing:.13em;color:var(--txt-2);text-transform:uppercase;
    border-bottom:1px solid var(--ui-line);background:linear-gradient(180deg,#171e25,#141a20);
  }
  .rb-head .rb-mark{width:3px;height:12px;border-radius:2px;background:var(--ui-acc);}
  .rb-head small{font-size:8.5px;letter-spacing:.14em;color:var(--txt-4);font-weight:400;}
  #rightbar .inspector{
    position:static;display:block;width:auto;max-height:none;overflow:visible;
    background:transparent;border:0;border-radius:0;box-shadow:none;backdrop-filter:none;
    flex:0 0 auto;
  }
  #rightbar .inspector .pttl{display:none;}
  #rightbar .inspector .props{padding:12px 14px 13px;min-height:76px;}
  #rightbar .inspector .props:empty::before{
    content:'未选择对象 — 在视口或清单中点选构件';display:block;padding:14px 0 4px;
    font-size:10.5px;color:var(--txt-4);line-height:1.6;
  }
  #rightbar .inspector #propsClose{top:8px;right:10px;}
  .rb-sec{flex:0 0 auto;padding:12px 14px 13px;border-top:1px solid rgba(255,255,255,.05);}
  .rb-ttl{
    display:flex;align-items:center;gap:7px;font-size:9.5px;font-weight:600;letter-spacing:.13em;
    color:var(--txt-3);text-transform:uppercase;margin-bottom:10px;
  }
  .rb-ttl::before{content:'';width:2px;height:9px;border-radius:2px;background:var(--ui-acc);opacity:.75;}
  .rb-views{display:grid;grid-template-columns:1fr 1fr;gap:6px;}
  .rb-views button{
    height:29px;border-radius:5px;border:1px solid var(--line-2);background:var(--bg-3);
    color:var(--txt-2);font-size:11px;cursor:pointer;font-family:inherit;transition:.14s;
  }
  .rb-views button:hover{border-color:rgba(242,185,15,.5);color:var(--ui-acc);background:var(--acc-dim);}
  .rb-stats{display:grid;grid-template-columns:1fr 1fr;gap:7px 10px;}
  .rb-stats .cell{
    display:flex;flex-direction:column;gap:2px;padding:7px 9px;border-radius:5px;
    background:#0e1318;border:1px solid var(--line);
  }
  .rb-stats .cell b{font-size:14px;color:var(--txt);font-weight:600;font-variant-numeric:tabular-nums;}
  .rb-stats .cell span{font-size:9.5px;color:var(--txt-4);letter-spacing:.04em;}
  .rb-stats .cell.acc b{color:var(--ui-acc);}
  .rb-nav{display:flex;flex-direction:column;gap:6px;}
  .rb-nav div{display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--txt-3);}
  .rb-nav kbd{
    min-width:52px;text-align:center;padding:2px 5px;border-radius:4px;border:1px solid var(--line-2);
    border-bottom-width:2px;background:#0e1318;font-family:var(--mono);font-size:9.5px;color:var(--txt-2);
  }
  .rb-nav span{color:var(--txt-2);}

  /* ---- 底部状态栏 ---- */
  #statusbar{
    grid-area:status;display:flex;align-items:center;gap:12px;padding:0 13px;z-index:20;
    background:#0e1318;border-top:1px solid var(--ui-line);font-size:10.5px;color:var(--txt-4);
    box-shadow:0 -1px 0 rgba(0,0,0,.35);
  }
  .sb-item{display:flex;align-items:center;gap:6px;white-space:nowrap;}
  .sb-item b{color:var(--txt-2);font-weight:500;}
  .sb-tag{font-size:9px;letter-spacing:.1em;color:var(--txt-4);text-transform:uppercase;}
  .sb-sep{width:1px;height:13px;background:var(--line-2);opacity:.6;}
  #sbMode{color:#FFD24A;}
  #sbStats{overflow:hidden;text-overflow:ellipsis;min-width:0;}
  .sb-right{margin-left:auto;display:flex;align-items:center;gap:14px;white-space:nowrap;}
  .sb-right kbd{
    font-family:var(--mono);font-size:9px;background:#1a2129;border:1px solid var(--line-2);
    border-radius:3px;padding:1px 4px;color:var(--txt-3);
  }
  .sb-save{display:flex;align-items:center;gap:6px;color:var(--txt-3);}
  .sb-save i{width:6px;height:6px;border-radius:50%;background:var(--ok);box-shadow:0 0 6px rgba(58,201,122,.55);}

  /* ---- 响应式 ---- */
  @media (max-width:1320px){
    body{--ui-left:272px;--ui-right:262px;}
  }
  @media (max-width:1080px){
    body{
      grid-template-columns:264px minmax(0,1fr);
      grid-template-areas:"top top" "left view" "status status";
    }
    #rightbar{display:none;}
    #hint{max-width:calc(100% - 90px);}
  }

  /* ---- 只读展示模式 ---- */
  body.viewer{
    grid-template-columns:minmax(0,1fr) !important;
    grid-template-rows:minmax(0,1fr) !important;
    grid-template-areas:"view" !important;
  }
  body.viewer #topbar,body.viewer #rightbar,body.viewer #statusbar{display:none !important;}
  body.viewer .vp-tools,body.viewer .viewcube{display:none !important;}
'''

needle = '</style>'
if s.count(needle) != 1:
    raise SystemExit('unexpected </style> count: %d' % s.count(needle))
s = s.replace(needle, CSS + '\n' + needle, 1)

# ----------------------------------------------------------------------------
# 2) DOM：顶部应用栏
# ----------------------------------------------------------------------------
TOPBAR = '''<header id="topbar">
  <div class="tb-brand">
    <div class="tb-logo" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19h4a5 5 0 0 0 5-5V9a5 5 0 0 1 5-5h2"/><path d="M17 2.5h4.5V7"/><circle cx="4" cy="19" r="1.6"/></svg></div>
    <span class="tb-name">PIPE<span>FORGE</span></span>
    <span class="tb-ver">STUDIO</span>
  </div>
  <div class="tb-sep"></div>
  <nav class="tb-menu" id="tbMenu">
    <button data-go="tabBuild" class="on">建模</button>
    <button data-go="tabParam">参数</button>
    <button data-go="tabList">清单</button>
    <button data-go="tabOut">文件</button>
  </nav>
  <div class="tb-sep"></div>
  <button class="tb-proj" id="tbProj" title="管理站点项目"><span class="tb-pdot"></span><span id="projChipTop">默认站点</span><span class="tb-caret">›</span></button>
  <div class="tb-right">
    <button class="tb-ico" id="tbUndo" title="撤销 Ctrl+Z">↶</button>
    <button class="tb-ico" id="tbRedo" title="重做 Ctrl+Y">↷</button>
    <button class="tb-ico acc" id="tbSave" title="立即存档 Ctrl+S">⤓</button>
    <div class="tb-sep"></div>
    <button class="tb-ico" id="tbHelp" title="操作指引 ?">?</button>
  </div>
</header>
'''

marker = '<div class="panel">'
if s.count(marker) != 1:
    raise SystemExit('unexpected .panel count: %d' % s.count(marker))
s = s.replace(marker, TOPBAR + marker, 1)

# ----------------------------------------------------------------------------
# 3) DOM：视口工具栏 + 视角导航块 + 右侧栏 + 状态栏
#    把原 inspector 从 #app 内移动到右侧栏（保留 id）
# ----------------------------------------------------------------------------
OLD_TAIL = '''  <div class="inspector" id="propsWrap">
    <button id="propsClose" title="关闭属性卡">×</button>
    <div class="props" id="props"></div>
  </div>
</div>

<script src="station-data.js"></script>'''

VTOOLS = '''  <div class="vp-tools" id="vpTools">
    <button id="vt_select" data-tool="m_select" title="选择 (1)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M5 3l14 8-6 1.5L10 19z"/></svg></button>
    <button id="vt_draw" data-tool="m_draw" title="画管 (2)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18l5-7 4 3 7-9"/><circle cx="4" cy="18" r="1.4"/><circle cx="20" cy="5" r="1.4"/></svg></button>
    <button id="vt_valve" data-tool="m_valve" title="放阀 (3)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h5M16 12h5"/><path d="M12 6l4 6-4 6-4-6z"/></svg></button>
    <button id="vt_flange" data-tool="m_flange" title="法兰 (4)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 12h6M15 12h6"/><path d="M9 5v14M15 5v14"/></svg></button>
    <button id="vt_device" data-tool="m_device" title="设备 (5)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="6" ry="2.5"/><path d="M6 6v12a6 2.5 0 0 0 12 0V6"/></svg></button>
    <button id="vt_measure" data-tool="m_measure" title="测量 (6)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15l12-12 6 6-12 12z"/><path d="M7 15l2 2M10 12l2 2M13 9l2 2"/></svg></button>
    <div class="vt-sep"></div>
    <button id="vt_top" data-view="vTop" title="顶视"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 9h16M9 4v16"/></svg></button>
    <button id="vt_iso" data-view="vIso" title="轴测 45°"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg></button>
    <button id="vt_fit" data-view="vFit" title="全览 Home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>
    <button id="vt_sel" data-view="vSel" title="对准选中 Shift+F"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></button>
  </div>
  <div class="viewcube" id="viewCube" title="视角导航">
    <svg viewBox="0 0 80 80">
      <polygon class="vc-face" data-view="vTop" points="40,5 71,21 40,37 9,21" fill="#2b3946" stroke="#61809a" stroke-width="1"/>
      <polygon class="vc-face" data-view="vIso" points="9,21 40,37 40,72 9,56" fill="#1d2832" stroke="#486176" stroke-width="1"/>
      <polygon class="vc-face" data-view="vSel" points="71,21 40,37 40,72 71,56" fill="#25323e" stroke="#567087" stroke-width="1"/>
      <text x="40" y="24" text-anchor="middle">TOP</text>
      <text x="21" y="49" text-anchor="middle">ISO</text>
      <text x="59" y="49" text-anchor="middle">FIT</text>
    </svg>
  </div>
</div>

<aside id="rightbar">
  <div class="rb-head"><span class="rb-mark"></span>属性检查器 <small>INSPECTOR</small></div>
  <div class="inspector" id="propsWrap">
    <button id="propsClose" title="关闭属性卡">×</button>
    <div class="props" id="props"></div>
  </div>
  <div class="rb-sec">
    <div class="rb-ttl">视图 / VIEW</div>
    <div class="rb-views">
      <button data-view="vTop">顶视</button>
      <button data-view="vIso">轴测 45°</button>
      <button data-view="vFit">全览</button>
      <button data-view="vSel">对准选中</button>
    </div>
  </div>
  <div class="rb-sec">
    <div class="rb-ttl">工程统计 / STATS</div>
    <div class="rb-stats" id="rbStats"></div>
  </div>
  <div class="rb-sec">
    <div class="rb-ttl">操作 / NAVIGATION</div>
    <div class="rb-nav">
      <div><kbd>左键</kbd><span>编辑 / 选择</span></div>
      <div><kbd>中键拖动</kbd><span>环绕旋转</span></div>
      <div><kbd>Shift+中键</kbd><span>平移</span></div>
      <div><kbd>滚轮</kbd><span>固定原点缩放</span></div>
      <div><kbd>右键</kbd><span>平移视角</span></div>
    </div>
  </div>
</aside>

<footer id="statusbar">
  <div class="sb-item"><span class="sb-tag">模式</span><b id="sbMode">选择</b></div>
  <div class="sb-sep"></div>
  <div class="sb-item"><span class="sb-tag">站点</span><b id="sbProj">默认站点</b></div>
  <div class="sb-sep"></div>
  <div class="sb-item" id="sbStats">管段 0 · 阀门 0 · 法兰 0 · 设备 0 · 模型 0 · 总长 0.0 m</div>
  <div class="sb-right">
    <span><kbd>Home</kbd> 全览</span>
    <span><kbd>Shift+F</kbd> 对准</span>
    <span><kbd>?</kbd> 帮助</span>
    <span class="sb-save"><i></i>自动保存</span>
  </div>
</footer>

<script src="station-data.js"></script>'''

if s.count(OLD_TAIL) != 1:
    raise SystemExit('unexpected inspector tail count: %d' % s.count(OLD_TAIL))
s = s.replace(OLD_TAIL, VTOOLS, 1)
# 注：VTOOLS 已包含视口工具栏、视角块、右侧栏、状态栏，一次替换即可

# ----------------------------------------------------------------------------
# 4) JS 增强：新 UI 与旧逻辑同步（MutationObserver + 复用 click）
# ----------------------------------------------------------------------------
JS = r'''
<script>
/* UI v2 桥接：新界面按钮复用既有功能；状态由既有元素同步，零侵入核心逻辑 */
(function(){
  const $ = id => document.getElementById(id);
  function bindClick(sel, fn){
    document.querySelectorAll(sel).forEach(b => b.addEventListener('click', fn.bind(null, b)));
  }
  function observe(srcId, dstIds, mode){
    const src = $(srcId); if(!src) return;
    const apply = () => {
      const text = src.textContent;
      dstIds.forEach(id => { const d = $(id); if(d) d.textContent = text; });
    };
    apply();
    new MutationObserver(apply).observe(src, {childList:true, characterData:true, subtree:true});
  }
  function observeClass(srcId, dstIds){
    const src = $(srcId); if(!src) return;
    const apply = () => {
      const on = src.classList.contains('on');
      dstIds.forEach(id => { const d = $(id); if(d) d.classList.toggle('on', on); });
    };
    apply();
    new MutationObserver(apply).observe(src, {attributes:true, attributeFilter:['class']});
  }

  window.addEventListener('load', function(){
    /* 顶部菜单 → 既有页签 */
    bindClick('#tbMenu button', b => { const t = document.querySelector('.tabs button[data-tab="'+b.dataset.go+'"]'); if(t) t.click(); });
    TABS_SYNC();
    function TABS_SYNC(){
      ['tabBuild','tabParam','tabList','tabOut'].forEach(id => {
        const tab = $(id); if(!tab) return;
        const btn = document.querySelector('#tbMenu button[data-go="'+id+'"]'); if(!btn) return;
        const apply = () => btn.classList.toggle('on', tab.classList.contains('on'));
        apply();
        new MutationObserver(apply).observe(tab, {attributes:true, attributeFilter:['class']});
      });
    }

    /* 顶栏按钮 → 既有按钮 */
    [['tbUndo','btnUndo'],['tbRedo','btnRedo'],['tbSave','btnSave'],['tbHelp','btnHelp'],['tbProj','btnProjMgr']]
      .forEach(pair => { const a = $(pair[0]); if(a) a.addEventListener('click', () => { const b = $(pair[1]); if(b) b.click(); }); });

    /* 视口工具栏 / 右侧视图按钮 / 视角立方体 → 既有按钮 */
    bindClick('[data-tool]', b => { const t = $(b.dataset.tool); if(t) t.click(); });
    bindClick('[data-view]', b => { const v = $(b.dataset.view); if(v) v.click(); });

    /* 工具按钮选中态：由既有工具按钮同步到视口工具栏 */
    [['m_select','vt_select'],['m_draw','vt_draw'],['m_valve','vt_valve'],
     ['m_flange','vt_flange'],['m_device','vt_device'],['m_measure','vt_measure']]
      .forEach(pair => observeClass(pair[0], [pair[1]]));

    /* 文本同步：项目名 / 统计 / 模式 */
    observe('projChip', ['projChipTop','sbProj']);
    observe('count', ['sbStats']);

    /* 统计卡片：把 count 的一句话拆成网格 */
    const count = $('count'), box = $('rbStats');
    if(count && box){
      const render = () => {
        const t = count.textContent || '';
        const pick = (label) => { const m = t.match(new RegExp(label + '\\s*(\\d+)'));
          return m ? m[1] : '0'; };
        const len = t.match(/总长\s*([\d.]+)/);
        const cells = [
          ['管段', pick('管段'), ''], ['阀门', pick('阀门'), ''],
          ['法兰', pick('法兰'), ''], ['设备', pick('设备'), ''],
          ['模型', pick('模型'), ''], ['总长 m', len ? len[1] : '0.0', 'acc']
        ];
        box.innerHTML = cells.map(c => '<div class="cell'+(c[2]?' '+c[2]:'')+'"><b>'+c[1]+'</b><span>'+c[0]+'</span></div>').join('');
      };
      render();
      new MutationObserver(render).observe(count, {childList:true, characterData:true, subtree:true});
    }

    /* 模式文字同步 */
    const chip = $('modeChip');
    if(chip){ const m = $('sbMode'); if(m) m.textContent = chip.textContent;
      new MutationObserver(() => { m.textContent = chip.textContent; }).observe(chip, {childList:true, characterData:true, subtree:true}); }
  });
})();
</script>
'''

# 插到 boot(); 之后所在的 script 之后（文件末尾 </body> 前）
if '</body>' not in s:
    raise SystemExit('no </body>')
s = s.replace('</body>', JS + '\n</body>', 1)

io.open(P, 'w', encoding='utf-8').write(s)
print('patched UI v2, bytes=', len(s.encode('utf-8')))
