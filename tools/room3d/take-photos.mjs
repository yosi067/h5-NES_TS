/**
 * 拍下介面用的照片：展示列的主機圖、首頁入口的房間照、分享連結的預覽圖。
 *
 * 用法：先執行 npm run dev，再執行 node tools/room3d/take-photos.mjs [網址] [consoles|banner|share]
 * 模型或燈光改過之後重跑一次即可；沒有指定哪一張就全部重拍。輸出在 public/assets/room3d/ 與 public/assets/share.jpg。
 */
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:5173/', only = process.argv[3];
const want = (name) => !only || only === name;
const out = new URL('../../public/assets/room3d/', import.meta.url);
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((path) => path && existsSync(path));
const browser = await chromium.launch({ executablePath: chrome, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
// 開發版的通關密碼只擋畫面；拍照用的瀏覽器先標記為已通過。固定晴天、不掛節日布置，哪一天拍都一樣。
await page.addInitScript((pass) => {
  if (pass) localStorage.setItem('h5emu.access.v1', pass);
  localStorage.setItem('h5emu.room3d-atmosphere.v1', '{"weather":"clear","festive":false}');
}, process.env.H5EMU_ACCESS ?? '');
const enter = async () => {
  await page.goto(`${url}?lobby=3d&quality=high`);
  await page.waitForFunction(() => window.room3d && document.body.classList.contains('room3d-live'), null, { timeout: 60000 });
  await page.waitForTimeout(4200);
};

const save = (name, data) => { writeFileSync(new URL(name, out), Buffer.from(data.split(',')[1], 'base64')); console.log(name, `${Math.round(data.length * 0.75 / 1024)} KB`); };

if (want('consoles')) await enter();
if (want('consoles')) save('consoles.webp', await page.evaluate(async () => {
  const app = window.room3d, THREE = await import('/@id/three');
  const { room, renderer } = app;
  app.clock.stop();
  app.setMood(0, true);
  const W = 264, H = 198, SCALE = 3, ids = ['fc', 'gb', 'sfc', 'arcade', 'gg', 'md', 'n64'];
  const sheet = document.createElement('canvas');
  sheet.width = W * ids.length; sheet.height = H;
  const c = sheet.getContext('2d');
  c.imageSmoothingQuality = 'high';
  const { scene } = room;
  scene.background = null;
  room.reflection && (room.reflection.mesh.visible = false);
  room.lighting.group.visible = false;
  for (const mesh of app.wall.group.children) mesh.visible = false;
  for (const mesh of room.drinks.meshes) mesh.visible = false;
  app.dust.points.visible = false;
  // 只用攝影棚的光，遮蔽資料照舊；烘焙的房間光拿掉。
  scene.traverse((node) => { const bake = node.geometry?.getAttribute?.('aBake'); if (!bake) return; for (let i = 0; i < bake.count; i++) bake.setXYZ(i, 0, 0, 0); bake.needsUpdate = true; });
  scene.environmentIntensity = 0.7;
  // 深色主機在深色底上會糊成一團：補光加強，輪廓光拉出邊緣。
  const boost = { gg: 2.6, md: 3, n64: 1.7, arcade: 1.6 };
  const key = new THREE.DirectionalLight('#fff3e2', 3.4), rim = new THREE.DirectionalLight('#9fc0ff', 1.6), fill = new THREE.HemisphereLight('#ffffff', '#c9a98c', 1.5);
  scene.add(key, key.target, rim, rim.target, fill);
  renderer.shadowMap.enabled = false;
  renderer.setPixelRatio(1);
  const target = new THREE.WebGLRenderTarget(W * SCALE, H * SCALE, { samples: 8, colorSpace: THREE.SRGBColorSpace });
  const pixels = new Uint8Array(W * H * SCALE * SCALE * 4);
  for (const screen of room.overlays) screen.setMode('live');
  ids.forEach((id, k) => {
    const { min, max } = room.anchors[id].box, turn = (room.anchors[id].rotY ?? 0) * Math.PI / 180;
    // 螢幕不受裁切平面影響，只留這一台自己的。
    const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)).expandByScalar(0.02);
    for (const screen of room.screens) screen.mesh.visible = box.containsPoint(screen.center);
    const pad = id === 'arcade' ? 0.004 : 0.002;
    // 裁切平面只留下這一台；底下的電視櫃從機身底面切掉。
    renderer.clippingPlanes = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -min[0] + pad), new THREE.Plane(new THREE.Vector3(-1, 0, 0), max[0] + pad),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -min[1] - 0.0015), new THREE.Plane(new THREE.Vector3(0, -1, 0), max[1] + pad),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), -min[2] + pad), new THREE.Plane(new THREE.Vector3(0, 0, -1), max[2] + pad),
    ];
    const middle = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const high = id === 'arcade' ? 0.16 : id === 'gb' || id === 'gg' ? 0.2 : 0.62, side = id === 'arcade' ? 0.6 : id === 'gb' || id === 'gg' ? 0.32 : 0.42;
    const look = new THREE.Vector3(Math.sin(turn + side), high, Math.cos(turn + side)).normalize();
    const camera = new THREE.PerspectiveCamera(16, W / H, 0.05, 40);
    camera.position.copy(middle).addScaledVector(look, 6);
    camera.lookAt(middle);
    camera.updateMatrixWorld();
    // 依實際投影大小把機身撐滿，底部貼齊層板。
    let left = 9, right = -9, low = 9, top = -9;
    for (let i = 0; i < 8; i++) { const p = new THREE.Vector3(i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]).project(camera); left = Math.min(left, p.x); right = Math.max(right, p.x); low = Math.min(low, p.y); top = Math.max(top, p.y); }
    const zoom = Math.min(1.78 / (right - left), 1.84 / (top - low));
    camera.zoom = zoom;
    camera.setViewOffset(W, H, (left + right) / 4 * W * zoom, H * 0.5 * (-low * zoom) - H * 0.5, W, H);
    camera.updateProjectionMatrix();
    key.position.copy(middle).add(new THREE.Vector3(Math.sin(turn - 0.7) * 3, 4, Math.cos(turn - 0.7) * 3)); key.target.position.copy(middle);
    rim.position.copy(middle).add(new THREE.Vector3(Math.sin(turn + 2.4) * 3, 2.4, Math.cos(turn + 2.4) * 3)); rim.target.position.copy(middle);
    key.target.updateMatrixWorld(); rim.target.updateMatrixWorld();
    const lift = boost[id] ?? 1;
    key.intensity = 3.4 * lift; rim.intensity = 1.6 * lift * lift; fill.intensity = 1.5 * lift; scene.environmentIntensity = 0.7 * lift;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, W * SCALE, H * SCALE, pixels);
    const image = new ImageData(W * SCALE, H * SCALE), row = W * SCALE * 4;
    for (let y = 0; y < H * SCALE; y++) image.data.set(pixels.subarray((H * SCALE - 1 - y) * row, (H * SCALE - y) * row), y * row);
    const shot = document.createElement('canvas');
    shot.width = W * SCALE; shot.height = H * SCALE;
    shot.getContext('2d').putImageData(image, 0, 0);
    c.drawImage(shot, k * W, 0, W, H);
  });
  return sheet.toDataURL('image/webp', 0.9);
}));

