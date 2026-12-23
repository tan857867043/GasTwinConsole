import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);
const r = await evalJS(`(()=>{
  const log=[];
  try{
    if(!PF.ST.valves.length) PF.ST.valves.push({id:'__test__', pipe: PF.ST.pipes[0]?PF.ST.pipes[0].id:'none', t:0.5, kind:'slurry', color:'red'});
    const v=PF.ST.valves[0];
    PF.setSel({type:'valve', id:v.id});
    PF.showProps();
    log.push('showProps ok');
    const ids=['vWheelColor','vSpoke','vFlOD','vBoltN','vPitch','vRot','vResetSize'];
    const missing=ids.filter(id=>!document.getElementById(id));
    log.push('missing: '+JSON.stringify(missing));
    log.push('values: '+JSON.stringify({
      wheel: document.getElementById('vWheelColor')?.value,
      spoke: document.getElementById('vSpoke')?.value,
      pitch: document.getElementById('vPitch')?.value,
      flod: document.getElementById('vFlOD')?.value,
      bolt: document.getElementById('vBoltN')?.value
    }));
    // 模拟拖动俯仰滑块 -> 参数写回 v
    const p=document.getElementById('vPitch');
    if(p){ p.value='45'; p.dispatchEvent(new Event('input',{bubbles:true})); log.push('pitch after input: '+v.opPitch); }
    // 模拟切换手轮颜色
    const wc=document.getElementById('vWheelColor');
    if(wc){ wc.value='blue'; wc.dispatchEvent(new Event('change',{bubbles:true})); log.push('wheelColor after change: '+v.wheelColor); }
    return 'OK | '+log.join(' | ');
  }catch(e){ return 'ERR '+e.message+' | '+log.join(' | '); }
})()`);
console.log(String(r));
process.exit(0);
