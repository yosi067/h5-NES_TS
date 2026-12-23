/** 吹卡帶時飛起來的灰塵。 */
import * as THREE from 'three';
import { makeCanvas } from './textures';

const COUNT = 34;

export class Dust {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly velocity = new Float32Array(COUNT * 3);
  private life = 0;

  constructor() {
    const [canvas, c] = makeCanvas(32, 32);
    const soft = c.createRadialGradient(16, 16, 0, 16, 16, 16);
    soft.addColorStop(0, 'rgba(255,255,255,1)'); soft.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = soft;
    c.fillRect(0, 0, 32, 32);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
    this.points = new THREE.Points(geometry, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(canvas), color: '#e9dcc6', size: 0.016, transparent: true, opacity: 0, depthWrite: false }));
    this.points.frustumCulled = false;
  }

  /** 從卡帶開口（center、寬 width）往鏡頭方向揚起。 */
  burst(center: THREE.Vector3, right: THREE.Vector3, toward: THREE.Vector3, width: number): void {
    const p = this.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const at = new THREE.Vector3(), go = new THREE.Vector3();
    for (let i = 0; i < COUNT; i++) {
      const across = Math.random() - 0.5;
      at.copy(center).addScaledVector(right, across * width);
      p.setXYZ(i, at.x, at.y, at.z);
      go.copy(toward).multiplyScalar(0.1 + Math.random() * 0.24).addScaledVector(right, across * 0.5 + (Math.random() - 0.5) * 0.12);
      go.y += 0.03 + Math.random() * 0.2;
      this.velocity.set([go.x, go.y, go.z], i * 3);
    }
    p.needsUpdate = true;
    this.life = 1;
  }

  update(dt: number): boolean {
    if (this.life <= 0) return false;
    this.life = Math.max(0, this.life - dt / 1.15);
    const p = this.points.geometry.getAttribute('position') as THREE.BufferAttribute, slow = Math.exp(-dt * 2.4);
    for (let i = 0; i < COUNT * 3; i++) {
      this.velocity[i] *= slow;
      (p.array as Float32Array)[i] += this.velocity[i] * dt;
    }
    p.needsUpdate = true;
    this.points.material.opacity = 0.85 * this.life;
    return true;
  }

  dispose(): void {
    this.points.material.map?.dispose();
    this.points.material.dispose();
    this.points.geometry.dispose();
  }
}