// 首頁入口的房間照：黃昏的整個房間。電腦版只看得到中間一條，所以窗外的城市、電視、卡帶牆和街機要排在同一個高度。
const pose = async (position, target, fov) => {
  await page.evaluate(async ([at, to, angle]) => {
    const app = window.room3d, V = app.rig.to.position.constructor;
    app.hud.root.style.display = 'none';
    // changeMood 會等窗外的天空下載好才換。
    await app.changeMood(1, true);
    void app.rig.goTo({ position: new V(...at), target: new V(...to), fov: angle, shift: { x: 0, y: 0 } }, 0.01);
  }, [position, target, fov]);
  await page.waitForTimeout(3500);
};
if (want('banner')) {
  await enter();
  await pose([0.4, 1.62, 4.15], [0.45, 1.34, -3], 66);
}
if (want('banner')) save('banner.webp', await page.evaluate(async (data) => {
  const image = new Image();
  image.src = `data:image/png;base64,${data}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 520;
  const c = canvas.getContext('2d');
  c.imageSmoothingQuality = 'high';
  c.drawImage(image, 0, 120, 1600, 693, 0, 0, 1200, 520);
  return canvas.toDataURL('image/webp', 0.8);
}, (await page.screenshot({ type: 'png' })).toString('base64')));

// 分享連結的預覽圖：整個房間加上標題，字型借用大廳的。
if (want('share')) {
  await page.setViewportSize({ width: 1200, height: 630 });
  await enter();
  await pose([4.6, 1.8, 2.9], [-1.85, 1.08, -2.6], 44.5);
  await page.evaluate(() => {
    const font = (selector) => getComputedStyle(document.querySelector(selector)).fontFamily.replace(/"/g, "'"), title = document.createElement('div');
    title.style.cssText = `position:fixed;inset:0;z-index:99999;color:#f4eddb;font-family:${font('.rom-selector')};background:linear-gradient(to top,rgba(10,6,5,.94) 0,rgba(10,6,5,.72) 22%,rgba(10,6,5,0) 48%)`;
    title.innerHTML = `<div style="position:absolute;left:56px;bottom:44px"><div style="font:900 104px/.9 ${font('.brand-name')};letter-spacing:-1px"><span style="color:#e0402f">H5</span>-EMU</div><div style="font-size:31px;font-weight:700;margin-top:16px">從架上挑一片卡帶，插進主機就能玩</div></div>
      <div style="position:absolute;right:56px;bottom:48px;font-size:21px;font-weight:700;line-height:1.5;text-align:right;opacity:.86">紅白機・超任・Mega Drive・N64<br>Game Boy・Game Gear・大型電玩</div>`;
    document.body.append(title);
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: fileURLToPath(new URL('../share.jpg', out)), type: 'jpeg', quality: 84 });
  console.log('share.jpg');
}
await browser.close();
