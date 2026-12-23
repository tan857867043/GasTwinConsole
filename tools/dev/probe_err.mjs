import { connect, nav, evalJS, sleep, URL } from './cdp.mjs';
await connect();
await evalJS(`window.__errs=[]; window.addEventListener('error',e=>window.__errs.push(String(e.message)+' @'+(e.filename||'')+':'+(e.lineno||''))); 1`);
await nav(URL, 4000);
await sleep(1500);
const r = await evalJS(`({pf: typeof PF, errs: (window.__errs||[]).slice(0,6), body: document.body.innerText.slice(0,200)})`);
console.log(JSON.stringify(r,null,1).slice(0,1500));
process.exit(0);
