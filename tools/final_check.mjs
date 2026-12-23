const PORT = +(process.env.CDP_PORT || 9366), SRV = process.env.SRV_PORT || 8927;
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const pending = new Map(); const errors = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text + ' @ ' + (m.params.entry.url || ''));
};
const send = (m, p = {}, ms = 90000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); pending.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: p })); });
const ev = async e => { const m = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${SRV}/index.html` });
await new Promise(r => setTimeout(r, 6000));

const r1 = await ev(`(async function(){
  const P=CanvasRenderingContext2D.prototype,keys=['drawImage','stroke','fill','fillText'],orig={},cnt={};
  for(const k of keys){orig[k]=P[k];cnt[k]=0;P[k]=function(){cnt[k]++;return orig[k].apply(this,arguments)}}
  const cv=document.querySelector('#mapCanvas'),r=cv.getBoundingClientRect();
  const f=(t,x,y)=>cv.dispatchEvent(new PointerEvent(t,{clientX:x,clientY:y,bubbles:true,pointerId:1,isPrimary:true}));
  f('pointerdown',r.width*0.6,r.height*0.5);
  for(const k of keys)cnt[k]=0;
  const frames=[];let last=0,stop=false;
  function loop(t){if(last)frames.push(t-last);last=t;if(!stop)requestAnimationFrame(loop)}
  requestAnimationFrame(loop);
  for(let i=0;i<40;i++){f('pointermove',r.width*0.6-i*4,r.height*0.5-i*1.5);await new Promise(z=>requestAnimationFrame(z))}
  f('pointerup',r.width*0.6-160,r.height*0.5-60);stop=true;
  const per={};for(const k of keys)per[k]=+(cnt[k]/40).toFixed(1);
  return {perFrame:per,tiles:window.__mapDbg('dk').tiles,tileOk:window.__mapDbg('dk').tileOk};
})()`);
console.log('DRAG ' + JSON.stringify(r1));

const r2 = await ev(`(async function(){
  const cv=document.querySelector('#mapCanvas');
  for(let i=0;i<25;i++){cv.dispatchEvent(new WheelEvent('wheel',{deltaY:-20,bubbles:true,cancelable:true,clientX:800,clientY:400}));await new Promise(z=>requestAnimationFrame(z))}
  await new Promise(z=>setTimeout(z,400));
  return {zoom:window.__mapDbg('dk').zoom,baseZoom:window.__mapDbg('dk').baseZoom};
})()`);
console.log('ZOOM ' + JSON.stringify(r2));

const r3 = await ev(`(async function(){
  const before=document.querySelector('#mapCanvas').width;
  window.dispatchEvent(new Event('resize'));
  await new Promise(z=>setTimeout(z,600));
  return {canvasBefore:before,canvasAfter:document.querySelector('#mapCanvas').width,
          view:window.__mapDbg('dk').baseSize};
})()`);
console.log('RESIZE ' + JSON.stringify(r3));
console.log('ERRORS ' + JSON.stringify(errors.slice(0, 10)));
ws.close(); process.exit(0);
