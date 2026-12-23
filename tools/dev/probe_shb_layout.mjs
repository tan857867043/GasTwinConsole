// 取山海鲸在线大屏中标题栏相关 img 的精确布局参数
import { spawn } from 'child_process';
const port = 9510 + Math.floor(Math.random() * 30);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const userDir = 'E:/PY/管道建模工具/.screenshots/_edge_shbL_' + port;
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu-sandbox', '--no-first-run', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userDir, '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  let tabs;
  for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch (e) { await sleep(300); } }
  const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result && r.result.result && r.result.result.value; };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'https://hosting.shanhaibi.com/p3je1jpgv90o/' });
  // 等到大标题图出现
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    const ok = await ev(`[...document.querySelectorAll('img')].some(i=>decodeURIComponent(i.src).includes('大标题'))`);
    if (ok) break;
  }
  const info = await ev(`(function(){
    var res=[];
    document.querySelectorAll('img').forEach(function(i){
      var s=decodeURIComponent(i.src);
      if(!/大标题|小标题|底部导航|蒙版/.test(s)) return;
      var r=i.getBoundingClientRect(), cs=getComputedStyle(i);
      res.push({name:s.split('/').pop(), rect:{x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)},
        pos:cs.position, z:cs.zIndex, inline:i.getAttribute('style'),
        parent:i.parentElement?{cls:i.parentElement.className,style:i.parentElement.getAttribute('style')}:null});
    });
    // 标题文字节点
    var title=[...document.querySelectorAll('*')].filter(e=>e.children.length===0 && e.textContent && e.textContent.trim()==='青岛市南区水环境监测数据平台可视化').map(e=>{
      var r=e.getBoundingClientRect(),cs=getComputedStyle(e);
      return {tag:e.tagName,cls:e.className,rect:{x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)},
        font:cs.fontSize+' '+cs.fontWeight+' '+cs.fontFamily,color:cs.color,letter:cs.letterSpacing,style:e.getAttribute('style')};
    });
    return {imgs:res, title:title, vw:innerWidth, vh:innerHeight};
  })()`);
  console.log(JSON.stringify(info, null, 2));
  ws.close(); proc.kill(); process.exit(0);
}
main().catch(e => { console.error(e); proc.kill(); process.exit(1); });