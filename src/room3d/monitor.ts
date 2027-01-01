/**
 * 書桌上的電腦螢幕：播放器。放 lo-fi 時畫面上是唱盤，放遊戲錄音帶時換成錄音機。
 * 螢幕本身是 3D Builds 的模型，這裡只畫它的畫面；和電視一樣疊在成品上，房間凍結時照樣會動。
 */
import * as THREE from 'three';
import { type LofiPlayer, type Song, TRACKS } from './lofi';
import { addFacingUv } from './models';
import type { OverlayScreen } from './pipeline';
import type { ScreenMode } from './screen';
import { makeCanvas, SOLID } from './textures';

export type MonitorAction = { kind: 'previous' | 'toggle' | 'next' | 'mute' } | { kind: 'track'; index: number } | { kind: 'shelf' };

const W = 1024, H = 458;
const FONT = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
const BARS = 26;
/** 畫面右半的按鍵（畫布座標）。 */
const BUTTONS: Array<{ kind: 'previous' | 'toggle' | 'next' | 'mute'; x: number; r: number }> = [
  { kind: 'previous', x: 520, r: 34 }, { kind: 'toggle', x: 616, r: 44 }, { kind: 'next', x: 712, r: 34 }, { kind: 'mute', x: 940, r: 34 },
];
const BUTTON_Y = 322;
const LIST = { x: 486, y: 398, w: 100, h: 44 };
/** 下排一次列幾首；錄音帶比較多時，跟著正在放的那一卷換頁。 */
const ROW = 5;
/** 右上角：lo-fi 和錄音帶二選一。 */
const SHELF = { x: 752, y: 16, w: 220, h: 40 };

const fragmentShader = /* glsl */`
uniform sampler2D tMap;
uniform sampler2D tMask;
uniform vec2 uResolution;
uniform int uMode;
varying vec2 vUv;
void main() {
  if ( uMode == 1 ) { gl_FragColor = vec4( 0.0 ); return; }
  vec3 color = texture2D( tMap, vUv ).rgb;
  if ( uMode == 2 ) gl_FragColor = vec4( color, 1.0 - clamp( texture2D( tMask, gl_FragCoord.xy / uResolution ).a, 0.0, 1.0 ) );
  else gl_FragColor = vec4( pow( color, vec3( 2.2 ) ), 1.0 );
}`;

export class MonitorScreen implements OverlayScreen {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly canvas: HTMLCanvasElement;
  private readonly c: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly backdrop: HTMLCanvasElement;
  private readonly levels: number[] = [];
  private readonly drops = Array.from({ length: 46 }, (_, i) => ({ x: (i * 97.3) % 380, y: (i * 61.7) % 300, v: 260 + (i * 37) % 160 }));
  private spin = 0;
  /** 下排從第幾首開始列、列了幾首。 */
  private first = 0;
  private shown = ROW;
  private nextDraw = 0;
  private last = 0;

