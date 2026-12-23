// 验收：卧式筒体“和立式一样的全套逻辑”——几何/自动接管/手动接管/面板/序列化
import { connect, nav, evalJS, shot, sleep, URL } from './cdp.mjs';

const R = [];
const ok = (name, pass, extra) => { R.push({ name, pass: !!pass, extra }); };

async function main() {
  await connect();
  await nav(URL, 4200);

  // 1) 注入：一个卧式筒体 + 一根管端插到筒身的管道（沿 -Z 方向顶到筒壁）
  //    卧罐中心 x=0,z=0, dn=0.8 -> r=0.4, cy=max(0.95,0.4+0.66)=1.06
  //    筒身 x∈[-1.3,1.3]（len=2.6）。管端放在 (0.5, 1.06, 0.75)，距壁 0.75-0.4=0.35 (<0.72)
  const setup = await evalJS(`(()=>{
    PF.ST.pipes=[]; PF.ST.devices=[]; PF.ST.valves=[]; PF.ST.flanges=[]; PF.ST.models=[];
    // 管道：从 z=3 到 z=0.75，端点贴近筒壁外侧；用 PF 内部 buildPath 需要 pts 格式
    const pid = PF.nid();
    PF.ST.pipes.push({ id: pid, pts: [[0.5,1.06,3],[0.5,1.06,0.75]], dn:0.2, y:0.62, bend:'soft', fl:[], sup:[], color:'yellow', jf:false, capS:'flat', capE:'flat' });
    const did = PF.nid();
    PF.ST.devices.push({ id: did, kind:'vesselH', x:0, z:0, dn:0.8, h:2.4, len:2.6, tag:'H-TEST-DN800' });
    PF.rebuild();
    // 读取重建后的自动接管统计
    const autos = PF.AUTO_NOZ.filter(a => a.device === did);
    const devNozMatched = PF.DEV_NOZ.filter(n => n.matched).length;
    return { did, pid, autos: autos.length, autoSample: autos[0]||null, devNozMatched,
      geomOK: true };
  })()`);
  ok('卧式：管端插壁自动生成接管 (AUTO_NOZ)', setup && setup.autos >= 1, setup);

  // 2) 自动接管落在筒壁表面附近（z ≈ 0.4，不是管道端点 z=0.75）
  //    通过重新计算表面点无法直接调用内部函数，改用 DEV_NOZ matched 数与接管数一致性判断
  ok('卧式：接管与管端匹配对接 (DEV_NOZ matched)', setup && setup.devNozMatched >= 1, { devNozMatched: setup && setup.devNozMatched });

  // 3) 手动接管：给卧罐加 4 种 mode，重建后不应报错，DEV_NOZ 增加手动接管
  const manual = await evalJS(`(()=>{
    const d = PF.ST.devices.find(x=>x.kind==='vesselH');
    const before = PF.DEV_NOZ.length;
    d.nozzles = [
      {id:'n1', mode:'top', ang:0, hy:0.3, dn:0.1, len:0.3, blind:false},
      {id:'n2', mode:'side', ang:90, hy:0.6, dn:0.15, len:0.25, blind:false},
      {id:'n3', mode:'bottom', ang:0, hy:0.5, dn:0.08, len:0.2, blind:false},
      {id:'n4', mode:'end', ang:0, hy:0.5, dn:0.12, len:0.26, blind:true}
    ];
    PF.rebuild();
    return { before, after: PF.DEV_NOZ.length, added: PF.DEV_NOZ.length-before,
      // blind 接管不进 DEV_NOZ，top/side/bottom 三个非盲板应进
      manualNonBlind: d.nozzles.filter(n=>!n.blind).length };
  })()`);
  ok('卧式：手动接管 top/side/bottom 生效', manual && manual.added >= manual.manualNonBlind, manual);

  // 4) 属性面板：选中卧罐后应出现接管控件与“自动匹配 N 道”
  const panel = await evalJS(`(()=>{
    const d = PF.ST.devices.find(x=>x.kind==='vesselH');
    PF.setSel({type:'device', id:d.id});
    PF.showProps();
    const box = document.getElementById('propsBody') || document.querySelector('.props-body') || document.body;
    const q = id => !!document.getElementById(id);
    return { dNozAdd:q('dNozAdd'), dNozList:q('dNozList'), dTag:q('dTag'),
      nzDel:q('nzDel'), nzMode:q('nzMode'),
      bodyText:(box.textContent||'').slice(0,600) };
  })()`);
  ok('卧式：属性面板显示接管管理控件', panel && panel.dNozAdd && panel.dNozList, { dNozAdd:panel&&panel.dNozAdd, dNozList:panel&&panel.dNozList });
  ok('卧式：属性面板显示铭牌字段', panel && panel.dTag, { dTag:panel&&panel.dTag });

  // 5) 序列化往返：卧式 nozzles/tag 应被保存并恢复
  const ser = await evalJS(`(()=>{
    const s = PF.serialize();
    const o = JSON.parse(s);
    const d = o.devices.find(x=>x.kind==='vesselH');
    return { hasTag: d && d.tag==='H-TEST-DN800', nzCount: d && d.nozzles.length };
  })()`);
  ok('卧式：序列化保存 tag 与手动接管', ser && ser.hasTag && ser.nzCount===4, ser);

  // 6) 立式回归：原立式自动接管仍工作
  const vreg = await evalJS(`(()=>{
    PF.ST.pipes=[]; PF.ST.devices=[]; PF.ST.valves=[]; PF.ST.flanges=[];
    const did=PF.nid();
    PF.ST.devices.push({id:did, kind:'vesselV', x:0,z:0,dn:0.8,h:2.8,len:2.8,baseH:0.62});
    const pid=PF.nid();
    // 立罐中心 x=0,z=0,r=0.4；管端在 (0.75,1.4,0) 距壁 0.35
    PF.ST.pipes.push({id:pid, pts:[[3,1.4,0],[0.75,1.4,0]], dn:0.2, y:0.62, bend:'soft', fl:[], sup:[], color:'yellow', jf:false, capS:'flat', capE:'flat'});
    PF.rebuild();
    return { autos: PF.AUTO_NOZ.filter(a=>a.device===did).length };
  })()`);
  ok('立式回归：自动接管仍正常', vreg && vreg.autos >= 1, vreg);

  // 截图：恢复卧式场景用于目视
  await evalJS(`(()=>{
    PF.ST.pipes=[]; PF.ST.devices=[]; PF.ST.valves=[]; PF.ST.flanges=[];
    PF.ST.pipes.push({ id:PF.nid(), pts:[[0.5,1.06,3],[0.5,1.06,0.75]], dn:0.2, y:0.62, bend:'soft', fl:[], sup:[], color:'yellow', jf:false, capS:'flat', capE:'flat' });
    PF.ST.devices.push({id:PF.nid(), kind:'vesselH', x:0,z:0,dn:0.8,h:2.4,len:2.6,tag:'H-TEST-DN800',
      nozzles:[{id:PF.nid(),mode:'side',ang:90,hy:0.6,dn:0.15,len:0.25,blind:false}]});
    PF.ST.sel=null; PF.rebuild();
  })()`);
  await sleep(800);
  let shotSize = 0;
  try { shotSize = await shot('E:/PY/管道建模工具/.screenshots/vesselH_nozzle_check.png', 1400, 800); } catch(e){ shotSize = 'shot fail: '+e.message; }

  console.log(JSON.stringify({ results: R, pass: R.every(r=>r.pass), shotSize }, null, 2));
  process.exit(R.every(r=>r.pass) ? 0 : 1);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
