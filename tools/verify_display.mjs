// 展示端交互验收（L3）：无头 Edge + CDP，只走 __dtApp 公共 API 与稳定 DOM，不依赖易碎按钮 ID
// 用法: node tools/verify_display.mjs [url]
import path from 'path';
import { ROOT, sleep, launchEdge } from './lib/harness.mjs';

const url = process.argv[2] || 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');

async function main() {
  const s = await launchEdge({ width: 1600, height: 900, dsf: 1, url });
  const { send, ev, wait } = s;
  const errors = s.errors;
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); };

  // 等待启动预加载与加载界面淡出完成（无头环境较慢，最多等 30s）
  await wait("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && !document.getElementById('bootScreen'))", 30000);
  await sleep(1800); // 开场总览动画结束
  // 三维引擎在首屏之后空闲预载
  await wait("!!(window.__dtApp && window.__dtApp.viewerReady && window.__dtApp.viewerReady())", 20000);

  // 0. 启动
  check('启动加载界面已结束并移除', await ev("!document.getElementById('bootScreen')"));
  check('首屏渲染已放行', await ev("window.__dtApp.bootDone()"));
  check('三维引擎已预加载就绪', await ev("window.__dtApp.viewerReady()"));
  check('首屏瓦片与高程已预热', await ev("(function(){var p=window.__dtPerf();return p.tiles>0&&p.hillTiles>0;})()"), await ev("JSON.stringify(window.__dtPerf())"));
  check('主渲染循环运行中', await ev("window.__dtApp.loopRunning()"));

  // 1. 基础数据与展示口径
  check('页面标题', String(await ev('document.title')).includes('数字孪生监控台'), await ev('document.title'));
  check('站场列表 6 项', await ev("document.querySelectorAll('#stationList .st-item').length") === 6);
  check('演示数据标识可见', await ev("(function(){var e=document.querySelector('[data-demo-label]');return !!e&&!e.hidden&&getComputedStyle(e).display!=='none'&&e.textContent.indexOf('演示数据')>=0;})()"), await ev("document.querySelector('[data-demo-label]')&&document.querySelector('[data-demo-label]').textContent"));
  check('管段排行来自单一数据源', await ev("document.querySelectorAll('#linkBars .bl-row').length===5 && document.querySelector('#linkBars').textContent.indexOf('南坝—屏锦干线')>=0"), await ev("document.querySelector('#linkBars').textContent"));
  check('界面不含继电器控制入口', await ev("!document.querySelector('#ctrlBtn') && !document.querySelector('#stCtrl') && !document.querySelector('#ctrlDrawer') && !document.querySelector('#dtCtrlBtn')"));

  // 2. 筛选与搜索
  await ev("window.__dtApp.setFilter('all')");
  check('筛选全部保留 6 项', await ev("document.querySelectorAll('#stationList .st-item:not(.filtered-out)').length") === 6);
  await ev("(()=>{const i=document.querySelector('#stationSearch'); i.value='南坝'; i.dispatchEvent(new Event('input'));})()");
  check('搜索“南坝” → 1 项', await ev("document.querySelectorAll('#stationList .st-item:not(.filtered-out)').length") === 1);
  await ev("(()=>{const i=document.querySelector('#stationSearch'); i.value=''; i.dispatchEvent(new Event('input'));})()");
  check('清空搜索恢复 6 项', await ev("document.querySelectorAll('#stationList .st-item:not(.filtered-out)').length") === 6);

  // 3. 地图场景开关（走公共 API）
  check('倾斜沙盘可切换', await ev("(function(){var before=document.querySelector('#mapView').classList.contains('tilted');window.__dtApp.toggleTilt();var after=document.querySelector('#mapView').classList.contains('tilted');window.__dtApp.toggleTilt();return before!==after;})()"));
  check('地形起伏可切换', await ev("(function(){window.__dtApp.toggleHill();window.__dtApp.toggleHill();return true;})()"));
  await ev("window.__dtApp.fitOverview()");
  await sleep(900);
  check('视角复位到总览', await ev("(function(){var o=window.__dtApp.overview();return Math.abs(o.applied.zoom-o.fit.zoom)<0.05;})()"));

  // 4. 菜单进入详情
  await ev("document.querySelector('#menuBtn').click()");
  await sleep(150);
  await ev("document.querySelector('#menuStations .menu-item[data-cmd=\"station:pj\"]').click()");
  const open = await wait("window.__dtApp.isDetailOpen()&&window.__dtApp.currentStation()==='pj'", 4000);
  check('菜单进入站场详情', open, await ev("window.__dtApp.currentStation()"));
  check('详情标题为屏锦', (await ev("document.querySelector('#dtName').textContent")) === '屏锦输气站');
  check('属性面板随选中站场切换', (await ev("document.querySelector('#propTitle').textContent")) === '屏锦输气站', await ev("document.querySelector('#propTitle').textContent"));
  check('进详情后主循环已暂停', await ev("!window.__dtApp.loopRunning()"));
  check('查看器无错误态', (await ev("window.__dtApp.viewerError()")) === null, JSON.stringify(await ev("window.__dtApp.viewerError()")));
  await wait("document.body.dataset.scene==='pj'", 8000);
  check('三维场景切到屏锦', (await ev("document.body.dataset.scene")) === 'pj', await ev("document.body.dataset.scene"));

  // 5. 详情页：事件 / 上一站下一站
  await sleep(1800);
  check('事件记录有内容', (await ev("document.querySelectorAll('#alarmList .alarm-row').length")) >= 1);
  check('设备清单有内容', (await ev("document.querySelectorAll('#eqList .eq-row').length")) >= 1);
  await ev("window.__dtApp.stepStation(1)");
  await wait("window.__dtApp.currentStation()==='zx'", 4000);
  check('下一站 → 忠县', (await ev("document.querySelector('#dtName').textContent")) === '忠县输气站', await ev("document.querySelector('#dtName').textContent"));
  await wait("document.body.dataset.scene==='zx'", 8000);
  check('三维场景切到忠县', (await ev("document.body.dataset.scene")) === 'zx', await ev("document.body.dataset.scene"));
  await ev("window.__dtApp.stepStation(-1)");
  await wait("window.__dtApp.currentStation()==='pj'", 4000);
  check('上一站 → 屏锦', (await ev("document.querySelector('#dtName').textContent")) === '屏锦输气站', await ev("document.querySelector('#dtName').textContent"));

  // 6. 返回总览后循环恢复
  await ev("window.__dtApp.closeDetail()");
  check('返回总览：详情关闭', (await ev("window.__dtApp.isDetailOpen()")) === false);
  await sleep(500);
  check('返回总览：主循环恢复', await ev("window.__dtApp.loopRunning()"));
  await sleep(1400);
  check('返回总览：镜头回到总览', await ev("(function(){var o=window.__dtApp.overview();return Math.abs(o.applied.zoom-o.fit.zoom)<0.05&&!document.querySelector('#mapView').classList.contains('diving');})()"));

  // 7. 快速进出竞态：30 次连续进站/返回，状态最终自洽
  for (let i = 0; i < 30; i++) {
    await ev(`window.__dtApp.gotoStation('${i % 2 ? 'wz' : 'dk'}')`);
    await sleep(40 + (i % 5) * 15);
    await ev('window.__dtApp.closeDetail()');
  }
  await sleep(900);
  check('快速进出后详情已关闭', (await ev("window.__dtApp.isDetailOpen()")) === false);
  check('快速进出后主循环恢复', await ev("window.__dtApp.loopRunning()"));
  check('快速进出后未卡在俯冲态', await ev("!document.querySelector('#mapView').classList.contains('diving')"));
  check('快速进出后查看器无错误态', (await ev("window.__dtApp.viewerError()")) === null, JSON.stringify(await ev("window.__dtApp.viewerError()")));

  // 8. 通讯链路（模拟网关）
  check('模拟网关已连接', (await ev("window.DTComm.getState().status")) === 'connected', JSON.stringify(await ev("window.DTComm.getState()")));
  const reply = await ev("window.DTComm.send('PING')");
  check('模拟网关回显 ACK', reply && reply.ok && reply.reply === 'ACK PING', JSON.stringify(reply));
  check('链路指示为模拟网关', await ev("document.querySelector('#linkPill').classList.contains('sim') && document.querySelector('#linkPillTxt').textContent==='模拟网关'"), await ev("document.querySelector('#linkPill').className"));

  // 9. 关于面板
  await ev("document.querySelector('#aboutBtn').click()");
  check('关于面板可打开', await ev("document.querySelector('#aboutModal').classList.contains('open')"));
  check('关于面板展示演示数据说明', (await ev("document.querySelector('#abNote').textContent")).includes('演示数据'), await ev("document.querySelector('#abNote').textContent"));
  await ev("document.querySelector('#aboutClose').click()");

  // 9.5 外部数据快照入口（applySnapshot）：LIVE/DEMO 切换、原子拒绝与数据刷新
  check('初始数据模式为 DEMO', (await ev("window.__dtApp.dataMode()")) === 'DEMO');
  const rev0 = await ev("window.__dtApp.dataRevision()");
  const snapOk = await ev("JSON.stringify(window.__dtApp.applySnapshot({meta:{updated:'2026-12-24',version:'1.1.0'},stations:[{id:'pj',pIn:6.2,flow:66.5,status:'alarm',events:[{level:'warn',time:'10:00',text:'压力波动'}]}]}))");
  const snapRes = JSON.parse(snapOk || '{}');
  check('合法快照应用成功并切换 LIVE', snapRes.ok === true && snapRes.dataMode === 'LIVE' && snapRes.revision === rev0 + 1, snapOk);
  check('LIVE 模式隐藏演示标识', await ev("document.querySelector('[data-demo-label]').hidden === true"));
  check('快照状态刷新到站场列表', await ev("(function(){var b=document.querySelector('#stationList .st-item[data-id=\"pj\"]');return !!b&&b.classList.contains('st-alarm');})()"));
  await ev("window.__dtApp.gotoStation('pj')");
  await wait("window.__dtApp.isDetailOpen()&&window.__dtApp.currentStation()==='pj'", 4000);
  await sleep(300);
  check('详情打开时快照刷新不破坏详情', (await ev("document.querySelector('#dtName').textContent")) === '屏锦输气站');
  await ev("window.__dtApp.closeDetail()");
  await sleep(500);
  const snapBad = await ev("JSON.stringify(window.__dtApp.applySnapshot({stations:[{id:'nope',pIn:1}]}))");
  const badRes = JSON.parse(snapBad || '{}');
  check('非法快照被原子拒绝', badRes.ok === false && badRes.errors && badRes.errors.length > 0 && (await ev("window.__dtApp.dataRevision()")) === rev0 + 1, snapBad);
  const snapDemo = await ev("JSON.stringify(window.__dtApp.applySnapshot({meta:{dataMode:'DEMO',dataLabel:'演示数据',source:'演示样例',updated:'2026-11-25',version:'1.0.0'},stations:[{id:'pj',pIn:5.96,flow:64.8,status:'normal',events:[{level:'ok',time:'14:06',text:'2# 过滤分离器差压 0.06 MPa，运行正常'}]}]}))");
  const demoRes = JSON.parse(snapDemo || '{}');
  check('恢复 DEMO 快照与演示标识', demoRes.ok === true && demoRes.dataMode === 'DEMO' && (await ev("document.querySelector('[data-demo-label]').hidden === false")), snapDemo);

  // 10. 运行时错误汇总
  check('全程无运行时/控制台错误', errors.length === 0, errors.slice(0, 6).join(' || '));

  const failed = results.filter(r => !r.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, passed: results.length - failed.length, failed: failed.length, results, errors }, null, 1));
  await s.close();
  process.exit(failed.length ? 1 : 0);
}

main().catch(e => { console.error('[verify_display] ' + (e && e.stack || e)); process.exit(2); });
