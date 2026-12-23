// 通过 CDP 验证三维视图预加载与无缝切换（无需第三方依赖）
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8903/index.html';

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await evaluate(`window.__seamErr=[];window.addEventListener('error',e=>window.__seamErr.push(e.message));true`);
  await new Promise(r => setTimeout(r, Number(process.argv[3] || 2200)));

  const before = await evaluate(`({
    loads: performance.getEntriesByType('resource').filter(r=>r.name.indexOf('viewer=1')>=0).length,
    frameSrc: document.querySelector('#modelFrame').src.indexOf('viewer=1')>=0,
    listCount: document.querySelectorAll('.st-item').length
  })`);
  await evaluate(`document.querySelector(".st-item[data-id='pj']").dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`);
  await new Promise(r => setTimeout(r, 350));
  await evaluate(`document.querySelector(".st-item[data-id='pj']").click()`);
  await new Promise(r => setTimeout(r, 1300));
  const after = await evaluate(`({
    open: document.querySelector('#detailView').classList.contains('open'),
    name: document.querySelector('#dtName').textContent,
    frameName: document.querySelector('#modelFrame').contentDocument?.querySelector('#vhName')?.textContent || document.body.dataset.scene || null,
    skelHidden: document.querySelector('#stageSkel').classList.contains('hide'),
    loads: performance.getEntriesByType('resource').filter(r=>r.name.indexOf('viewer=1')>=0).length
  })`);
  // 再切到另一站场，验证无需重新加载
  await evaluate(`document.querySelector('#backBtn').click()`);
  await new Promise(r => setTimeout(r, 900));
  await evaluate(`document.querySelector(".st-item[data-id='wz']").dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`);
  await new Promise(r => setTimeout(r, 350));
  await evaluate(`document.querySelector(".st-item[data-id='wz']").click()`);
  await new Promise(r => setTimeout(r, 1300));
  const second = await evaluate(`({
    name: document.querySelector('#dtName').textContent,
    frameName: document.querySelector('#modelFrame').contentDocument?.querySelector('#vhName')?.textContent || document.body.dataset.scene || null,
    loads: performance.getEntriesByType('resource').filter(r=>r.name.indexOf('viewer=1')>=0).length
  })`);
  const pageUrl = await evaluate('location.href');
  const errs = await evaluate('window.__seamErr');
  console.log('ERRORS', JSON.stringify(errs));
  console.log(JSON.stringify({ pageUrl, before, after, second }, null, 2));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
