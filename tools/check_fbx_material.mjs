import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => {
  const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms);
  p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q }));
});
const ev = async e => {
  const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description;
};
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6000));

// 1) 造一个含 Phong + Standard 两个材质的假模型并选中
console.log('ADD ' + JSON.stringify(await ev(`(function(){
  if(!window.__pfFbx) return {err:'__pfFbx 未暴露'};
  var id = __pfFbx.addTest();
  var sel = document.getElementById('mtSel');
  return { id: id, hasPanel: !!sel, optCount: sel ? sel.options.length : 0,
           hasUpgrade: !!document.getElementById('mtUp'),
           typeText: (document.querySelector('#props .kv:nth-child(2) span')||{}).textContent || '' };
})()`)));

// 2) 升级第一个材质为 PBR
console.log('UPGRADE ' + JSON.stringify(await ev(`(function(){
  var b=document.getElementById('mtUp'); if(!b) return {err:'no upgrade btn'};
  b.click();
  var md=__pfFbx.models().find(m=>m.name==='测试场地');
  var l=__pfFbx.list(md);
  return { isPBR: !!l[0].m.isMeshStandardMaterial, hasRange: !!document.getElementById('mtR'),
           colorKept: l[0].m.color ? '#'+l[0].m.color.getHexString() : null };
})()`)));

// 3) 调粗糙度 / 金属度 / 自发光 / 颜色
console.log('TUNE ' + JSON.stringify(await ev(`(function(){
  function set(id,v){var e=document.getElementById(id); if(!e) return false; e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); return true;}
  set('mtR','0.15'); set('mtMt','0.85'); set('mtE','0.8'); set('mtColor','#ff3300');
  var md=__pfFbx.models().find(m=>m.name==='测试场地');
  var m=__pfFbx.list(md)[0].m;
  return { rough:+m.roughness.toFixed(2), metal:+m.metalness.toFixed(2),
           emis:+(m.emissiveIntensity||0).toFixed(2), emisHex:'#'+m.emissive.getHexString(), color:'#'+m.color.getHexString(),
           label:document.getElementById('mtRV')?document.getElementById('mtRV').textContent:null };
})()`)));

// 4) 应用到全部材质
console.log('ALL ' + JSON.stringify(await ev(`(function(){
  var b=document.getElementById('mtAll'); if(!b) return {err:'no mtAll'};
  b.click();
  var md=__pfFbx.models().find(m=>m.name==='测试场地');
  var l=__pfFbx.list(md);
  return { count:l.length, secondRough:+l[1].m.roughness.toFixed(2), secondMetal:+l[1].m.metalness.toFixed(2),
           secondColor:'#'+l[1].m.color.getHexString() };
})()`)));

// 5) 存档字段是否带材质
console.log('SNAPSHOT ' + JSON.stringify(await ev(`(function(){
  var md=__pfFbx.models().find(m=>m.name==='测试场地');
  var snap=__pfFbx.snapshot(md);
  var keys=snap.mats?Object.keys(snap.mats):[];
  return { hasMats:!!snap.mats, keys:keys, first:keys.length?snap.mats[keys[0]]:null };
})()`)));

// 6) 切换材质下拉，面板应显示第二个材质（Standard，无升级按钮）
console.log('SWITCH ' + JSON.stringify(await ev(`(function(){
  var sel=document.getElementById('mtSel'); sel.value='1';
  sel.dispatchEvent(new Event('change',{bubbles:true}));
  return { hasUpgrade:!!document.getElementById('mtUp'),
           roughVal:document.getElementById('mtR')?document.getElementById('mtR').value:null };
})()`)));

// 7) 原色恢复
console.log('RESET ' + JSON.stringify(await ev(`(function(){
  var sel=document.getElementById('mtSel'); sel.value='0'; sel.dispatchEvent(new Event('change',{bubbles:true}));
  var b=document.getElementById('mtColorRst'); if(!b) return {err:'no reset'};
  b.click();
  var md=__pfFbx.models().find(m=>m.name==='测试场地');
  var m=__pfFbx.list(md)[0].m;
  return { color:'#'+m.color.getHexString() };
})()`)));

console.log('ERRS ' + JSON.stringify(errs.slice(0, 6)));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_fbx_mat.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT ok');
ws.close(); process.exit(0);
