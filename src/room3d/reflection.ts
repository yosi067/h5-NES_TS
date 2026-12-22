/** 地板倒影（只在高畫質）：從地板下方的鏡像視角畫一次房間，再依視角疊回地面。 */
import * as THREE from 'three';

const vertexShader = /* glsl */`
uniform mat4 uTextureMatrix;
varying vec4 vProjected;
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4( position, 1.0 );
  vWorld = world.xyz;
  vProjected = uTextureMatrix * world;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const fragmentShader = /* glsl */`
uniform sampler2D tReflection;
uniform float uStrength;
varying vec4 vProjected;
varying vec3 vWorld;
void main() {
  vec2 uv = vProjected.xy / vProjected.w;
  float facing = clamp( normalize( cameraPosition - vWorld ).y, 0.0, 1.0 );
  // 木地板不是鏡子：離越遠越糊，並順著木紋微微起伏。
  uv.x += sin( vWorld.x * 43.0 ) * 0.0012;
  float lod = 2.2 + 1.2 * facing;
  vec2 px = exp2( lod ) / vec2( textureSize( tReflection, 0 ) ) * 0.7;
  vec3 color = textureLod( tReflection, uv + px * vec2( -1.0, -0.6 ), lod ).rgb
    + textureLod( tReflection, uv + px * vec2( 1.0, -0.4 ), lod ).rgb
    + textureLod( tReflection, uv + px * vec2( -0.7, 0.9 ), lod ).rgb
    + textureLod( tReflection, uv + px * vec2( 0.8, 0.8 ), lod ).rgb;
  float fresnel = 0.05 + 0.6 * pow( 1.0 - facing, 3.0 );
  gl_FragColor = vec4( min( color * 0.25, vec3( 6.0 ) ) * fresnel * uStrength, 1.0 );
}`;

export class FloorReflection {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly target = new THREE.WebGLRenderTarget(512, 512, {
    type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
  });
  private readonly camera = new THREE.PerspectiveCamera();

  constructor(private readonly renderer: THREE.WebGLRenderer, strength: number, width: number, depth: number, private readonly floorY = 0.003) {
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.ShaderMaterial({
      vertexShader, fragmentShader, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { tReflection: { value: this.target.texture }, uStrength: { value: strength }, uTextureMatrix: { value: new THREE.Matrix4() } },
    }));
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = floorY;
  }

  setSize(width: number, height: number): void {
    this.target.setSize(Math.max(2, width >> 1), Math.max(2, height >> 1));
  }

  render(scene: THREE.Scene, source: THREE.PerspectiveCamera): void {
    const e = source.matrixWorld.elements;
    const mirror = this.camera;
    mirror.position.set(e[12], 2 * this.floorY - e[13], e[14]);
    mirror.up.set(e[4], -e[5], e[6]);
    mirror.lookAt(mirror.position.x - e[8], mirror.position.y + e[9], mirror.position.z - e[10]);
    mirror.updateMatrixWorld();
    mirror.projectionMatrix.copy(source.projectionMatrix);

    (this.mesh.material.uniforms.uTextureMatrix.value as THREE.Matrix4)
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);

    // 近裁面貼齊地板，地板本身才不會擋住鏡像視角。
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.floorY).applyMatrix4(mirror.matrixWorldInverse);
    const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const p = mirror.projectionMatrix.elements;
    const q = new THREE.Vector4((Math.sign(clip.x) + p[8]) / p[0], (Math.sign(clip.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    p[2] = clip.x; p[6] = clip.y; p[10] = clip.z + 1; p[14] = clip.w;
    mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();

    const { autoUpdate } = this.renderer.shadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.mesh.visible = false;
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, mirror);
    this.mesh.visible = true;
    this.renderer.shadowMap.autoUpdate = autoUpdate;
  }

  dispose(): void {
    this.target.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
