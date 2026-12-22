/** 鏡頭：定點之間平順移動，加上拖曳環顧與輕微的視差。 */
import * as THREE from 'three';

export interface Pose { position: THREE.Vector3; target: THREE.Vector3; fov: number }

export const pose = (p: [number, number, number], t: [number, number, number], fov: number): Pose => ({
  position: new THREE.Vector3(...p), target: new THREE.Vector3(...t), fov,
});

/** 讓寬 w、高 h 的平面剛好放進畫面需要退多遠。 */
export function fitDistance(w: number, h: number, fov: number, aspect: number): number {
  const half = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  return Math.max(h / 2 / half, w / 2 / (half * aspect));
}

export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(45, 1, 0.05, 40);
  /** 使用者拖曳的視角偏移（弧度）。 */
  yaw = 0;
  pitch = 0;
  yawLimit = 0;
  pitchLimit = 0;
  parallax = 0;

  private from = pose([0, 1.7, 4], [0, 1.3, -3], 45);
  private to = pose([0, 1.7, 4], [0, 1.3, -3], 45);
  private readonly current = pose([0, 1.7, 4], [0, 1.3, -3], 45);
  private elapsed = 1;
  private duration = 1;
  private done: (() => void) | null = null;
  private readonly pointer = new THREE.Vector2();
  private readonly smooth = new THREE.Vector4();

  get moving(): boolean { return this.elapsed < this.duration; }
  get destination(): Pose { return this.to; }

  setPointer(x: number, y: number): void { this.pointer.set(x, y); }

  goTo(next: Pose, seconds: number): Promise<void> {
    this.done?.();
    this.from = { position: this.current.position.clone(), target: this.current.target.clone(), fov: this.current.fov };
    this.to = next;
    this.elapsed = 0;
    this.duration = Math.max(0.0001, seconds);
    return new Promise((resolve) => { this.done = resolve; });
  }

  /** 連續調整目的地（架上平移、縮放），不重新起算時間。 */
  retarget(next: Pose): void {
    if (this.moving) { this.to = next; return; }
    this.to = next;
    this.from = next;
    this.elapsed = this.duration;
  }

  /** @returns 鏡頭這一幀是否有移動。 */
  update(dt: number): boolean {
    const before = this.camera.matrixWorld.elements.slice(8, 15);
    const beforeFov = this.camera.fov;
    if (this.moving) {
      this.elapsed = Math.min(this.duration, this.elapsed + dt);
      const t = this.elapsed / this.duration;
      const e = t * t * t * (t * (t * 6 - 15) + 10);
      this.current.position.lerpVectors(this.from.position, this.to.position, e);
      this.current.target.lerpVectors(this.from.target, this.to.target, e);
      this.current.fov = THREE.MathUtils.lerp(this.from.fov, this.to.fov, e);
      if (!this.moving) { const done = this.done; this.done = null; done?.(); }
    } else {
      const k = 1 - Math.exp(-dt * 11);
      this.current.position.lerp(this.to.position, k);
      this.current.target.lerp(this.to.target, k);
      this.current.fov += (this.to.fov - this.current.fov) * k;
      if (this.current.position.distanceToSquared(this.to.position) < 1e-9) {
        this.current.position.copy(this.to.position);
        this.current.target.copy(this.to.target);
        this.current.fov = this.to.fov;
      }
    }
    this.yaw = THREE.MathUtils.clamp(this.yaw, -this.yawLimit, this.yawLimit);
    this.pitch = THREE.MathUtils.clamp(this.pitch, -this.pitchLimit, this.pitchLimit);
    const ease = 1 - Math.exp(-dt * 7);
    const goal = [this.yaw, this.pitch, this.pointer.x * this.parallax, this.pointer.y * this.parallax * 0.6];
    (['x', 'y', 'z', 'w'] as const).forEach((axis, i) => {
      this.smooth[axis] += (goal[i] - this.smooth[axis]) * ease;
      if (Math.abs(goal[i] - this.smooth[axis]) < 1e-5) this.smooth[axis] = goal[i];
    });

    const offset = this.current.target.clone().sub(this.current.position);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta += this.smooth.x;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi + this.smooth.y, 0.2, Math.PI - 0.2);
    offset.setFromSpherical(spherical);
    const right = new THREE.Vector3().crossVectors(offset, THREE.Object3D.DEFAULT_UP).normalize();
    this.camera.position.copy(this.current.position).addScaledVector(right, this.smooth.z);
    this.camera.position.y += this.smooth.w;
    this.camera.lookAt(offset.add(this.current.position));
    this.camera.fov = this.current.fov;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const after = this.camera.matrixWorld.elements;
    return this.moving || beforeFov !== this.camera.fov || before.some((v, i) => Math.abs(v - after[8 + i]) > 1e-6);
  }
}
