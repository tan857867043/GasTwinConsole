// 验收 UI v4：五工作区 / 共享业务节点 / 工具同步 / 检查器分组 / 响应式 / viewer
// 用法：先启动静态服务与 Chromium CDP（9344），或传入 BASE；脚本不连接真实用户浏览器数据。
const port = process.env.CDP_PORT || 9344;
const BASE = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

async function main() {
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = tabs.find(t => t.type === 'page');
  if (!page) throw new Error('未找到 CDP page；请用独立 Chromium 配置启动远程调试端口 ' + port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.text || 'exception');
  };
  const send = (method, params = {}) => new Promise((resolve,reject) => { const n = ++id; const timer=setTimeout(()=>{pending.delete(n);reject(new Error('CDP timeout '+method))},30000); pending.set(n, m=>{clearTimeout(timer);resolve(m)}); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' :: ' + expression);
    return r.result?.result?.value;
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const results = {};
  const check = (name, pass, data) => { results[name] = { pass: !!pass, data }; console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(data ?? '')); };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE }); await wait(6000);
  console.log('STEP loaded');
  const originalProject = await ev('window.PF && PF.PROJ.current()');
  console.log('STEP project', originalProject);
  const testProject = originalProject ? await ev(`(async()=>{window.confirm=()=>true;return await PF.projCreate('UI4_verify_'+Date.now(),false)})()`) : null;
  console.log('STEP isolated', testProject);

  try {
    results.layout = await ev(`(()=>{
      const views=[...document.querySelectorAll('#uiActivity [data-view]')].map(b=>b.dataset.view);
      const panels=[...document.querySelectorAll('.ui-view[data-view-panel]')];
      const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);
      const dup=[...new Set(ids.filter((x,i)=>ids.indexOf(x)!==i))];
      const app=document.getElementById('app').getBoundingClientRect();
      return { body:document.body.classList.contains('ui-v4'), views, panels:panels.length, dup,
        appW:Math.round(app.width), appH:Math.round(app.height),
        listSingle:document.querySelectorAll('#listBox').length===1,
        statsSingle:document.querySelectorAll('#stats').length===1 };
    })()`);
    results.layout.pass = results.layout.body && results.layout.views.join(',') === 'scene,build,resource,data,delivery'
      && results.layout.panels === 5 && results.layout.dup.length === 0 && results.layout.appW > 500 && results.layout.appH > 400
      && results.layout.listSingle && results.layout.statsSingle;
    check('五工作区与唯一业务节点', results.layout.pass, results.layout);

    results.menu = await ev(`(()=>{
      const dd=document.querySelector('#tbMenu .tb-dd'); dd.querySelector(':scope > button').click();
      const opened=dd.classList.contains('open');
      const items=[...dd.querySelectorAll('.tb-pop button')].map(b=>b.textContent.trim());
      document.body.click();
      return {opened,count:items.length,hasExport:items.includes('导出 JSON'),hasGLB:items.includes('导出 GLB')};
    })()`);
    results.menu.pass = results.menu.opened && results.menu.count >= 10 && results.menu.hasExport && results.menu.hasGLB;
    check('应用栏菜单', results.menu.pass, results.menu);

    await ev(`document.querySelector('.ua-btn[data-view="build"]').click()`);
    results.toolbar = await ev(`(async()=>{
      document.getElementById('vt_draw').click(); await new Promise(r=>setTimeout(r,100));
      const draw={mode:PF.ST.mode,tool:document.getElementById('vt_draw').classList.contains('on'),left:document.getElementById('m_draw').classList.contains('on')};
      const ang=document.getElementById('utoAng');ang.value='45';ang.dispatchEvent(new Event('change',{bubbles:true}));
      const angle=document.getElementById('dAng').value;
      document.getElementById('m_select').click();
      return {...draw,angle};
    })()`);
    results.toolbar.pass = results.toolbar.mode === 'draw' && results.toolbar.tool && results.toolbar.left && results.toolbar.angle === '45';
    check('工具同步与顶部选项', results.toolbar.pass, results.toolbar);

    await ev(`(async()=>{
      PF.ST.pipes.push({id:PF.nid(),pts:[[-3,1,-2],[3,1,-2]],dn:.2,y:1,bend:1.5,fl:0,jf:false,sup:0,color:'yellow',capS:'flat',capE:'flat'});
      PF.rebuild(); PF.setSel({type:'pipe',id:PF.ST.pipes[0].id}); await new Promise(r=>setTimeout(r,150));
    })()`);
    results.inspector = await ev(`(()=>{
      const groups=[...document.querySelectorAll('#props .pgroup')].map(g=>g.dataset.pg);
      const required=['pDN','pY','pBend','pFl','pJF','pSup','pCapS','pCapE','pColor','pDel','pRev'];
      const missing=required.filter(id=>!document.getElementById(id));
      const title=document.getElementById('uiInspName').textContent;
      return {groups,missing,title,empty:document.getElementById('uiInspectorEmpty').offsetParent!==null};
    })()`);
    results.inspector.pass = results.inspector.groups.length >= 4 && results.inspector.missing.length === 0 && results.inspector.title.includes('管段') && !results.inspector.empty;
    check('管道检查器分组与完整字段', results.inspector.pass, results.inspector);

    await ev(`document.querySelector('.ua-btn[data-view="data"]').click()`);
    results.data = await ev(`(()=>{
      const inData=document.getElementById('uiDataList').contains(document.getElementById('listBox'));
      const stats=document.getElementById('uiDataStats').contains(document.getElementById('stats'));
      const buttons=['btnCheck','btnBOM'].every(id=>document.getElementById(id).getBoundingClientRect().height>0);
      document.getElementById('btnDrawer').click();
      const drawer=document.body.classList.contains('drawer-open');
      const drawerHasList=document.getElementById('uiDrawerList').contains(document.getElementById('listBox'));
      document.getElementById('uiDrawerClose').click();
      return {inData,stats,buttons,drawer,drawerHasList,closed:!document.body.classList.contains('drawer-open')};
    })()`);
    results.data.pass = Object.values(results.data).every(Boolean);
    check('数据视图与底部抽屉', results.data.pass, results.data);

    results.prefs = await ev(`(async()=>{
      document.querySelector('.ua-btn[data-view="resource"]').click();
      document.getElementById('uaCollapse').click();
      await new Promise(r=>setTimeout(r,80));
      const raw=JSON.parse(localStorage.getItem('pipeforge:ui:v4')||'{}');
      const project=PF.serialize();
      return {view:raw.view,leftCollapsed:raw.leftCollapsed,hasUiKey:JSON.stringify(project).includes('pipeforge:ui:v4')};
    })()`);
    results.prefs.pass = results.prefs.view === 'resource' && results.prefs.leftCollapsed === true && !results.prefs.hasUiKey;
    check('独立 UI 偏好且不进项目快照', results.prefs.pass, results.prefs);
    await ev(`if(document.body.classList.contains('left-collapsed'))document.getElementById('uaCollapse').click()`);

    await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 720, deviceScaleFactor: 1, mobile: false }); await wait(250);
    results.narrow = await ev(`(()=>{
      document.getElementById('sbInspector').click();
      const open=document.body.classList.contains('right-open') && !document.getElementById('rightbar').hasAttribute('inert');
      const rect=document.getElementById('rightbar').getBoundingClientRect();
      document.getElementById('uiInspClose').click();
      const closed=!document.body.classList.contains('right-open') && document.getElementById('rightbar').hasAttribute('inert');
      return {open,visible:rect.left>=0&&rect.width>0,closed,overflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    results.narrow.pass = results.narrow.open && results.narrow.visible && results.narrow.closed && !results.narrow.overflow;
    check('窄屏检查器与焦点隔离', results.narrow.pass, results.narrow);

    await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: BASE.replace('.html', '.html?viewer=1&station=pj') }); await wait(2800);
    results.viewer = await ev(`(()=>{
      const d=id=>{const e=document.getElementById(id);return e?getComputedStyle(e).display:'missing'};
      return {topbar:d('topbar'),activity:d('uiActivity'),rightbar:d('rightbar'),statusbar:d('statusbar'),drawer:d('uiDrawer'),tools:d('uiToolOptions'),
        appW:document.getElementById('app').clientWidth,pf:!!window.PF,hud:getComputedStyle(document.getElementById('viewerHud')).display};
    })()`);
    results.viewer.pass = ['topbar','activity','rightbar','statusbar','drawer','tools'].every(k=>results.viewer[k]==='none')
      && results.viewer.appW > 1500 && results.viewer.pf;
    check('viewer 兼容', results.viewer.pass, results.viewer);
  } finally {
    if (testProject && originalProject) {
      await send('Page.navigate', { url: BASE }); await wait(2500);
      await ev(`(async()=>{window.confirm=()=>true;try{PF.projSwitch(${JSON.stringify(originalProject)});await PF.projDelete(${JSON.stringify(testProject)});}catch(e){}})()`).catch(()=>{});
    }
  }

  results.errors = errors;
  results.pass = Object.entries(results).filter(([k])=>k!=='errors').every(([,v])=>v.pass) && errors.length===0;
  console.log(JSON.stringify({pass:results.pass,errors},null,2));
  ws.close();
  if (!results.pass) process.exit(2);
}
main().catch(e => { console.error(e); process.exit(1); });
