/**
 * 電視示範的背景執行緒：下載卡帶、解開快照、跑模擬器都在這裡，慢的手機看著房間時才不會一頓一頓。
 * 只負責算出畫面，不碰存檔也不出聲。對話的另一頭是 demo-player.ts。
 */
import JSZip from 'jszip';
import { loadCore } from '../backends/native/load-core';
import { EmuWasm } from '../wasm/nes_wasm.js';
import type { DemoReply, DemoRequest } from './demo-player';

const PREFIX = 'NES-SAVE-1:';
const scope = self as unknown as { postMessage(reply: DemoReply, transfer: Transferable[]): void; onmessage: (event: MessageEvent<DemoRequest>) => void };
const reply = (message: DemoReply, transfer: Transferable[] = []) => scope.postMessage(message, transfer);
/** 正在播的，以及還在下載、沒有被取消的。 */
const cores = new Map<number, { core: EmuWasm; skip: number; size: number }>(), wanted = new Set<number>();
let ready: Promise<unknown> | null = null;

async function bytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`無法下載：${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** 快照是二進位內容，核心要的是加上開頭文字的 base64。 */
async function snapshot(url: string): Promise<string> {
  const zip = await JSZip.loadAsync(await bytes(url));
  return PREFIX + await zip.file('state')!.async('base64');
}

async function cartridge(url: string): Promise<Uint8Array> {
  const data = await bytes(url);
  if (data[0] !== 0x50 || data[1] !== 0x4b) return data;
  const zip = await JSZip.loadAsync(data), entry = Object.values(zip.files).find((item) => !item.dir && /\.nes$/i.test(item.name));
  if (!entry) throw new Error(`壓縮檔裡沒有遊戲：${url}`);
  return entry.async('uint8array');
}

async function load({ id, rom, state, overscan: [top, bottom] }: Extract<DemoRequest, { kind: 'load' }>): Promise<void> {
  wanted.add(id);
  try {
    const [data, saved] = await Promise.all([cartridge(rom), snapshot(state).catch(() => ''), ready ??= loadCore()]);
    if (!wanted.has(id)) return;
    const core = new EmuWasm();
    core.setAudioEnabled(false);
    if (!core.loadRom(data)) { core.free(); throw new Error(`核心不接受：${rom}`); }
    if (saved) core.importPersistentSaveState(saved);
    const width = core.getScreenWidth(), height = core.getScreenHeight() - top - bottom;
    cores.set(id, { core, skip: top * width * 4, size: width * height * 4 });
    reply({ kind: 'ready', id, width, height });
  } catch (error) {
    wanted.delete(id);
    reply({ kind: 'failed', id, reason: String(error) });
  }
}

/** 往前跑幾格（一格是六十分之一秒），交出最後一格。 */
function run({ id, frames, pixels }: Extract<DemoRequest, { kind: 'run' }>): void {
  const item = cores.get(id);
  if (!item) return;
  const { core, skip, size } = item, start = performance.now();
  for (let i = 0; i < frames; i++) core.frame();
  core.consumeAudioSamples();
  const screen = new Uint8Array((core.getWasmMemory() as WebAssembly.Memory).buffer, core.getFrameBufferPtr() + skip, size), out = pixels ?? new ArrayBuffer(size);
  new Uint8Array(out).set(screen);
  reply({ kind: 'frame', id, pixels: out, spent: performance.now() - start }, [out]);
}

scope.onmessage = ({ data }) => {
  if (data.kind === 'load') void load(data);
  else if (data.kind === 'run') run(data);
  else { wanted.delete(data.id); cores.get(data.id)?.core.free(); cores.delete(data.id); }
};
