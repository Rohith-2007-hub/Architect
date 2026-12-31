/** Long work for the graphics chip, cut up so that the page goes on moving in between. */

const MESHES = 10;

/**
 * Compiles the shaders of everything under `root` as it would be drawn in `scene`, a few meshes at a time.
 * `rest` waits for the next picture, `wanted` tells whether to go on. `set` changes the renderer or the
 * scene for each piece; it returns a function that puts everything back.
 */
export async function compileInPieces(renderer, root, camera, scene, { rest, wanted, set = () => () => {} }) {
  const meshes = [];
  root.traverse((o) => { if (o.isMesh || o.isSprite) meshes.push(o); });
  for (let i = 0; i < meshes.length; i += MESHES) {
    if (!wanted()) return;
    const each = (f) => meshes.slice(i, i + MESHES).forEach(f);
    const back = set();
    const ready = renderer.compileAsync({ traverse: each, traverseVisible: () => {} }, camera, scene);
    back();
    await ready;
    await rest();
  }
}
