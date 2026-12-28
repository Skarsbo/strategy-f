import { Mesh, MeshGeometry, Texture } from 'pixi.js';

/**
 * Many small convex shapes of one colour, all with as many corners, drawn as one mesh. Much
 * quicker than Graphics when there are thousands of them and they change while zooming.
 */
export class FlatMesh {
  readonly mesh = new Mesh({ geometry: new MeshGeometry({}), texture: Texture.WHITE });

  constructor(
    color: number,
    alpha: number,
    private readonly corners: number,
  ) {
    this.mesh.tint = color;
    this.mesh.alpha = alpha;
    this.mesh.visible = false;
  }

  /** `points`: the corners (x, y) of every shape in turn. */
  set(points: readonly number[]): void {
    const { corners } = this;
    const n = points.length / (2 * corners);
    this.mesh.visible = n > 0;
    if (!n) return;
    const indices = new Uint32Array(3 * (corners - 2) * n);
    let i = 0;
    for (let first = 0; first < n * corners; first += corners) {
      for (let k = 2; k < corners; k++) {
        indices[i++] = first;
        indices[i++] = first + k - 1;
        indices[i++] = first + k;
      }
    }
    const old = this.mesh.geometry;
    this.mesh.geometry = new MeshGeometry({ positions: Float32Array.from(points), indices });
    old.destroy(true);
  }
}
