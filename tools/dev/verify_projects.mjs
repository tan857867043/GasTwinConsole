// 验收：多站点项目管理——新建、切换、数据隔离、改名、复制、删除、刷新恢复
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id; pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const projects = () => evaluate(`PF.PROJ.list().map(p => ({ id: p.id, name: p.name }))`);
  const cur = () => evaluate(`(() => {
    const m = PF.PROJ.meta();
    return { id: PF.PROJ.current(), name: m && m.name, pipes: PF.ST.pipes.length,
             chip: document.getElementById('projChip') ? document.getElementById('projChip').textContent : '',
             items: document.querySelectorAll('#projList .proj-item').length };
  })()`);
  const addPipe = tag => evaluate(`(() => {
    const id = PF.nid();
    PF.ST.pipes.push({ id: id, pts: [[${tag}, 0.6, 0], [${tag} + 3, 0.6, 0]], dn: 0.4, y: 0.6, bend: 1.6, fl: 3, sup: 3, color: 'yellow' });
    PF.rebuild(); PF.projSaveCurrent();
    return id;
  })()`);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(3200);

  const out = {};
  // 清空项目层，从干净状态开始
  await evaluate(`localStorage.removeItem('pipeforge:projects'); Object.keys(localStorage).filter(k=>k.startsWith('pipeforge:proj:')).forEach(k=>localStorage.removeItem(k)); true`);
  await send('Page.reload');
  await sleep(3200);

  out.boot = await cur();
  out.boot.pass = out.boot.items === 1 && !!out.boot.id;

  // 建 A 站，加一根管
  const a = await evaluate(`PF.projCreate('A站', false)`);
  await addPipe(1);
  out.afterA = await cur();
  out.afterA.pass = out.afterA.name === 'A站' && out.afterA.pipes === 1;

  // 建 B 站（空白），应看不到 A 的管
  const b = await evaluate(`PF.projCreate('B站', false)`);
  out.afterB = await cur();
  out.afterB.pass = out.afterB.name === 'B站' && out.afterB.pipes === 0;

  // 在 B 加两根管
  await addPipe(20);
  await addPipe(30);
  out.bPipes = (await cur()).pipes;

  // 切回 A：应是 1 根管；再切 B：应是 3 根管
  await evaluate(`PF.projSwitch(${JSON.stringify(a)})`);
  const aBack = await cur();
  await evaluate(`PF.projSwitch(${JSON.stringify(b)})`);
  const bBack = await cur();
  out.isolation = { aPipes: aBack.pipes, bPipes: bBack.pipes };
  out.isolation.pass = aBack.pipes === 1 && bBack.pipes === 2 && aBack.name === 'A站' && bBack.name === 'B站';

  // 改名 B
  await evaluate(`PF.projRename(${JSON.stringify(b)}, 'B站-改')`);
  const renamed = await cur();
  out.rename = { name: renamed.name, chip: renamed.chip };
  out.rename.pass = renamed.name === 'B站-改' && renamed.chip === 'B站-改';

  // 复制当前 B 站
  const dup = await evaluate(`PF.projDuplicate(${JSON.stringify(b)})`);
  await sleep(300);
  out.duplicate = await evaluate(`(() => {
    const pack = PF.projRead(${JSON.stringify(dup)});
    return { name: PF.PROJ.meta(${JSON.stringify(dup)}).name, pipes: pack.model.pipes.length, count: PF.PROJ.list().length };
  })()`);
  out.duplicate.pass = out.duplicate.pipes === 2 && out.duplicate.count === 4;

  // 刷新后应仍停留在当前项目，数据不丢
  await send('Page.reload');
  await sleep(3200);
  out.afterReload = await cur();
  // 复制站点后当前指针停在副本，这是设计行为；刷新应保留副本与全部数据
  out.afterReload.pass = out.afterReload.name === 'B站-改 副本' && out.afterReload.pipes === 2 && out.afterReload.items === 4;

  // 删除 A 站
  await evaluate(`window.confirm = () => true; true`);
  await evaluate(`PF.projDelete(${JSON.stringify(a)})`);
  await sleep(300);
  out.afterDelete = { list: await projects(), cur: await cur() };
  out.afterDelete.pass = out.afterDelete.list.length === 3 && !out.afterDelete.list.some(p => p.id === a);

  // 打开项目管理器弹窗测试按钮联动
  await evaluate(`document.getElementById('btnProjMgr').click(); true`);
  await sleep(200);
  out.manager = await evaluate(`({ open: document.getElementById('projMgr').classList.contains('on'), items: document.querySelectorAll('#projList .proj-item').length })`);
  out.manager.pass = out.manager.open && out.manager.items === 3;

  out.pass = ['boot', 'afterA', 'afterB', 'isolation', 'rename', 'duplicate', 'afterReload', 'afterDelete', 'manager']
    .every(k => out[k].pass) && out.bPipes === 2;
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  if (!out.pass) process.exitCode = 1;
}
main().catch(e => { console.error(e); process.exit(1); });
