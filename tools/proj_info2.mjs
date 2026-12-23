import { connect, evalJS } from './cdp.mjs';
await connect();
console.log(JSON.stringify(await evalJS(`(()=>{
  const c = PF.renderer.domElement, r = c.getBoundingClientRect();
  const sz = PF.renderer.getSize(new PF.T.Vector2());
  return { bufW:c.width, bufH:c.height, cssW:c.clientWidth, cssH:c.clientHeight,
    rect:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)],
    size:[sz.x,sz.y], pr: PF.renderer.getPixelRatio(), aspect:+PF.camera.aspect.toFixed(4),
    iw:innerWidth, ih:innerHeight, dpr:devicePixelRatio, bodyH:document.body.scrollHeight,
    zoomAspect: c.clientWidth/c.clientHeight };
})()`)));
process.exit(0);