  constructor(geometry: THREE.BufferGeometry) {
    addFacingUv(geometry, 'x');
    [this.canvas, this.c] = makeCanvas(W, H, SOLID);
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.generateMipmaps = true;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.anisotropy = 8;
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      blending: THREE.NoBlending,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader,
      uniforms: { tMap: { value: this.texture }, tMask: { value: null }, uResolution: { value: new THREE.Vector2(1, 1) }, uMode: { value: 0 } },
    }));
    this.mesh.name = 'monitor';
    this.backdrop = this.paintBackdrop();
  }

  setMode(mode: ScreenMode, mask?: THREE.Texture, width = 1, height = 1): void {
    const { material } = this.mesh;
    material.uniforms.uMode.value = mode === 'live' ? 0 : mode === 'mask' ? 1 : 2;
    material.uniforms.tMask.value = mask ?? null;
    material.uniforms.uResolution.value.set(width, height);
    material.transparent = mode === 'direct';
    material.blending = mode === 'direct' ? THREE.NormalBlending : THREE.NoBlending;
    material.depthTest = material.depthWrite = mode !== 'direct';
  }

  /** 雨夜的窗景，只畫一次。 */
  private paintBackdrop(): HTMLCanvasElement {
    const [canvas, c] = makeCanvas(400, H);
    const sky = c.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#1a2147'); sky.addColorStop(0.6, '#5a4277'); sky.addColorStop(1, '#c0725f');
    c.fillStyle = sky;
    c.fillRect(0, 0, 400, H);
    let seed = 9;
    const roll = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const [base, tint, light] of [[250, '#2c2650', 0.25], [300, '#1b1836', 0.4]] as const) {
      for (let x = -10; x < 400;) {
        const w = 34 + roll() * 46, top = base - roll() * 110;
        c.fillStyle = tint;
        c.fillRect(x, top, w, H);
        for (let y = top + 10; y < 380; y += 15) for (let k = x + 7; k < x + w - 9; k += 13) if (roll() < light) { c.fillStyle = roll() > 0.3 ? '#ffd58a' : '#8fd4ff'; c.globalAlpha = 0.4 + roll() * 0.5; c.fillRect(k, y, 6, 8); c.globalAlpha = 1; }
        x += w + 3;
      }
    }
    // 窗框與窗台。
    c.fillStyle = '#120f1c';
    c.fillRect(196, 0, 8, 372); c.fillRect(0, 172, 400, 7);
    c.fillStyle = '#241a22';
    c.fillRect(0, 366, 400, H - 366);
    c.fillStyle = '#3a2a30';
    c.fillRect(0, 366, 400, 5);
    return canvas;
  }

  /** 需要時重畫；不在畫面上就不要呼叫。 */
  update(player: LofiPlayer, now: number, fps: number): boolean {
    if (now < this.nextDraw) return false;
    const dt = Math.min(0.2, (now - this.last) / 1000);
    this.last = now;
    this.nextDraw = now + 1000 / fps;
    const { c } = this, { track, tape, song } = player, on = player.sounding;
    if (on) this.spin += dt * (tape ? 2.1 : 3.4);
    c.fillStyle = '#15121d';
    c.fillRect(0, 0, W, H);
    c.drawImage(this.backdrop, 0, 0);
    c.strokeStyle = 'rgba(200,220,255,.34)';
    c.lineWidth = 1.5;
    c.beginPath();
    for (const drop of this.drops) {
      drop.y += drop.v * dt;
      if (drop.y > 350) { drop.y = -12; drop.x = (drop.x * 1.7 + 53) % 392; }
      c.moveTo(drop.x, drop.y); c.lineTo(drop.x - 3, drop.y + 14);
    }
    c.stroke();
    if (tape) this.cassette(tape, player.seconds / player.length); else this.record(120, 352, 84, track.color);

    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillStyle = song.color;
    c.font = `700 22px ${FONT}`;
    c.fillText(on ? '正在播放' : '已暫停', 486, 58);
    c.fillStyle = '#fbf3e6';
    this.fit(song.title, 800, 52, 486);
    c.fillText(song.title, 484, 116);
    c.fillStyle = '#b9adbf';
    c.font = `500 23px ${FONT}`;
    c.fillText(tape ? `${tape.detail}　${tape.day}錄的` : `${track.detail}　${track.bpm} BPM`, 486, 152);
    this.shelf(player);

    player.levels(BARS, this.levels);
    const step = 490 / BARS;
    for (let i = 0; i < BARS; i++) {
      const height = 5 + this.levels[i] * 74;
      c.fillStyle = song.color;
      c.globalAlpha = 0.4 + this.levels[i] * 0.6;
      c.fillRect(486 + i * step, 240 - height, step - 5, height);
    }
    c.globalAlpha = 1;
    c.fillStyle = '#3a3344';
    c.fillRect(486, 256, 486, 5);
    c.fillStyle = song.color;
    c.fillRect(486, 256, 486 * Math.min(1, player.seconds / player.length), 5);

    for (const button of BUTTONS) this.button(button, player);
    const list: Song[] = tape ? player.tapes : TRACKS, current = tape ? player.tapeIndex : player.index, first = this.first = Math.floor(Math.max(0, current) / ROW) * ROW;
    this.shown = Math.min(ROW, list.length - first);
    list.slice(first, first + ROW).forEach((item, i) => {
      const x = LIST.x + i * LIST.w, here = first + i === current;
      c.fillStyle = here ? item.color : '#2a2433';
      c.beginPath(); c.roundRect(x, LIST.y, LIST.w - 10, LIST.h, 7); c.fill();
      c.fillStyle = here ? '#1a1420' : '#cabfce';
      c.font = `700 ${item.title.length > 4 ? 16 : 18}px ${FONT}`;
      c.textAlign = 'center';
      const number = tape ? player.tapes[first + i].number : 0, { title } = item;
      c.fillText(`${title.length > 5 ? `${title.slice(0, number ? 3 : 4).trim()}…` : title}${number ? ` ${number}` : ''}`, x + (LIST.w - 10) / 2, LIST.y + 28);
    });
    this.texture.needsUpdate = true;
    return true;
  }

  /** 字太長就縮小到放得下。 */
  private fit(text: string, weight: number, size: number, width: number): void {
    const { c } = this;
    c.font = `${weight} ${size}px ${FONT}`;
    c.font = `${weight} ${Math.floor(size * Math.min(1, width / c.measureText(text).width))}px ${FONT}`;
  }

  private shelf({ tape, tapes }: LofiPlayer): void {
    const { c } = this, half = SHELF.w / 2;
    c.fillStyle = '#2a2433';
    c.beginPath(); c.roundRect(SHELF.x, SHELF.y, SHELF.w, SHELF.h, 22); c.fill();
    c.fillStyle = '#f3e9dc';
    c.beginPath(); c.roundRect(SHELF.x + (tape ? half : 0), SHELF.y, half, SHELF.h, 22); c.fill();
    c.textAlign = 'center';
    c.font = `700 19px ${FONT}`;
    for (const [i, text] of ['lo-fi', `錄音帶${tapes.length ? ` ${tapes.length}` : ''}`].entries()) {
      c.fillStyle = Boolean(tape) === Boolean(i) ? '#1a1420' : '#cabfce';
      c.fillText(text, SHELF.x + half * (i + 0.5), SHELF.y + 27);
    }
    c.textAlign = 'left';
  }

  /** 錄音帶：兩個輪子在轉，帶子慢慢從左邊捲到右邊。 */
  private cassette({ title, color }: Song, ratio: number): void {
    const { c } = this, x = 44, y = 190, w = 312, h = 198;
    c.save();
    c.fillStyle = '#26222c';
    c.beginPath(); c.roundRect(x, y, w, h, 14); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.16)';
    c.lineWidth = 2;
    c.beginPath(); c.roundRect(x + 1, y + 1, w - 2, h - 2, 13); c.stroke();
    c.fillStyle = '#f2e9d8';
    c.beginPath(); c.roundRect(x + 18, y + 16, w - 36, 130, 7); c.fill();
    c.fillStyle = color;
    c.fillRect(x + 18, y + 62, w - 36, 68);
    c.fillStyle = '#2a211c';
    c.textAlign = 'center';
    this.fit(title, 800, 25, w - 64);
    c.fillText(title, x + w / 2, y + 48);
    c.fillStyle = '#17131a';
    c.beginPath(); c.roundRect(x + 60, y + 70, w - 120, 52, 26); c.fill();
    c.beginPath(); c.roundRect(x + 66, y + 74, w - 132, 44, 22); c.clip();
    for (const [side, full] of [[-1, 1 - ratio], [1, ratio]] as const) {
      const cx = x + w / 2 + side * 62, cy = y + 96;
      c.fillStyle = '#4b352a';
      c.beginPath(); c.arc(cx, cy, 22 + 26 * Math.sqrt(Math.max(0, full)), 0, Math.PI * 2); c.fill();
      c.fillStyle = '#efe7d8';
      c.beginPath(); c.arc(cx, cy, 17, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#17131a';
      c.beginPath(); c.arc(cx, cy, 10, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#efe7d8';
      c.lineWidth = 4;
      c.beginPath();
      for (let k = 0; k < 3; k++) { const a = this.spin + k * Math.PI * 2 / 3; c.moveTo(cx + Math.cos(a) * 5, cy + Math.sin(a) * 5); c.lineTo(cx + Math.cos(a) * 13, cy + Math.sin(a) * 13); }
      c.stroke();
    }
    c.restore();
    c.fillStyle = '#3a3442';
    c.beginPath(); c.moveTo(x + 70, y + h); c.lineTo(x + 82, y + h - 40); c.lineTo(x + w - 82, y + h - 40); c.lineTo(x + w - 70, y + h); c.fill();
    c.fillStyle = '#17131a';
    for (const at of [104, 132, w - 132, w - 104]) { c.beginPath(); c.arc(x + at, y + h - 16, 6, 0, Math.PI * 2); c.fill(); }
  }

  private record(x: number, y: number, r: number, color: string): void {
    const { c } = this;
    c.save();
    c.translate(x + 80, y - 6);
    c.scale(1, 0.98);
    c.fillStyle = '#2f2228';
    c.beginPath(); c.roundRect(-r - 22, -r - 16, r * 2 + 96, r * 2 + 32, 10); c.fill();
    c.fillStyle = '#0c0a10';
    c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.07)';
    c.lineWidth = 1.4;
    for (let k = 0.45; k < 0.98; k += 0.09) { c.beginPath(); c.arc(0, 0, r * k, 0, Math.PI * 2); c.stroke(); }
    c.save();
    c.rotate(this.spin);
    c.fillStyle = 'rgba(255,255,255,.08)';
    for (const a of [0, Math.PI]) { c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, r, a, a + 0.5); c.fill(); }
    c.fillStyle = color;
    c.beginPath(); c.arc(0, 0, r * 0.36, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#1a1420';
    c.fillRect(-r * 0.2, -r * 0.2, r * 0.4, 4);
    c.beginPath(); c.arc(0, 0, 4, 0, Math.PI * 2); c.fill();
    c.restore();
    c.strokeStyle = '#d9d2cc';
    c.lineWidth = 5;
    c.lineCap = 'round';
    c.beginPath(); c.moveTo(r + 44, -r + 4); c.lineTo(r + 34, 8); c.lineTo(r * 0.62, r * 0.46); c.stroke();
    c.fillStyle = '#d9d2cc';
    c.beginPath(); c.arc(r + 44, -r + 4, 10, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  private button({ kind, x, r }: (typeof BUTTONS)[number], player: LofiPlayer): void {
    const { c } = this, y = BUTTON_Y;
    c.fillStyle = kind === 'toggle' ? player.song.color : '#2a2433';
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
    c.fillStyle = c.strokeStyle = kind === 'toggle' ? '#1a1420' : '#f3e9dc';
    c.lineWidth = 4;
    c.lineCap = 'round';
    c.beginPath();
    if (kind === 'toggle' && player.playing) { c.rect(x - 13, y - 15, 9, 30); c.rect(x + 4, y - 15, 9, 30); c.fill(); return; }
    if (kind === 'toggle') { c.moveTo(x - 10, y - 18); c.lineTo(x + 18, y); c.lineTo(x - 10, y + 18); c.fill(); return; }
    if (kind === 'mute') {
      c.moveTo(x - 17, y - 6); c.lineTo(x - 9, y - 6); c.lineTo(x + 1, y - 15); c.lineTo(x + 1, y + 15); c.lineTo(x - 9, y + 6); c.lineTo(x - 17, y + 6); c.fill();
      c.beginPath();
      if (player.muted) { c.moveTo(x + 8, y - 7); c.lineTo(x + 20, y + 7); c.moveTo(x + 20, y - 7); c.lineTo(x + 8, y + 7); } else { c.arc(x + 4, y, 9, -0.9, 0.9); c.moveTo(x + 4 + 17 * Math.cos(-0.9), y + 17 * Math.sin(-0.9)); c.arc(x + 4, y, 17, -0.9, 0.9); }
      c.stroke();
      return;
    }
    const d = kind === 'next' ? 1 : -1;
    c.moveTo(x - 11 * d, y - 13); c.lineTo(x + 7 * d, y); c.lineTo(x - 11 * d, y + 13); c.fill();
    c.fillRect(x + (d > 0 ? 8 : -12), y - 13, 4, 26);
  }

  /** 點在螢幕上的哪個按鍵；uv 是貼圖座標。 */
  hit(uv: { x: number; y: number }): MonitorAction | null {
    const x = uv.x * W, y = (1 - uv.y) * H;
    for (const { kind, x: at, r } of BUTTONS) if (Math.hypot(x - at, y - BUTTON_Y) < r + 12) return { kind };
    if (x > SHELF.x - 10 && y < SHELF.y + SHELF.h + 14) return { kind: 'shelf' };
    const index = Math.floor((x - LIST.x) / LIST.w);
    return y > LIST.y - 10 && index >= 0 && index < this.shown ? { kind: 'track', index: this.first + index } : null;
  }

  dispose(): void {
    this.texture.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.canvas.width = this.backdrop.width = 0;
  }
}
