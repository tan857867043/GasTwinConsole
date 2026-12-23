
/* UI v3 + v4 桥接：只搬移既有节点并保留 ID / 事件，不复制业务控件 */
(function(){
  const $ = id => document.getElementById(id);
  const body = document.body;
  const isNarrow = () => window.matchMedia('(max-width:1080px)').matches;
  let currentView = 'scene';
  let drawerOpen = false;
  let listHeadEl = null, statsEl = null, statsActionsEl = null, countEl = null, rbStatsEl = null;
  const UI_KEY = 'pipeforge:ui:v4';
  const PREF = (() => { try { return JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {}; } catch(e){ return {}; } })();
  function savePrefs(){
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({
        view: currentView, leftCollapsed: body.classList.contains('left-collapsed'),
        rightCollapsed: body.classList.contains('right-collapsed'), drawer: drawerOpen,
        groups: openGroups
      }));
    } catch(e){}
  }
  function move(node, target){ if(node && target && node.parentNode !== target) target.appendChild(node); }
  function moveSect(tabId, title, target){
    const tab = $(tabId); if(!tab || !target) return null;
    const hit = Array.from(tab.querySelectorAll(':scope > .sect')).find(x => {
      const t = x.querySelector('.ttl'); return t && t.textContent.trim() === title;
    });
    move(hit, target); return hit;
  }
  function setText(id, text){ const e=$(id); if(e) e.textContent=text; }
  function syncListCount(text){ setText('uiSceneCount', text || ''); setText('uiDrawerCount', text || ''); }
  window.__pfV4List = syncListCount;
  function resizeSoon(){
    clearTimeout(resizeSoon._t);
    resizeSoon._t = setTimeout(() => window.dispatchEvent(new Event('resize')), 30);
  }

  function placeListAndStats(){
    if(!$('listBox')) return;
    if(drawerOpen){
      move(listHeadEl, $('uiDrawerList'));
      move($('listBox'), $('uiDrawerList'));
      move(countEl, $('uiDrawerStats'));
      move(statsEl, $('uiDrawerStats'));
      move(statsActionsEl, $('uiDrawerStats'));
      move(rbStatsEl, $('uiDrawerStats'));
    } else if(currentView === 'data'){
      move(listHeadEl, $('uiDataList'));
      move($('listBox'), $('uiDataList'));
      move(countEl, $('uiDataStats'));
      move(statsEl, $('uiDataStats'));
      move(statsActionsEl, $('uiDataStats'));
      move(rbStatsEl, $('uiDataStats'));
    } else if(currentView === 'scene'){
      move(listHeadEl, $('uiSceneList'));
      move($('listBox'), $('uiSceneList'));
      move(countEl, $('olStatsSlot'));
      move(statsEl, $('olStatsSlot'));
      move(statsActionsEl, $('olStatsSlot'));
      move(rbStatsEl, $('olStatsSlot'));
    } else {
      // 其他视图中仍保留列表节点于隐藏的 ol 容器，避免被销毁
      move(listHeadEl, $('olListSlot'));
      move($('listBox'), $('olListSlot'));
      move(countEl, $('olStatsSlot'));
      move(statsEl, $('olStatsSlot'));
      move(statsActionsEl, $('olStatsSlot'));
      move(rbStatsEl, $('olStatsSlot'));
    }
    const count = $('listCount') ? $('listCount').textContent : '';
    setText('uiSceneCount', count); setText('uiDrawerCount', count);
  }

  function setView(name, opts){
    if(!['scene','build','resource','data','delivery'].includes(name)) return;
    currentView = name;
    document.querySelectorAll('#uiActivity .ua-btn[data-view]').forEach(b => {
      const on = b.dataset.view === name;
      b.classList.toggle('on', on);
      if(on){ b.setAttribute('aria-selected','true'); b.tabIndex=0; }
      else { b.setAttribute('aria-selected','false'); b.tabIndex=-1; }
      b.setAttribute('aria-current', on ? 'page' : 'false');
    });
    document.querySelectorAll('.ui-view[data-view-panel]').forEach(p => p.classList.toggle('on', p.dataset.viewPanel === name));
    if(isNarrow()) body.classList.remove('left-collapsed');
    else if(opts && opts.openLeft) body.classList.remove('left-collapsed');
    placeListAndStats();
    savePrefs();
  }
  function setDrawer(open){
    drawerOpen = !!open;
    body.classList.toggle('drawer-open', drawerOpen);
    const b = $('btnDrawer'); if(b) b.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
    placeListAndStats(); resizeSoon(); savePrefs();
  }
  function setLeftCollapsed(collapsed){
    body.classList.toggle('left-collapsed', !!collapsed);
    const b=$('uaCollapse');
    if(b){ b.setAttribute('aria-expanded', collapsed ? 'false' : 'true'); b.title=(collapsed?'展开':'折叠')+'侧栏 (Ctrl+B)'; }
    resizeSoon(); savePrefs();
  }
  function setRightOpen(open){
    const wasOpen = isNarrow() ? body.classList.contains('right-open') : !body.classList.contains('right-collapsed');
    if(isNarrow()){
      // right-collapsed 仅保存宽屏偏好；窄屏由 right-open + transform/inert 决定可见性
      body.classList.toggle('right-open', !!open);
    } else {
      body.classList.remove('right-open');
      body.classList.toggle('right-collapsed', !open);
      const b=$('tbInspector'); if(b) b.classList.toggle('on', open);
    }
    $('tbInspector')?.setAttribute('aria-pressed', open ? 'true' : 'false');
    syncRightA11y(!!open);
    if(wasOpen !== !!open){ resizeSoon(); savePrefs(); }
  }
  function syncRightA11y(open){
    const rb=$('rightbar'); if(!rb) return;
    const hidden = isNarrow() ? !open : body.classList.contains('right-collapsed');
    if(hidden) rb.setAttribute('inert',''); else rb.removeAttribute('inert');
    rb.setAttribute('aria-hidden', hidden ? 'true' : 'false');
  }
  function closeRight(){ setRightOpen(false); }

  /* ---- 动态属性语义分组：只包装节点，不删除/复制任何字段 ---- */
  const GROUP_RULES = {
    pipe: [
      { title:'规格与标高', ids:['pDN','pY','pBend','pLen'], open:true },
      { title:'管件、支墩与端头', ids:['pFl','pJF','pSup','pCapS','pCapE'], open:true },
      { title:'整管操作', ids:['pDup','pMirX','pMirZ'], open:true },
      { title:'外观与操作', ids:['pColor','pRev'], open:true, actions:['pRev'] },
      { title:'危险操作', ids:['pDel'], open:false, danger:true }
    ],
    valve: [
      { title:'规格与形式', ids:['vKind','vColor','vWheelColor','vT'], open:true },
      { title:'结构尺寸', ids:['vLen','vBody','vNeck','vWheel','vSpoke'], open:true },
      { title:'法兰与朝向', ids:['vFlOD','vBoltN','vRot','vPitch'], open:true },
      { title:'危险操作', ids:['vDel'], open:false, danger:true }
    ],
    flange: [
      { title:'规格与位置', ids:['fKind','fT','fColor'], open:true },
      { title:'危险操作', ids:['fDel'], open:false, danger:true }
    ],
    mark: [
      { title:'标线规格', ids:['mkTone','mkW','mkSeg','mkLen'], open:true },
      { title:'操作', ids:['mkDup','mkRev'], open:true },
      { title:'危险操作', ids:['mkDel'], open:false, danger:true }
    ],
    device: [
      { title:'主体规格', ids:['dKind','dTag','dEndCap','dCapType','dBase','dLadder','dDn','dH','dLen','dLadLen','dForm','dSteps','dWidth','dRot','dTone','dAngle','dRail','dGuard','dHideStair','dHideSide','dHideTail','dTailStair'], open:true },
      { title:'地面位置 / 标高', ids:['dX','dY','dZ'], open:true },
      { title:'接管', ids:['dNozAdd','dNozList','nzMode','nzAng','nzHy','nzDn','nzLen','nzBlind','nzDel'], open:true },
      { title:'危险操作', ids:['dDel'], open:false, danger:true }
    ],
    model: [
      { title:'变换', ids:['mX','mZ','mY','mRotX','mRotY','mRotZ','mScale'], open:true },
      { title:'显示与渲染', ids:['mShow','mDS','mShadow','mSheet'], open:true },
      { title:'模型信息', ids:['mNameInfo','mSize','mMesh','mTexInfo'], open:false },
      { title:'材质微调', selector:'.hl', contains:'材质微调', open:true, material:true },
      { title:'文件与定位', ids:['mReimport','mFocus','mDel'], open:true, dangerIds:['mDel'] }
    ]
  };
  let openGroups = PREF.groups || {};
  let lastPropKind = '';
  function groupKey(kind, idx){ return kind + ':' + idx; }
  function makeGroup(rule, key){
    // 所有语义组均可折叠；常用组默认展开，危险/信息组按 rule.open 决定
    const g = document.createElement('details');
    g.className = 'pgroup' + (rule.danger ? ' pgroup-danger' : '') + (rule.material ? ' pgroup-material' : '');
    g.dataset.pg = key;
    g.open = openGroups[key] != null ? !!openGroups[key] : rule.open !== false;
    const s = document.createElement('summary'); s.textContent = rule.title; g.appendChild(s);
    g.addEventListener('toggle', () => { openGroups[key] = g.open; savePrefs(); });
    return g;
  }
  function wrapProps(info){
    const root = $('props'); if(!root) return;
    if(!info){
      body.classList.remove('has-selection');
      if(isNarrow()) setRightOpen(false);
      setText('uiInspType','检查器'); setText('uiInspName','未选择对象');
      return;
    }
    const kind = info.p ? 'pipe' : info.v ? 'valve' : info.fl ? 'flange' : info.d ? 'device' : info.md ? 'model' : info.mk ? 'mark' : '';
    if(!kind) return;
    body.classList.add('has-selection');
    if(isNarrow() && info) setRightOpen(true);
    else syncRightA11y(!body.classList.contains('right-collapsed'));
    // 为信息类字段补充稳定锚点（不改变原 ID），必须在分组规则匹配前完成
    Array.from(root.querySelectorAll('.kv > label')).forEach(l => {
      const txt=l.textContent.trim();
      if(txt==='模型') l.parentElement.id='mNameInfo';
      else if(txt==='原始尺寸') l.parentElement.id='mSize';
      else if(txt==='网格 / 面') l.parentElement.id='mMesh';
      else if(txt==='贴图匹配') l.parentElement.id='mTexInfo';
    });
    // 第一次出现该类型时按默认分组；刷新后保留用户折叠偏好
    const all = Array.from(root.children).filter(n => n.nodeType === 1 && !n.classList.contains('pttl'));
    const consumed = new Set();
    const rules = GROUP_RULES[kind].map((r, i) => ({ rule:r, key:groupKey(kind,i) }));
    // 条件参数（如选中接管后才出现的 nz*）在每次 showProps 中可能是新节点，
    // 不能只读取 root.children；按整个 root 的顶层节点顺序收集，并保留文本说明。
    rules.forEach(({rule,key}) => {
      let nodes = [];
      if(rule.ids){
        rule.ids.forEach(id => {
          const e=$(id);
          if(!e) return;
          const row = e.tagName === 'BUTTON' ? e : (e.closest('.kv') || e);
          if(row && root.contains(row) && !consumed.has(row)){ consumed.add(row); nodes.push(row); }
        });
        // 接管列表可能整体在同一个模板片段中；未匹配字段保留到其他/高级组
      } else if(rule.selector){
        const hit = all.find(n => !consumed.has(n) && n.matches(rule.selector) && (!rule.contains || n.textContent.includes(rule.contains)));
        if(hit){ consumed.add(hit); nodes.push(hit); }
        // 材质面板是多个连续节点，直到文件按钮/说明之前全部纳入
        if(rule.material){
          let el = hit ? hit.nextElementSibling : null;
          while(el && !el.querySelector('#mReimport') && !el.querySelector('#mFocus') && !el.querySelector('#mDel')){
            if(!consumed.has(el)){ consumed.add(el); nodes.push(el); }
            el = el.nextElementSibling;
          }
        }
      }
      if(!nodes.length) return;
      const g = makeGroup(rule,key);
      let btnBox = null;
      nodes.forEach(n => {
        if(n.tagName === 'BUTTON'){
          if(!btnBox || btnBox.parentNode !== g){ btnBox = document.createElement('div'); btnBox.className='btns'; g.appendChild(btnBox); }
          btnBox.appendChild(n);
        } else { btnBox = null; g.appendChild(n); }
      });
      root.appendChild(g);
    });
    // 剩余字段（条件显示的接管参数、提示等）放入“更多/说明”，保证一个都不丢
    const rest = all.filter(n => !consumed.has(n) && n.parentNode === root);
    if(rest.length){
      const key=groupKey(kind,99);
      const g=makeGroup({title: kind==='device' ? '接管参数与说明' : '说明与更多', open:true},key);
      rest.forEach(n => g.appendChild(n)); root.appendChild(g);
    }
    lastPropKind = kind;
  }
  window.__pfV4Props = wrapProps;
  window.__pfV4Tab = id => {
    if(id === 'tabList') setView('data');
    else if(id === 'tabOut') setView('delivery');
    else if(id === 'tabBuild' || id === 'tabParam') setView('build');
  };

  function syncMode(mode){
    const labels={select:'选择',draw:'画管',mark:'地面标线',valve:'放阀',flange:'放法兰',device:'设备/梯',measure:'测量',lib:'模型库'};
    setText('utoTitle', labels[mode] || mode);
    const draw = mode === 'draw' || mode === 'mark', place = ['valve','flange','device'].includes(mode);
    const dn=$('utoDNWrap'), ang=$('utoAngle'), snap=$('utoSnap');
    if(dn) dn.style.display = mode === 'draw' ? '' : 'none';
    if(ang) ang.style.display = (draw || mode==='select') ? '' : 'none';
    if(snap) snap.style.display = (draw || place) ? '' : 'none';
    const hints={select:'点选构件查看参数',draw:'点击设置折点 · 双击 / Enter 结束',mark:'逐点点击地面 · 双击 / Enter 结束',valve:'点击管道放置阀门',flange:'点击管道放置法兰',device:'点击地面放置设备 / 梯子',measure:'依次点击两个点测量'};
    setText('utoHint', hints[mode] || '');
  }
  window.__pfV4Mode = syncMode;

  function mirrorNumeric(sourceId, targetId){
    const s=$(sourceId), t=$(targetId); if(!s||!t) return;
    if(s.tagName==='SELECT' && t.tagName==='SELECT' && s.innerHTML.trim()!==t.innerHTML.trim()) t.innerHTML=s.innerHTML;
    const sync=()=>{
      if(document.activeElement===t) return;
      if(s.type==='checkbox') t.checked=s.checked; else t.value=s.value;
    };
    sync(); s.addEventListener('input',sync); s.addEventListener('change',sync);
    const commit=()=>{
      if(t.type==='checkbox') s.checked=t.checked; else s.value=t.value;
      s.dispatchEvent(new Event('input',{bubbles:true}));
      s.dispatchEvent(new Event('change',{bubbles:true}));
    };
    t.addEventListener('input',commit);
    t.addEventListener('change',commit);
    t.addEventListener('focus',sync);
    mirrorNumeric._all = mirrorNumeric._all || [];
    mirrorNumeric._all.push(sync);
  }
  function syncToolOptions(){ (mirrorNumeric._all || []).forEach(fn=>fn()); }
  window.__pfV4SyncToolOptions = syncToolOptions;

  function boot(){
    body.classList.add('ui-v4');
    if(document.body.classList.contains('viewer')) return;

    /* 先完成 v3 的既有迁移，再执行 v4 分区 */
    const tl=$('tabList');
    if(tl){
      listHeadEl = tl.querySelector('.listhead');
      statsEl = tl.querySelector('.stats');
      statsActionsEl = statsEl ? statsEl.querySelector('.btns') : null;
      countEl = $('count');
      if(countEl) countEl.classList.add('ui-full-count');
      move(listHeadEl, $('olListSlot'));
      move($('listBox'), $('olListSlot'));
      move(statsEl, $('olStatsSlot'));
    }
    const tb=$('tabBuild');
    if(tb){
      const first=tb.querySelector(':scope > .sect');
      if(first) Array.from(first.querySelectorAll(':scope > .kv')).forEach(k => move(k, $('piParam')));
    }
    moveSect('tabParam','新建默认参数',$('piParam'));
    moveSect('tabBuild','视角',$('piView'));
    moveSect('tabBuild','显示',$('piView'));
    moveSect('tabOut','底图对照',$('piView'));
    moveSect('tabBuild','通用模型库',$('piModel'));
    moveSect('tabBuild','外部模型 FBX',$('piModel'));
    moveSect('tabBuild','手柄图例',$('piModel'));
    moveSect('tabOut','文件',$('piFile'));
    moveSect('tabOut','导出模型',$('piFile'));
    moveSect('tabOut','发布到展示端',$('piFile'));

    /* 左侧五大视图：按语义搬迁原始节点 */
    const buildFirst = $('tabBuild').querySelector(':scope > .sect');
    if(buildFirst){
      const title=buildFirst.querySelector('.ttl');
      if(title) title.textContent='建模工具';
      move(buildFirst,$('uiBuildTools'));
      // 吸附/方向在 v3 已被移到 piParam，找回并放入顶部选项组
      ['chkSnap','dAng'].forEach(id => { const e=$(id); if(e) move(e.closest('.kv'), $('uiBuildSnap')); });
    }
    moveSect('tabParam','新建默认参数',$('uiBuildDefaultsBody'));
    moveSect('tabBuild','视角',$('uiBuildViewBody'));
    moveSect('tabBuild','展示端站点相机',$('uiBuildViewBody'));
    const display=moveSect('tabBuild','显示',$('uiBuildViewBody'));
    if(display) $('uiBuildViewBody').appendChild(display);
    moveSect('tabBuild','手柄图例',$('uiBuildLegendBody'));
    const rbNav = document.querySelector('#rightbar > .rb-sec:last-child .rb-nav');
    if(rbNav){ const navBox=document.createElement('div'); navBox.className='ui-subhead'; navBox.textContent='鼠标导航'; rbNav.parentNode.replaceWith(navBox); $('uiBuildLegendBody').appendChild(navBox); $('uiBuildLegendBody').appendChild(rbNav); }
    rbStatsEl=$('rbStats'); if(rbStatsEl) $('uiDataStats').appendChild(rbStatsEl);
    const saveTip=$('autosaveTip'), saveHolder=document.querySelector('#statusbar .sb-save');
    if(saveTip && saveHolder){ saveHolder.textContent=''; saveHolder.appendChild(saveTip); }
    moveSect('tabBuild','通用模型库',$('uiResourceBody'));
    moveSect('tabBuild','外部模型 FBX',$('uiResourceBody'));
    moveSect('tabOut','文件',$('uiDeliveryBody'));
    moveSect('tabOut','导出模型',$('uiDeliveryBody'));
    moveSect('tabOut','发布到展示端',$('uiDeliveryBody'));
    moveSect('tabOut','底图对照',$('uiDeliveryBody'));
    // 视图页中的底图/视角节点（v3 已迁移）也收回新位置
    ['piView','piModel','piFile','piParam'].forEach(id => {
      const pane=$(id); if(!pane) return;
      Array.from(pane.querySelectorAll(':scope > .sect')).forEach(sec => {
        const title=sec.querySelector('.ttl')?.textContent.trim() || '';
        if(title==='底图对照') move(sec,$('uiDeliveryBody'));
        else if(title==='视角'||title==='显示') move(sec,$('uiBuildViewBody'));
        else if(title==='通用模型库'||title==='外部模型 FBX') move(sec,$('uiResourceBody'));
        else if(title==='手柄图例') move(sec,$('uiBuildLegendBody'));
        else if(title==='文件'||title==='导出模型'||title==='发布到展示端') move(sec,$('uiDeliveryBody'));
        else if(title==='新建默认参数') move(sec,$('uiBuildDefaultsBody'));
      });
    });
    // 顶部工具区原 kv 已被移走，保留空标题即可
    document.querySelectorAll('#uiBuildTools > .sect, #uiResourceBody > .sect, #uiDeliveryBody > .sect, #uiBuildViewBody > .sect, #uiBuildLegendBody > .sect, #uiBuildDefaultsBody > .sect').forEach(sec => sec.classList.add('ui-group'));
    // 显示与视角合并到同一个折叠组，去掉重复外边框
    $('uiBuildViewBody').querySelectorAll('.sect').forEach(s => { s.style.padding='0'; s.style.border='0'; s.style.marginBottom='10px'; });
    $('uiBuildViewBody').querySelectorAll('.sect:last-child').forEach(s => { s.style.marginBottom='0'; });

    /* 顶部工具选项：镜像已有控件，不产生重复 ID */
    mirrorNumeric('chkSnap','utoSnapChk');
    mirrorNumeric('dAng','utoAng');
    mirrorNumeric('dDN','utoDN');
    syncMode((window.PF && PF.ST && PF.ST.mode) || 'select');

    /* 事件：活动栏 / 空状态 / 抽屉 / 检查器 */
    $('uiActivity').addEventListener('click', e => {
      const b=e.target.closest('.ua-btn[data-view]'); if(b) setView(b.dataset.view,{openLeft:true});
    });
    $('uiActivity').addEventListener('keydown', e => {
      if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      const all=[...document.querySelectorAll('#uiActivity .ua-btn[data-view]')];
      let i=all.indexOf(document.activeElement); if(i<0) return;
      e.preventDefault();
      if(e.key==='Home') i=0; else if(e.key==='End') i=all.length-1;
      else if(e.key==='ArrowUp'||e.key==='ArrowLeft') i=(i+all.length-1)%all.length;
      else i=(i+1)%all.length;
      all[i].focus(); setView(all[i].dataset.view,{openLeft:true});
    });
    document.querySelectorAll('[data-empty-view]').forEach(b => b.addEventListener('click',()=>setView(b.dataset.emptyView,{openLeft:true})));
    $('uaCollapse').addEventListener('click',()=>setLeftCollapsed(!body.classList.contains('left-collapsed')));
    $('btnDrawer').addEventListener('click',()=>setDrawer(!drawerOpen));
    $('uiDrawerClose').addEventListener('click',()=>setDrawer(false));
    $('uiDataDrawer').addEventListener('click',()=>setDrawer(!drawerOpen));
    $('uiSceneToData').addEventListener('click',()=>setView('data',{openLeft:true}));
    $('tbQuickLib').addEventListener('click',()=>{ setView('resource',{openLeft:true}); $('btnLib')?.click(); });
    $('tbQuickImport').addEventListener('click',()=>{ setView('resource',{openLeft:true}); $('fileFBX')?.click(); });
    $('tbQuickBOM').addEventListener('click',()=>setView('data',{openLeft:true}));
    $('tbQuickShot').addEventListener('click',()=>$('btnPNG')?.click());
    $('tbInspector').addEventListener('click',()=>setRightOpen(isNarrow() ? !body.classList.contains('right-open') : body.classList.contains('right-collapsed')));
    $('sbInspector').addEventListener('click',()=>setRightOpen(true));
    $('uiInspClose').addEventListener('click',()=>{
      // 窄屏：仅收起抽屉并保留选择，避免空选择分支立即重新打开；宽屏：保持原“取消选择”语义
      if(isNarrow()) closeRight();
      else if(window.PF) PF.setSel(null);
      else $('propsClose')?.click();
    });
    $('propsClose').addEventListener('click',()=>{ if(isNarrow()) closeRight(); });
    $('uiRightScrim').addEventListener('click',closeRight);
    $('uiInspFocus').addEventListener('click',()=>$('vSel')?.click());
    $('uiInspLocate').addEventListener('click',()=>{
      setView('scene',{openLeft:true});
      const sel=window.PF && PF.ST && PF.ST.sel; if(!sel) return;
      requestAnimationFrame(()=>{
        const row=document.querySelector('#uiSceneList .row[data-id="'+CSS.escape(sel.id)+'"]');
        if(row){ row.scrollIntoView({block:'center',behavior:'smooth'}); row.animate?.([{background:'rgba(242,185,15,.24)'},{background:'rgba(32,42,51,1)'}],{duration:900}); }
      });
    });

    /* 顶栏菜单：保留 v3 全部命令，并补充常用目的地 */
    const menu=$('tbMenu');
    if(menu && !menu.__v4Ready){
      menu.__v4Ready = true;
      const MENU = [
        ['文件', [
          ['保存本机','btnSave'],['读取本机','btnLoadLocal'],null,
          ['导出 JSON','btnExport'],['导入 JSON','fileImp'],null,
          ['项目管理器','btnProjMgr'],['重载参考站场','btnDemo'],['清空当前站点','btnClear','danger'],null,
          ['导出 OBJ','btnOBJ'],['导出 GLB','btnGLB'],['导出 DXF','btnDXF'],['导出 PNG','btnPNG'],['导出清单 / BOM','btnBOM']
        ]],
        ['编辑', [
          ['撤销','btnUndo'],['重做','btnRedo'],null,
          ['检查连接','btnCheck'],['导出清单 / BOM','btnBOM']
        ]],
        ['视图', [
          ['顶视','vTop'],['轴测 45°','vIso'],['全览','vFit'],['对准选中','vSel'],['复位视角','vReset']
        ]],
        ['帮助', [
          ['操作指引','btnHelp'],['手柄与操作图例','__v4legend']
        ]]
      ];
      menu.innerHTML = MENU.map(([label, items]) => {
        const pop = items.map(it => {
          if(!it) return '<div class="sep"></div>';
          const [txt, id, cls] = it;
          const act = id.startsWith('__') ? '' : `data-act="${id}"`;
          const v4 = id.startsWith('__') ? `data-v4act="${id}"` : '';
          return `<button ${act} ${v4}${cls?' class="'+cls+'"':''}>${txt}</button>`;
        }).join('');
        return `<div class="tb-dd"><button>${label}</button><div class="tb-pop">${pop}</div></div>`;
      }).join('');
      const extra=document.createElement('div'); extra.className='tb-dd';
      extra.innerHTML='<button>工作区</button><div class="tb-pop">'+
        [['场景大纲','__v4scene'],['建造工具','__v4build'],['模型资源','__v4resource'],['清单与统计','__v4data'],['项目交付','__v4delivery'],null,['底部清单抽屉','__v4drawer'],['显示 / 隐藏检查器','__v4inspector']]
          .map(it=>it?`<button data-v4act="${it[1]}">${it[0]}</button>`:'<div class="sep"></div>').join('')+'</div>';
      menu.appendChild(extra);
      menu.addEventListener('click',e=>{
        const dd=e.target.closest('.tb-dd');
        const item=e.target.closest('.tb-pop button');
        if(item){
          const id=item.dataset.act;
          if(id){ $(id)?.click(); }
          const a=item.dataset.v4act;
          if(a==='__v4legend'){ setView('build',{openLeft:true}); $('uiBuildLegend').open=true; $('uiBuildLegend').scrollIntoView(); }
          else if(a && ['scene','build','resource','data','delivery'].includes(a.slice(4))) setView(a.slice(4),{openLeft:true});
          else if(a==='__v4drawer') setDrawer(!drawerOpen);
          else if(a==='__v4inspector') setRightOpen(isNarrow() ? !body.classList.contains('right-open') : body.classList.contains('right-collapsed'));
          menu.querySelectorAll('.tb-dd').forEach(d=>d.classList.remove('open'));
          return;
        }
        if(dd && e.target===dd.querySelector(':scope > button')){
          const was=dd.classList.contains('open');
          menu.querySelectorAll('.tb-dd').forEach(d=>d.classList.remove('open'));
          dd.classList.toggle('open',!was); return;
        }
        if(!dd) menu.querySelectorAll('.tb-dd').forEach(d=>d.classList.remove('open'));
      });
      document.addEventListener('click',e=>{ if(!menu.contains(e.target)) menu.querySelectorAll('.tb-dd').forEach(d=>d.classList.remove('open')); });
    }

    /* 键盘：Ctrl+B 侧栏；Esc 关闭窄屏抽屉/菜单 */
    document.addEventListener('keydown',e=>{
      if(e.ctrlKey && !e.shiftKey && !e.altKey && (e.key==='b'||e.key==='B')){ e.preventDefault(); setLeftCollapsed(!body.classList.contains('left-collapsed')); return; }
      if(e.key==='Escape'){
        const openMenus=menu ? menu.querySelectorAll('.tb-dd.open') : [];
        if(openMenus.length){
          openMenus.forEach(d=>d.classList.remove('open'));
          // 菜单只处理自己的 Esc，不能继续冒泡到原业务快捷键清除选择
          e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
          return;
        }
      }
    },true);
    window.__pfV4InspectorEsc = () => {
      // 在原 Esc 优先级中调用：帮助已处理后才执行；项目管理器保持原清选行为
      if(isNarrow() && body.classList.contains('right-open') && !$('projMgr').classList.contains('on')){
        closeRight();
        return true;
      }
      return false;
    };
    window.addEventListener('resize',()=>{ syncRightA11y(isNarrow() ? body.classList.contains('right-open') : !body.classList.contains('right-collapsed')); });

    /* 恢复 UI 偏好 */
    setView(PREF.view || 'scene');
    setLeftCollapsed(!!PREF.leftCollapsed);
    setDrawer(!!PREF.drawer);
    setRightOpen(isNarrow() ? false : !PREF.rightCollapsed);
    if(PREF.view === 'data' && rbStatsEl) $('uiDataStats').appendChild(rbStatsEl);
    placeListAndStats();
    // 动态面板可能已经渲染（极少见），补一次分组
    if(window.PF && PF.ST && PF.ST.sel && window.__pfV4Props){
      const s=PF.ST.sel;
      const info={p:s.type==='pipe'?PF.ST.pipes.find(x=>x.id===s.id):null,v:s.type==='valve'?PF.ST.valves.find(x=>x.id===s.id):null,fl:s.type==='flange'?PF.ST.flanges.find(x=>x.id===s.id):null,d:s.type==='device'?PF.ST.devices.find(x=>x.id===s.id):null,md:s.type==='model'?PF.ST.models.find(x=>x.id===s.id):null};
      window.__pfV4Props(info);
    }
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',boot);
  else boot();
})();
