// 验收：快开盲板端盖——四种模式、属性面板、序列化、逻辑回归
import { connect, nav, evalJS, URL } from './cdp.mjs';
const R=[]; const ok=(n,p,e)=>R.push({n,pass:!!p,e});
async function main(){
  await connect(); await nav(URL, 4200);
  const r = await evalJS(`(()=>{
    PF.ST.pipes=[];PF.ST.devices=[];PF.ST.valves=[];PF.ST.flanges=[];PF.ST.models=[];
    const d=PF.nid();
    PF.ST.devices.push({id:d,kind:'vesselH',x:0,z:0,dn:0.8,h:2.4,len:2.6,tag:'F-301',endCap:'both',nozzles:[]});
    PF.ST.sel=null;PF.rebuild();
    const before=PF.world.children.filter(o=>o.userData&&o.userData.sel&&o.userData.sel.id===d).length;
    const props=PF.serialize();const o=JSON.parse(props);
    return { devFound:before, savedEndCap:o.devices[0].endCap };
  })()`);
  ok('both 模式储存端盖选项', r && r.savedEndCap==='both', r);

  const modes = await evalJS(`(()=>{
    const d=PF.ST.devices[0];const out={};
    ['none','left','right','both'].forEach(m=>{
      d.endCap=m;PF.rebuild();out[m]=true;
    });
    // applyState 非法值回落
    const s=JSON.parse(PF.serialize());s.devices[0].endCap='bogus';PF.applyState(s);
    out.bogusFallback=PF.ST.devices[0].endCap;
    return out;
  })()`);
  ok('四种端盖模式均可重建', modes && modes.none&&modes.left&&modes.right&&modes.both, modes);
  ok('非法 endCap 值回落到 right', modes && modes.bogusFallback==='right', {v:modes&&modes.bogusFallback});

  const panel = await evalJS(`(()=>{
    PF.ST.devices[0].endCap='right';PF.setSel({type:'device',id:PF.ST.devices[0].id});PF.showProps();
    const e=document.getElementById('dEndCap');
    return { found:!!e, value:e&&e.value, opts:e?[...e.options].map(x=>x.value):[] };
  })()`);
  ok('属性面板含快开端盖下拉', panel && panel.found && panel.opts.length===4, panel);

  // 回归：自动接管仍工作
  const reg = await evalJS(`(()=>{
    PF.ST.pipes=[];PF.ST.devices=[];
    const did=PF.nid();
    PF.ST.devices.push({id:did,kind:'vesselH',x:0,z:0,dn:0.8,h:2.4,len:2.6,endCap:'right'});
    PF.ST.pipes.push({id:PF.nid(),pts:[[0.5,1.06,3],[0.5,1.06,0.78]],dn:0.2,y:0.62,bend:'soft',fl:[],sup:[],color:'yellow',jf:false,capS:'flat',capE:'flat'});
    PF.rebuild();
    return { autos:PF.AUTO_NOZ.filter(a=>a.device===did).length };
  })()`);
  ok('端盖加入后自动接管仍正常', reg && reg.autos>=1, reg);

  console.log(JSON.stringify({results:R,pass:R.every(x=>x.pass)},null,2));
  process.exit(R.every(x=>x.pass)?0:1);
}
main().catch(e=>{console.error('FATAL',e);process.exit(1)});
