// 展示端交互验收：无头 Edge + CDP 执行断言并输出结果
// 用法: node tools/verify_display.mjs [url]
import { spawn } from 'child_process';
const url = process.argv[2] || 'file:///E:/PY/管道建模工具/index.html';
const port = 9500 + Math.floor(Math.random() * 80);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const userDir = 'E:/PY/管道建模工具/.screenshots/_edge_profile_' + port;
const proc = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-extensions',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userDir, '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const errors = [];

async function main() {
  let tabs;
  for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch (e) { await sleep(300); } }
  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails || {};
      errors.push('EXC ' + (d.text || '') + ' ' + ((d.exception && (d.exception.description || d.exception.value)) || '') + ' @L' + (d.lineNumber + 1));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('CONSOLE ' + (m.params.args || []).map(a => a.value || a.description || '').join(' '));
    }
  };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return { __err: r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || '') };
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  // 等待启动预加载与加载界面淡出完成（无头环境较慢，最多等 30s）
  for (let i = 0; i < 120; i++) {
    const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && !document.getElementById('bootScreen'))");
    if (ok) break;
    await sleep(250);
  }
  await sleep(1900); // 开场总览动画结束

  // 0. 启动预加载与加载界面
  check('启动加载界面已结束并移除', await ev("!document.getElementById('bootScreen')"));
  check('首屏渲染已放行', await ev("window.__dtApp.bootDone()"));
  check('三维引擎已预加载就绪', await ev("window.__dtApp.viewerReady()"));
  check('首屏瓦片已预热（z9 + 高程）', await ev("(function(){var p=window.__dtPerf();return p.tiles>=60&&p.hillTiles>=60;})()"), await ev("JSON.stringify(window.__dtPerf())"));

  // 1. 基础加载
  check('页面标题', (await ev('document.title')).includes('数字孪生监控台'), await ev('document.title'));
  check('站场列表 6 项', await ev("document.querySelectorAll('#stationList .st-item').length") === 6);
  check('筛选计数', await ev("document.querySelector('#sideFilter button[data-filter=warn] em').textContent") === '1');
  check('统计卡片', (await ev("document.querySelector('#ovStations').textContent")).includes('6'), await ev("document.querySelector('#ovStations').textContent"));
  check('界面不含继电器控制入口', await ev("!document.querySelector('#ctrlBtn') && !document.querySelector('#stCtrl') && !document.querySelector('#ctrlDrawer') && !document.querySelector('#dtCtrlBtn')"));

  // 2. 筛选与搜索
  await ev("document.querySelector('#sideFilter button[data-filter=warn]').click()");
  check('筛选预警 → 1 项可见', await ev("[...document.querySelectorAll('#stationList .st-item')].filter(x=>!x.classList.contains('filtered-out')).length") === 1);
  await ev("document.querySelector('#sideFilter button[data-filter=all]').click()");
  await ev("(()=>{const i=document.querySelector('#stationSearch'); i.value='南坝'; i.dispatchEvent(new Event('input'));})()");
  check('搜索“南坝” → 1 项', await ev("[...document.querySelectorAll('#stationList .st-item')].filter(x=>!x.classList.contains('filtered-out')).length") === 1);
  await ev("(()=>{const i=document.querySelector('#stationSearch'); i.value=''; i.dispatchEvent(new Event('input'));})()");

  // 2.5 地图工具：倾斜 / 高程 / 使用说明
  await ev("document.querySelector('#tiltBtn').click()");
  check('2.5D 倾斜可关闭', await ev("!document.querySelector('#mapView').classList.contains('tilted')"));
  await ev("document.querySelector('#tiltBtn').click()");
  check('2.5D 倾斜可恢复', await ev("document.querySelector('#mapView').classList.contains('tilted')"));
  await ev("document.querySelector('#hillBtn').click()");
  check('高程起伏可关闭', await ev("!document.querySelector('#hillBtn').classList.contains('on')"));
  await ev("document.querySelector('#hillBtn').click()");
  check('高程起伏可恢复', await ev("document.querySelector('#hillBtn').classList.contains('on')"));
  await ev("document.querySelector('#aboutBtn').click()");
  check('使用说明弹窗打开', await ev("document.querySelector('#aboutModal').classList.contains('open')"));
  await ev("document.querySelector('#aboutClose').click()");
  check('使用说明弹窗关闭', await ev("!document.querySelector('#aboutModal').classList.contains('open')"));

  // 3. 侧栏折叠
  await ev("document.querySelector('#sideToggle').click()");
  check('侧栏折叠', await ev("document.querySelector('#side').classList.contains('collapsed')"));
  await ev("document.querySelector('#sideToggle').click()");
  check('侧栏展开', await ev("!document.querySelector('#side').classList.contains('collapsed')"));

  // 4. 大屏外壳：主菜单浮层 / 检查器标签 / 占位数据 / 面板
  await ev("document.querySelector('#menuBtn').click()");
  await sleep(150);
  check('主菜单浮层展开', await ev("document.querySelector('#menubar').classList.contains('open')"));
  const menuCount = await ev("document.querySelectorAll('#menuStations .menu-item').length");
  check('站场菜单列出 6 座站场', menuCount === 6, menuCount);
  check('大屏数据组件已渲染', await ev("document.querySelectorAll('#linkBars .bl-row').length") === 5 && await ev("document.querySelectorAll('#weekChart .wk-col').length") === 7 && await ev("!!document.querySelector('#ovRing .ov-ring-in b')"));
  check('检查器占位数据已渲染', await ev("document.querySelectorAll('#linkTable tr').length") === 5 && await ev("document.querySelectorAll('#alarmFeed .feed-row').length") >= 3,
    await ev("document.querySelectorAll('#linkTable tr').length + '/' + document.querySelectorAll('#alarmFeed .feed-row').length"));
  await ev("document.querySelector('#inspTabs button[data-tab=props]').click()");
  check('检查器切到“属性”页', await ev("document.querySelector('#pane-props').classList.contains('on') && !document.querySelector('#pane-overview').classList.contains('on')"));
  await ev("document.querySelector('#inspTabs button[data-tab=overview]').click()");
  check('检查器切回“概览”页', await ev("document.querySelector('#pane-overview').classList.contains('on')"));
  check('停靠面板分隔条存在', await ev("document.querySelectorAll('#workspace .splitter').length") === 2);
  await ev("document.querySelector('#inspToggle').click()");
  check('监视面板可折叠', await ev("document.querySelector('#inspector').classList.contains('collapsed')"));
  await ev("document.querySelector('#inspToggle').click()");
  check('监视面板可展开', await ev("!document.querySelector('#inspector').classList.contains('collapsed')"));

  // 4.5 站场菜单进入详情
  await ev("document.querySelector('#menuBtn').click()");
  await sleep(150);
  await ev("document.querySelector('#menuStations .menu-item[data-cmd=\"station:pj\"]').click()");
  await sleep(3800);
  check('站场菜单进入详情', await ev("document.querySelector('#detailView').classList.contains('open') && window.__dtApp.currentStation()==='pj'"), await ev("window.__dtApp.currentStation()"));
  check('详情标题为屏锦', (await ev("document.querySelector('#dtName').textContent")) === '屏锦输气站');
  check('属性面板随选中站场切换', (await ev("document.querySelector('#propTitle').textContent")) === '屏锦输气站', await ev("document.querySelector('#propTitle').textContent"));

  // 5. 详情页：报警文字 / 上一站下一站
  await sleep(2500);
  check('报警事件文字非空', await ev("document.querySelector('#alarmList .alarm-row p').textContent.length") > 3, await ev("document.querySelector('#alarmList .alarm-row p')?.textContent"));
  await ev("document.querySelector('#dtNext').click()");
  await sleep(1200);
  check('下一站 → 忠县', (await ev("document.querySelector('#dtName').textContent")) === '忠县输气站', await ev("document.querySelector('#dtName').textContent"));
  await ev("document.querySelector('#dtPrev').click()");
  await sleep(1200);
  check('上一站 → 屏锦', (await ev("document.querySelector('#dtName').textContent")) === '屏锦输气站', await ev("document.querySelector('#dtName').textContent"));

  // 6. 通讯链路：模拟网关 + 测试发送
  check('模拟网关已连接', await ev("window.DTComm.getState().status") === 'connected', await ev("JSON.stringify(window.DTComm.getState())"));
  check('状态栏链路指示为模拟网关', await ev("document.querySelector('#linkPill').classList.contains('sim') && document.querySelector('#linkPillTxt').textContent==='模拟网关'"), await ev("document.querySelector('#linkPill').className"));
  await ev("document.querySelector('#linkPill').click()");
  await sleep(450);
  check('链路抽屉打开', await ev("document.querySelector('#linkDrawer').classList.contains('open')"));
  await ev("document.querySelector('#testPayload').value='PING'; document.querySelector('#testSend').click()");
  await sleep(700);
  check('测试发送收到 ACK', (await ev("document.querySelector('#testReply').textContent")).includes('ACK PING'), await ev("document.querySelector('#testReply').textContent"));
  check('通讯日志记录收发', (await ev("document.querySelector('#logBox').textContent")).includes('发送 → PING') && (await ev("document.querySelector('#logBox').textContent")).includes('接收 ← ACK PING'));
  await ev("(()=>{const i=document.querySelector('#testPayload'); i.value='01 03 00 00 00 01 84 0A'; i.dispatchEvent(new Event('input'));})()");

  // 7. TCP 配置与浏览器降级
  await ev("document.querySelector('#modeSeg button[data-mode=tcp]').click()");
  await sleep(250);
  check('切到 TCP 显示地址/端口字段', await ev("document.querySelector('#tcpFields').style.display !== 'none'"));
  check('TCP 默认地址/端口', await ev("document.querySelector('#cfgHost').value==='192.168.1.100' && document.querySelector('#cfgPort').value==='502'"), await ev("document.querySelector('#cfgHost').value+':'+document.querySelector('#cfgPort').value"));
  await ev("document.querySelector('#linkToggle').click()");
  await sleep(600);
  const st = await ev("JSON.stringify(window.DTComm.getState())");
  check('浏览器 TCP 连接给出降级提示', st.includes('error') && st.includes('tcp'), st);
  check('状态栏链路指示为异常态', await ev("document.querySelector('#linkPill').classList.contains('off')"), await ev("document.querySelector('#linkPill').className"));
  await ev("document.querySelector('#modeSeg button[data-mode=sim]').click()");
  await sleep(300);
  await ev("document.querySelector('#linkToggle').click()");
  await sleep(900);
  check('切回模拟网关并重新连接', await ev("window.DTComm.getState().status") === 'connected', await ev("JSON.stringify(window.DTComm.getState())"));

  // 8. Esc 层级：先关抽屉，再关详情
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await sleep(350);
  check('Esc 先关链路抽屉', await ev("!document.querySelector('#linkDrawer').classList.contains('open')"));
  check('抽屉关闭后详情仍打开', await ev("document.querySelector('#detailView').classList.contains('open')"));
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await sleep(900);
  check('再按 Esc 关闭详情', await ev("!document.querySelector('#detailView').classList.contains('open')"));

  console.log('\n===== 展示端交互验收 =====');
  let pass = 0;
  results.forEach(r => { if (r.ok) pass++; console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.ok ? '' : '  -> ' + JSON.stringify(r.detail))); });
  console.log('---- ' + pass + '/' + results.length + ' 通过 ----');
  if (errors.length) { console.log('页面错误:'); errors.slice(0, 10).forEach(e => console.log('  ' + e)); }
  else console.log('页面无 console 错误 / 异常');
  ws.close(); proc.kill();
  process.exit(pass === results.length && !errors.length ? 0 : 1);
}
main().catch(e => { console.error(e); proc.kill(); process.exit(1); });
