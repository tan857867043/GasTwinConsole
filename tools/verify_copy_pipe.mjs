import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);
const r = await evalJS(`(()=>{
  try{
    const S=PF.ST;
    S.pipes=[]; S.valves=[]; S.flanges=[];
    const src={id:'P_SRC',pts:[[0,1,0],[3,1,0]],dn:0.3,y:1,bend:1.5,fl:0,jf:false,sup:3,color:'yellow',capS:'flat',capE:'flat'};
    S.pipes.push(src);
    const v={id:'V_SRC',pipe:'P_SRC',t:0.45,kind:'slurry',color:'red',len:1.2,bodyK:1.3,neckK:0.8,wheelK:1.1,
      opRot:45,opPitch:-30,spokes:8,flOD:1.25,boltN:16,wheelColor:'blue'};
    S.valves.push(v);
    const f={id:'F_SRC',pipe:'P_SRC',t:0.6,kind:'single',color:'steel'};
    S.flanges.push(f);

    PF.setSel({type:'pipe',id:'P_SRC'});
    PF.showProps();
    const btn=document.getElementById('pDup');
    if(!btn) return 'ERR pDup button not found';
    btn.click();

    const cp=S.pipes.find(p=>p.id!=='P_SRC');
    if(!cp) return 'ERR no copied pipe';
    const nv=S.valves.filter(o=>o.pipe===cp.id), nf=S.flanges.filter(o=>o.pipe===cp.id);
    const cv=nv[0], cf=nf[0];
    const checks={
      pipeCount:S.pipes.length===2,
      cpNewId:cp.id!=='P_SRC',
      offset:Math.abs(cp.pts[0][2]-1)<1e-9 && Math.abs(src.pts[0][2]-0)<1e-9,
      valveCount:nv.length===1,
      flangeCount:nf.length===1,
      valveNewId:!!cv&&cv.id!=='V_SRC',
      flangeNewId:!!cf&&cf.id!=='F_SRC',
      valvePipe:!!cv&&cv.pipe===cp.id,
      flangePipe:!!cf&&cf.pipe===cp.id,
      valveParams:!!cv&&['kind','color','len','bodyK','neckK','wheelK','opRot','opPitch','spokes','flOD','boltN','wheelColor','t'].every(k=>cv[k]===v[k]),
      flangeParams:!!cf&&cf.kind===f.kind&&cf.color===f.color&&cf.t===f.t,
      originalIntact:v.id==='V_SRC'&&v.pipe==='P_SRC'&&f.id==='F_SRC'
    };
    const pass=Object.values(checks).every(Boolean);
    return (pass?'PASS':'FAIL')+' | '+JSON.stringify(checks)+' | copiedV='+JSON.stringify(cv);
  }catch(e){ return 'ERR '+e.message; }
})()`);
console.log(String(r));
process.exit(0);
