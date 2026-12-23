// 排查：创建管道后参数卡是否显示、控件是否存在、事件绑定是否生效
const port = 9344;
const BASE = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

async function main(){
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id=0; const pending=new Map(); const errs=[];
  ws.onmessage = e => { const m=JSON.parse(e.data);
    if(m.method==='Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.text+' '+(m.params.exceptionDetails.exception?.description||''));
    if(m.id&&pending.has(m.id)){pending.get(m.id)(m.result);pending.delete(m.id);} };
  const send=(method,params={})=>new Promise(r=>{const n=++id;pending.set(n,r);ws.send(JSON.stringify({id:n,method,params}));});
  const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)return {ERR:r.exceptionDetails.text+' '+(r.exceptionDetails.exception?.description||'')};return r.result.value;};
  const wait=ms=>new Promise(r=>setTimeout(r,ms));

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:900,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:BASE}); await wait(3000);

  const out={};
  const card = `(()=>{const w=document.getElementById('propsWrap');const p=document.getElementById('props');return {
    wrapClass:w?w.className:null, wrapDisplay:w?getComputedStyle(w).display:null,
    propLen:p?p.innerHTML.length:0, propHead:p?p.innerHTML.slice(0,100):'',
    hasDN:!!document.getElementById('pDN'), hasY:!!document.getElementById('pY'),
    dnVal:document.getElementById('pDN')?document.getElementById('pDN').value:null
  };})()`;

  // 1. 用导出的 finishDraw 建管
  out.create = await ev(`(()=>{
    try{
      PF.setMode('draw');
      PF.ST.drawPts=[[0,0,0],[5,0,0]];
      PF.finishDraw();
      return {pipes:PF.ST.pipes.length, sel:PF.ST.sel};
    }catch(e){return {ERR:e.stack};}
  })()`);
  await wait(150);

  // 2. 建管后的属性卡状态（关键：finishDraw 是否触发 showProps）
  out.cardAfterCreate = await ev(card);

  // 3. setSel 触发 showProps
  out.reSelect = await ev(`(()=>{
    try{
      const p=PF.ST.pipes[PF.ST.pipes.length-1];
      PF.setSel({type:'pipe',id:p.id});
      return {sel:PF.ST.sel, pipes:PF.ST.pipes.length};
    }catch(e){return {ERR:e.stack};}
  })()`);
  await wait(150);

  out.cardAfterSelect = await ev(card);

  // 4. 事件绑定测试：改 pDN，看数据是否变化
  out.change = await ev(`(()=>{
    try{
      const dn=document.getElementById('pDN');
      if(!dn) return {ERR:'no pDN'};
      const p=PF.ST.pipes[PF.ST.pipes.length-1];
      const before=p.dn;
      dn.value='300'; dn.dispatchEvent(new Event('change',{bubbles:true}));
      return {before, after:PF.ST.pipes.find(x=>x.id===p.id).dn};
    }catch(e){return {ERR:e.stack};}
  })()`);

  out.errs = errs;
  console.log(JSON.stringify(out,null,2));
  ws.close();
}
main().catch(e=>{console.error('FATAL',e);process.exit(1);});
