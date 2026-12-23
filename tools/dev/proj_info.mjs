import { connect, evalJS } from './cdp.mjs';
await connect();
console.log(JSON.stringify(await evalJS(`(()=>{
  const c = PF.camera; const V = PF.T.Vector3;
  const tg = new V(); c.getWorldDirection(tg);
  return { pos: c.position.toArray(), dir: tg.toArray(), fov: c.fov, aspect: c.aspect, zoom: c.zoom,
    near: c.near, far: c.far, cam: PF.cam, cw: PF.renderer.domElement.clientWidth, ch: PF.renderer.domElement.clientHeight,
    mwi: c.matrixWorldInverse.elements.slice(0,4).map(x=>+x.toFixed(3)) };
})()`)));
process.exit(0);
