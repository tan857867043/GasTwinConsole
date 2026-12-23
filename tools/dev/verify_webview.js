/* 验证 P0：三维查看器独立进程 + 切站时地图主线程零长任务 */
const electron = require('electron');
const app = electron.app, BrowserWindow = electron.BrowserWindow, wcModule = electron.webContents;
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..', '..');   // tools/dev → 仓库根
const OUT = path.join(ROOT, '.screenshots', 'webview_detail.png');

let pass = 0, fail = 0;
function check(name, ok, info) { (ok ? pass++ : fail++); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info != null ? ' :: ' + info : '')); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1480, height: 920, show: false, frame: false, backgroundColor: '#080c11',
    webPreferences: { preload: path.join(ROOT, 'desktop', 'preload.js'), contextIsolation: true, nodeIntegration: false, webviewTag: true } });
  const errors = [];
  win.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 3 && !/device:connect/.test(msg)) errors.push(msg.slice(0, 200)); });
  win.webContents.on('render-process-gone', (_e, d) => errors.push('RENDER_GONE ' + JSON.stringify(d)));
  win.show();
  await win.loadFile(path.join(ROOT, 'index.html'));

  // 等启动完成
  let booted = false;
  for (let i = 0; i < 80; i++) {
    booted = await win.webContents.executeJavaScript('!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone())');
    if (booted) break;
    await sleep(200);
  }
  check('启动完成', booted);
  await sleep(1600); // 开场动画

  // 注入长任务监控
  await win.webContents.executeJavaScript(`(function(){
    window.__long=[];
    try{ new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__long.push(Math.round(e.duration));});}).observe({entryTypes:['longtask']}); }catch(e){}
  })()`);

  const gwc = () => wcModule.getAllWebContents().find(wc => wc.getType() === 'webview');
  check('webview 已创建', !!gwc());
  const mainPid = win.webContents.getProcessId();
  const wvPid = gwc() ? gwc().getProcessId() : -1;
  check('独立 renderer 进程', mainPid !== wvPid, 'main=' + mainPid + ' viewer=' + wvPid);

  // 进入第一站（检查首次进入详情的主线程长任务）
  await win.webContents.executeJavaScript('window.__long.length=0');
  await win.webContents.executeJavaScript(`document.querySelectorAll('.st-item')[0].click()`);
  await sleep(4200);
  const enterLongs = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__long)'));
  let detailOpen = await win.webContents.executeJavaScript('window.__dtApp.isDetailOpen()');
  check('详情页打开', detailOpen);
  const viewerOk = await win.webContents.executeJavaScript('window.__dtApp.viewerReady()');
  check('三维查看器就绪', viewerOk);
  check('首次进入详情无长任务(>120ms)', enterLongs.filter(d => d > 120).length === 0, JSON.stringify(enterLongs));
  // 整体详情页截图：确认 webview 在三栏布局中位置正确、加载层已收起、无遮挡
  const whole = await win.webContents.capturePage();
  fs.writeFileSync(path.join(ROOT, '.screenshots', 'webview_detail_whole.png'), whole.toPNG());
  const layout = JSON.parse(await win.webContents.executeJavaScript(`(function(){
    var w=document.getElementById('modelFrame').getBoundingClientRect();
    var s=document.getElementById('stageSkel');
    return JSON.stringify({x:Math.round(w.x),y:Math.round(w.y),w:Math.round(w.width),h:Math.round(w.height),
      skelHidden:s.classList.contains('hide'),tag:document.getElementById('modelFrame').tagName});
  })()`));
  check('webview 标签与尺寸', layout.tag === 'WEBVIEW' && layout.w > 300 && layout.h > 200, JSON.stringify(layout));
  check('加载层已收起', layout.skelHidden);
  // guest 画布尺寸须匹配容器（否则三维只占顶部一条、下方留黑）
  const canvasFit = gwc() ? JSON.parse(await gwc().executeJavaScript(`(function(){
    var app=document.querySelector('#app')||document.body;
    var c=document.querySelector('canvas');
    return JSON.stringify({cw:c?c.clientWidth:0,ch:c?c.clientHeight:0,aw:app.clientWidth,ah:app.clientHeight});
  })()`)) : null;
  check('三维画布充满容器', !!canvasFit && canvasFit.ch > canvasFit.ah * 0.7, JSON.stringify(canvasFit));

  // 截图三维视图
  if (gwc()) {
    const img = await gwc().capturePage();
    fs.writeFileSync(OUT, img.toPNG());
    check('三维视图截图', img.getSize().width > 100);
  }

  // 清空长任务后切站
  await win.webContents.executeJavaScript('window.__long.length=0');
  await win.webContents.executeJavaScript(`window.__dtApp.stepStation(1)`);
  await sleep(3500);
  const longs = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__long)'));
  const scene2 = await win.webContents.executeJavaScript('document.body.dataset.scene');
  check('切站成功', !!scene2, 'scene=' + scene2);
  const realLongs = longs.filter(d => d > 120);
  check('切站无长任务(>120ms)', realLongs.length === 0, JSON.stringify(longs));
  // 切站后三维画面确实变化（字节差异佐证场景已重建）
  if (gwc()) {
    const png2 = (await gwc().capturePage()).toPNG();
    const png1 = fs.readFileSync(OUT);
    check('三维画面已切换', !png1.equals(png2), png1.length + ' -> ' + png2.length + ' bytes');
  }
  check('无 console 错误', errors.length === 0, JSON.stringify(errors));
  console.log('---- ' + pass + '/' + (pass + fail) + ' 通过 ----');
  app.exit(fail ? 1 : 0);
}).catch(e => { console.error('FATAL', e); app.exit(1); });
