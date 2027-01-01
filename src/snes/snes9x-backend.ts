import { closeAudio, takeAudio } from '../audio/early-audio';
import { listenToNode, type Listener } from '../audio/sound-tap';
import { makeLocalRoom } from '../saves/local-space';

export interface Snes9xBackend {
  /** player 預設 0（1P）；1 為 2P。 */
  setButton(button: number, pressed: boolean, player?: number): void;
  /** 快轉（libretro fast-forward）。 */
  setFastForward(active: boolean, ratio: number): void;
  saveState(): Uint8Array;
  loadState(state: Uint8Array): void;
  hasSaveMarker(marker: string): boolean;
  installSaveBootstrap(saveData: Uint8Array, rtcData: Uint8Array): Promise<boolean>;
  restoreSaveData(): void;
  syncSaveData(): Promise<void>;
  pause(): void;
  resume(): void;
  reset(): void;
  /** 旁聽遊戲的聲音；接不到就是 null。 */
  listen(hear: Listener): Promise<(() => void) | null>;
  stop(): Promise<void>;
}

export type EmulatorJsCore = 'snes' | 'nes' | 'genesis';

interface EmulatorJsFileSystem {
  analyzePath(path: string): { exists: boolean };
  readFile(path: string): Uint8Array;
  writeFile(path: string, data: Uint8Array): void;
  syncfs(populate: boolean, callback: (error?: unknown) => void): void;
}

interface EmulatorJsGameManager {
  simulateInput(player: number, button: number, value: number): void;
  restart(): void;
  saveSaveFiles(): void;
  loadSaveFiles(): void;
  getSaveFilePath(): string;
  FS: EmulatorJsFileSystem;
  toggleMainLoop(running: number): void;
  getState(): Uint8Array;
  loadState(state: Uint8Array): void;
  toggleFastForward?(active: number): void;
  setFastForwardRatio?(ratio: number): void;
}

interface EmulatorJsInstance {
  gameManager?: EmulatorJsGameManager;
  started?: boolean;
  volume?: number;
  setVolume?(volume: number): void;
  callEvent?(event: string): void;
  /** 核心用 OpenAL 出聲，gain 是總音量。 */
  Module?: { AL?: { currentCtx?: { gain?: AudioNode } } };
}

interface EmulatorJsWindow extends Window {
  EJS_emulator?: EmulatorJsInstance;
  AudioWorkletNode?: typeof AudioWorkletNode;
}

const START_TIMEOUT_MS = 30_000;
const TENGAI_MAKYO_ZERO_SRAM_MARKER = 'SPC7110 CHECK OK';
const TENGAI_MAKYO_ZERO_RTC_BYTES = [0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 15, 6, 221, 53, 119, 106] as const;
const SNES9X_SAVE_CACHE_PREFIX = 'snes9x-save-cache:';

interface Snes9xSaveCache {
  save: number[];
  rtc: number[] | null;
}

export function isTengaiMakyoZero(romName: string): boolean {
  return /天外魔境(?:[_\s-]*零|[_\s-]*zero)|tengai\s+makyou?\s+zero/i.test(romName);
}

export function hasSnes9xSaveMarker(saveData: Uint8Array, marker: string): boolean {
  const markerBytes = new TextEncoder().encode(marker);
  for (let start = 0; start <= saveData.length - markerBytes.length; start++) {
    if (markerBytes.every((value, index) => saveData[start + index] === value)) return true;
  }
  return false;
}

export function isUninitializedSnes9xSave(saveData: Uint8Array): boolean {
  return saveData.length === 0 || saveData.every(value => value === 0xAA);
}

function createTengaiMakyoZeroBootstrapSram(): Uint8Array {
  const saveData = new Uint8Array(0x2000).fill(0xFF);
  const markerBytes = new TextEncoder().encode(TENGAI_MAKYO_ZERO_SRAM_MARKER);
  saveData.set(markerBytes, saveData.length - markerBytes.length);
  return saveData;
}

function createTengaiMakyoZeroBootstrapRtc(): Uint8Array {
  return new Uint8Array(TENGAI_MAKYO_ZERO_RTC_BYTES);
}

function getSnes9xRtcPath(savePath: string): string {
  return savePath.replace(/\.srm$/i, '.rtc');
}

function getSnes9xSaveCacheKey(savePath: string): string {
  return `${SNES9X_SAVE_CACHE_PREFIX}${savePath}`;
}

function toCachedBytes(value: unknown): Uint8Array | null {
  if (!Array.isArray(value)) return null;
  const bytes = new Uint8Array(value.length);
  for (const [index, item] of value.entries()) {
    if (!Number.isInteger(item) || item < 0 || item > 0xFF) return null;
    bytes[index] = item;
  }
  return bytes;
}

/** @returns 有沒有存好；none 是這款遊戲沒有電池存檔，full 是 localStorage 放不下 */
function cacheSnes9xSaveData(gameManager: EmulatorJsGameManager): 'saved' | 'none' | 'full' {
  if (typeof localStorage === 'undefined') return 'none';

  try {
    const savePath = gameManager.getSaveFilePath();
    if (!gameManager.FS.analyzePath(savePath).exists) return 'none';
    const rtcPath = getSnes9xRtcPath(savePath);
    const rtcExists = gameManager.FS.analyzePath(rtcPath).exists;
    const cache: Snes9xSaveCache = {
      save: Array.from(gameManager.FS.readFile(savePath)),
      rtc: rtcExists ? Array.from(gameManager.FS.readFile(rtcPath)) : null,
    };
    localStorage.setItem(getSnes9xSaveCacheKey(savePath), JSON.stringify(cache));
    return 'saved';
  } catch (error) {
    console.warn('[Snes9x] SRAM fallback 快取失敗:', error);
    return 'full';
  }
}

function restoreSnes9xSaveData(gameManager: EmulatorJsGameManager): boolean {
  if (typeof localStorage === 'undefined') return false;

  try {
    const savePath = gameManager.getSaveFilePath();
    const cached = localStorage.getItem(getSnes9xSaveCacheKey(savePath));
    if (!cached) return false;
    const parsed = JSON.parse(cached) as Partial<Snes9xSaveCache>;
    const saveData = toCachedBytes(parsed.save);
    if (!saveData) return false;

    gameManager.FS.writeFile(savePath, saveData);
    const rtcData = toCachedBytes(parsed.rtc);
    if (rtcData) gameManager.FS.writeFile(getSnes9xRtcPath(savePath), rtcData);
    gameManager.loadSaveFiles();
    return true;
  } catch (error) {
    console.warn('[Snes9x] SRAM fallback 還原失敗:', error);
    return false;
  }
}

function syncFileSystem(fileSystem: EmulatorJsFileSystem): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    fileSystem.syncfs(false, error => {
      if (error) {
        reject(error instanceof Error ? error : new Error('Snes9x 儲存資料同步失敗'));
        return;
      }
      resolve();
    });
  });
}

function waitFor(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('遊戲載入已取消', 'AbortError'));
  return new Promise((resolve, reject) => {
    let timeout = 0;
    const onAbort = () => {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('遊戲載入已取消', 'AbortError'));
    };
    timeout = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function tapButton(
  backend: Snes9xBackend,
  button: number,
  signal?: AbortSignal,
): Promise<void> {
  backend.setButton(button, true);
  try {
    await waitFor(300, signal);
  } finally {
    backend.setButton(button, false);
  }
}

async function autoStartTengaiMakyoZero(
  backend: Snes9xBackend,
  signal?: AbortSignal,
): Promise<void> {
  const hasSaveMarker = backend.hasSaveMarker(TENGAI_MAKYO_ZERO_SRAM_MARKER);
  if (hasSaveMarker) return;

  const bootstrapInstalled = await backend.installSaveBootstrap(
    createTengaiMakyoZeroBootstrapSram(),
    createTengaiMakyoZeroBootstrapRtc(),
  );
  if (bootstrapInstalled) {
    backend.reset();
    await waitFor(3_000, signal);
    return;
  }

  await waitFor(5_000, signal);
  await tapButton(backend, 8, signal);
  await waitFor(6_000, signal);
  await backend.syncSaveData();
  backend.reset();

  await waitFor(5_000, signal);
  await tapButton(backend, 0, signal);
  await waitFor(2_000, signal);
  await backend.syncSaveData();
  backend.reset();
  await waitFor(5_000, signal);
}

function escapeInlineScript(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * 有特殊晶片、已經和 Snes9x 逐格比對過畫面和聲音的遊戲：SA-1、S-DD1、SPC7110 各一款，用自製核心跑。
 * 同樣晶片的其他遊戲還沒有比過，照舊用 Snes9x。
 */
const VERIFIED_CHIP_GAMES = ['SUPER MARIO RPG', 'Star Ocean', 'HU TENGAI MAKYO ZERO'];

/** 卡帶開頭的資料：遊戲名稱、記憶體怎麼排、什麼晶片、哪一區賣的。放在哪裡要看卡帶怎麼接線，三個地方都看。 */
function readHeaders(rom: Uint8Array): Array<{ title: string; mapMode: number | undefined; cartridgeType: number; region: number }> {
  const copierHeaderSize = rom.length % 0x8000 === 512 ? 512 : 0;
  return [0x7FC0, 0xFFC0, 0x40FFC0].map((offset) => {
    const header = rom.subarray(copierHeaderSize + offset, copierHeaderSize + offset + 0x20), [mapMode, cartridgeType, , , region] = header.subarray(21);
    return { title: String.fromCharCode(...header.subarray(0, 21)).trim(), mapMode, cartridgeType, region };
  });
}

export const snesTitles = (rom: Uint8Array): string[] => readHeaders(rom).map(({ title }) => title);

export function shouldUseSnes9x(rom: Uint8Array): boolean {
  for (const { title, mapMode, cartridgeType, region } of readHeaders(rom)) {
    if (VERIFIED_CHIP_GAMES.includes(title)) return false;
    if (mapMode !== undefined && (mapMode & 0x3F) === 0x23) return true;
    if ([0x43, 0x45, 0x13, 0x14, 0x15, 0x1A, 0xF5, 0xF9].includes(cartridgeType)) return true;
    // 歐洲版的主機一秒 50 格，自製核心只有 60 格的。
    if (title === 'SUPER MARIO KART' && region === 2) return true;
  }
  return false;
}

export function shouldForceLegacySnesCore(userAgent: string): boolean {
  const chromeVersion = /(?:Chrome|CriOS)\/(\d+)/i.exec(userAgent);
  return chromeVersion !== null && Number(chromeVersion[1]) < 91;
}

export function shouldUseDigitalArcadeDpad(userAgent: string, hasPointerEvents: boolean): boolean {
  if (!/Android/i.test(userAgent)) return false;
  const androidVersion = /Android\s+(\d+)/i.exec(userAgent);
  const chromeVersion = /(?:Chrome|CriOS)\/(\d+)/i.exec(userAgent);
  return !hasPointerEvents
    || (androidVersion !== null && Number(androidVersion[1]) <= 8)
    || (chromeVersion !== null && Number(chromeVersion[1]) < 91);
}

export function getSnes9xUnsupportedReason(
  userAgent: string,
  deviceMemory: number | undefined,
  hasWebAssembly: boolean,
): string | null {
  if (!hasWebAssembly) return '此瀏覽器不支援 WebAssembly，無法啟動 SFC 核心。';
  if (/Android/i.test(userAgent) && deviceMemory !== undefined && deviceMemory <= 1) {
    return `裝置回報僅 ${deviceMemory} GB 記憶體，無法穩定啟動 SFC 核心。`;
  }
  const chromeVersion = /Chrome\/(\d+)/i.exec(userAgent);
  if (/Android/i.test(userAgent) && chromeVersion !== null && Number(chromeVersion[1]) < 61) {
    return 'Android 瀏覽器版本過舊，無法啟動 SFC 核心，請更新瀏覽器。';
  }
  return null;
}

export async function startSnes9xBackend(
  host: HTMLElement,
  rom: ArrayBuffer,
  romName: string,
  core: EmulatorJsCore = 'snes',
  signal?: AbortSignal,
): Promise<Snes9xBackend> {
  const navigatorWithMemory = navigator as Navigator & { deviceMemory?: number };
  const unsupportedReason = getSnes9xUnsupportedReason(
    navigator.userAgent,
    navigatorWithMemory.deviceMemory,
    typeof WebAssembly !== 'undefined',
  );
  if (unsupportedReason) throw new Error(unsupportedReason);

  const runtimeUrl = new URL(`${import.meta.env.BASE_URL}emulatorjs/data/loader.js`, window.location.href).href;
  const dataPath = new URL(`${import.meta.env.BASE_URL}emulatorjs/data/`, window.location.href).href;
  const forceLegacyCore = shouldForceLegacySnesCore(navigator.userAgent);
  const romBlob = new Blob([rom], { type: 'application/octet-stream' });
  const romUrl = URL.createObjectURL(romBlob);
  const iframe = document.createElement('iframe');
  iframe.id = 'snes9x-screen';
  iframe.title = `${core === 'genesis' ? 'Mega Drive' : core === 'nes' ? 'NES' : 'Snes9x'} game screen`;
  iframe.allow = 'autoplay; fullscreen; gamepad';
  iframe.style.aspectRatio = core === 'genesis' ? '320 / 224' : '256 / 224';
  // 核心要開音效時，拿到點遊戲當下就開好的那一個；iPhone 上就不必再點一次畫面。
  const audioContext = takeAudio();
  Object.assign(iframe, { earlyAudio: audioContext });
  iframe.srcdoc = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body,#game{width:100%;height:100%;margin:0;overflow:hidden;background:#000}
.ejs_parent{width:100%!important;height:100%!important;min-height:0!important}
.ejs_game,.ejs_canvas_parent,.ejs_canvas{width:100%!important;height:100%!important}
.ejs_canvas{object-fit:contain}
.ejs_virtualGamepad_parent,.ejs_virtualGamepad_open,.ejs_menu_bar,.ejs_context_menu,.ejs_settings_parent{display:none!important}
</style></head><body><div id="game"></div><script>
window.addEventListener('unhandledrejection',event=>{
const reason=event.reason;
if(reason&&reason.name==='NotAllowedError'&&/wake\s*lock|WakeLock/i.test(reason.message||''))event.preventDefault();
});
const OwnAudioContext=window.AudioContext||window.webkitAudioContext;
let earlyAudio=window.frameElement&&window.frameElement.earlyAudio;
if(earlyAudio){
const EarlyAudioContext=function(options){
const context=earlyAudio;
earlyAudio=null;
return context&&context.state!=='closed'?context:new OwnAudioContext(options);
};
EarlyAudioContext.prototype=OwnAudioContext.prototype;
window.AudioContext=window.webkitAudioContext=EarlyAudioContext;
}
window.EJS_player='#game';
window.EJS_core=${escapeInlineScript(core === 'genesis' ? 'segaMD' : core)};
window.EJS_gameUrl=${escapeInlineScript(romUrl)};
window.EJS_gameName=${escapeInlineScript(romName)};
window.EJS_pathtodata=${escapeInlineScript(dataPath)};
window.EJS_startOnLoaded=true;
window.EJS_DEBUG_XX=true;
window.EJS_threads=false;
window.EJS_forceLegacyCores=${forceLegacyCore};
window.EJS_disableAutoLang=true;
window.EJS_language='en-US';
const normalizePromptText=value=>String(value||'').replace(/\\s+/g,' ').trim();
const updateAudioResumePrompt=()=>{
document.querySelectorAll('.ejs_popup_container').forEach(popup=>{
const button=Array.from(popup.querySelectorAll('button')).find(candidate=>normalizePromptText(candidate.textContent)==='Click to resume Emulator');
if(!button)return;
const title=popup.querySelector('h4');
if(normalizePromptText(title?.textContent)==='undefined'){
title.style.display='none';
title.textContent='';
}
button.textContent='點擊畫面開始遊戲';
});
};
const popupObserver=new MutationObserver(updateAudioResumePrompt);
popupObserver.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
updateAudioResumePrompt();
let promptPolls=0;
const promptPoll=window.setInterval(()=>{
updateAudioResumePrompt();
if(++promptPolls>=600)window.clearInterval(promptPoll);
},50);
const forwardHold=(event,pressed)=>{
if(event.code!=='Tab')return;
const action='fast-forward';
event.preventDefault();
if(pressed&&event.repeat)return;
window.parent.postMessage({source:'h5-emu-snes9x-shortcut',action,pressed},window.parent.location.origin);
};
window.addEventListener('keyup',event=>forwardHold(event,false),true);
window.addEventListener('keydown',event=>{
forwardHold(event,true);
if((event.code==='KeyM'||event.code==='F1'||event.code==='F6'||event.code==='Escape')&&!event.repeat&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey){
event.preventDefault();
window.parent.postMessage({source:'h5-emu-snes9x-shortcut',action:'key',code:event.code,key:event.key},window.parent.location.origin);
return;
}
const saveSlot=event.shiftKey&&/^F[1-4]$/.test(event.key)?Number(event.key.slice(1)):event.key==='F5'?0:null;
const loadSlot=event.ctrlKey&&/^[1-4]$/.test(event.key)?Number(event.key):event.key==='F7'?0:null;
const action=saveSlot!==null?'save':loadSlot!==null?'load':null;
if(action===null)return;
event.preventDefault();
event.stopPropagation();
window.parent.postMessage({source:'h5-emu-snes9x-shortcut',action,slot:action==='save'?saveSlot:loadSlot},window.parent.location.origin);
},true);
</script><script src=${escapeInlineScript(runtimeUrl)}></script></body></html>`;
  host.appendChild(iframe);

  let disposed = false;
  let romUrlRevoked = false;
  const revokeRomUrl = () => {
    if (romUrlRevoked) return;
    romUrlRevoked = true;
    URL.revokeObjectURL(romUrl);
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    (iframe.contentWindow as EmulatorJsWindow | null)?.EJS_emulator?.callEvent?.('exit');
    iframe.remove();
    closeAudio(audioContext);
    revokeRomUrl();
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error(`${core === 'genesis' ? 'Mega Drive' : core === 'nes' ? 'NES' : 'Snes9x'} 核心啟動逾時`));
      }, START_TIMEOUT_MS);
      const poll = window.setInterval(() => {
        const emulator = (iframe.contentWindow as EmulatorJsWindow | null)?.EJS_emulator;
        if (emulator?.gameManager && emulator.started) {
          cleanup();
          resolve();
        }
      }, 50);
      const onError = () => {
        cleanup();
        reject(new Error(`${core === 'genesis' ? 'Mega Drive' : core === 'nes' ? 'NES' : 'Snes9x'} runtime 載入失敗`));
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException('遊戲載入已取消', 'AbortError'));
      };
      const cleanup = () => {
        window.clearTimeout(timeout);
        window.clearInterval(poll);
        iframe.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      iframe.addEventListener('error', onError);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
  } catch (error) {
    dispose();
    throw error;
  }
  revokeRomUrl();

  const getEmulator = (): EmulatorJsInstance | undefined =>
    (iframe.contentWindow as EmulatorJsWindow | null)?.EJS_emulator;
  let mainLoopRunning = true;

  // EmulatorJS 預設只開一半音量，還會記在瀏覽器裡（只改預設值，玩過的人不會變）。每次都開到底，才和其他主機一樣大聲。
  const emulatorAtStart = getEmulator();
  if (emulatorAtStart?.setVolume) {
    emulatorAtStart.volume = 1;
    emulatorAtStart.setVolume(1);
  }

  const backend: Snes9xBackend = {
    setButton(button, pressed, player = 0) {
      getEmulator()?.gameManager?.simulateInput(player, button, pressed ? 1 : 0);
    },
    setFastForward(active, ratio) {
      const gameManager = getEmulator()?.gameManager;
      if (!gameManager?.toggleFastForward) return;
      try {
        gameManager.setFastForwardRatio?.(ratio);
        gameManager.toggleFastForward(active ? 1 : 0);
      } catch (error) {
        console.warn('[EmulatorJS] 快轉切換失敗:', error);
      }
    },
    saveState() {
      const emulator = getEmulator();
      const gameManager = emulator?.gameManager;
      if (!gameManager) throw new Error('Snes9x 尚未準備好即時存檔');
      const wasRunning = mainLoopRunning;
      if (wasRunning) gameManager.toggleMainLoop(0);
      try {
        const state = gameManager.getState();
        if (!state || state.length === 0) throw new Error('Snes9x 尚未準備好即時存檔');
        return new Uint8Array(state);
      } finally {
        if (wasRunning) gameManager.toggleMainLoop(1);
      }
    },
    loadState(state) {
      const emulator = getEmulator();
      const gameManager = emulator?.gameManager;
      if (!gameManager) throw new Error('Snes9x 尚未準備好即時讀檔');
      if (state.length === 0) throw new Error('Snes9x 即時讀檔資料為空');
      const wasRunning = mainLoopRunning;
      if (wasRunning) gameManager.toggleMainLoop(0);
      try {
        gameManager.loadState(new Uint8Array(state));
      } finally {
        if (wasRunning) gameManager.toggleMainLoop(1);
      }
    },
    hasSaveMarker(marker) {
      const gameManager = getEmulator()?.gameManager;
      if (!gameManager) return false;
      try {
        const path = gameManager.getSaveFilePath();
        if (!gameManager.FS.analyzePath(path).exists) return false;
        return hasSnes9xSaveMarker(gameManager.FS.readFile(path), marker);
      } catch {
        return false;
      }
    },
    async installSaveBootstrap(saveData, rtcData) {
      const gameManager = getEmulator()?.gameManager;
      if (!gameManager) throw new Error('Snes9x 尚未準備好載入初始化存檔');
      const savePath = gameManager.getSaveFilePath();
      const rtcPath = savePath.replace(/\.srm$/i, '.rtc');
      try {
        const saveExists = gameManager.FS.analyzePath(savePath).exists;
        const rtcExists = gameManager.FS.analyzePath(rtcPath).exists;
        if (saveExists) {
          const currentSave = gameManager.FS.readFile(savePath);
          if (!isUninitializedSnes9xSave(currentSave)) return false;
        } else if (rtcExists) {
          return false;
        }
        gameManager.FS.writeFile(savePath, new Uint8Array(saveData));
        gameManager.FS.writeFile(rtcPath, new Uint8Array(rtcData));
        gameManager.loadSaveFiles();
        const cache = cacheSnes9xSaveData(gameManager);
        try {
          await syncFileSystem(gameManager.FS);
        } catch (error) {
          if (cache !== 'saved') throw error;
          console.warn('[Snes9x] IDBFS bootstrap 同步不可用，已改用 localStorage fallback');
        }
        return true;
      } catch {
        return false;
      }
    },
    async syncSaveData() {
      const gameManager = getEmulator()?.gameManager;
      if (!gameManager) throw new Error('Snes9x 尚未準備好儲存資料');
      gameManager.saveSaveFiles();
      const cache = cacheSnes9xSaveData(gameManager);
      try {
        await syncFileSystem(gameManager.FS);
      } catch (error) {
        if (cache !== 'saved') throw error;
        console.warn('[Snes9x] IDBFS 同步不可用，已保留 localStorage fallback');
        return;
      }
      if (cache !== 'full') return;
      // 開遊戲時 localStorage 那一份優先；放不下新的，留在那裡的就是舊進度，要拿掉才會讀到剛寫好的。
      localStorage.removeItem(getSnes9xSaveCacheKey(gameManager.getSaveFilePath()));
      // 騰出空間就再放一次：備份檔只看得到 localStorage 這一份。
      if (await makeLocalRoom(true) > 0) cacheSnes9xSaveData(gameManager);
    },
    restoreSaveData() {
      const gameManager = getEmulator()?.gameManager;
      if (gameManager) restoreSnes9xSaveData(gameManager);
    },
    pause() {
      const gameManager = getEmulator()?.gameManager;
      if (!gameManager) return;
      mainLoopRunning = false;
      gameManager.toggleMainLoop(0);
    },
    resume() {
      const gameManager = getEmulator()?.gameManager;
      if (!gameManager) return;
      mainLoopRunning = true;
      gameManager.toggleMainLoop(1);
    },
    reset() {
      getEmulator()?.gameManager?.restart();
    },
    async listen(hear) {
      const out = getEmulator()?.Module?.AL?.currentCtx?.gain, Worklet = (iframe.contentWindow as EmulatorJsWindow | null)?.AudioWorkletNode;
      return out && Worklet ? listenToNode(out, hear, Worklet) : null;
    },
    async stop() {
      try {
        await backend.syncSaveData();
      } catch (error) {
        console.warn('[Snes9x] 停止核心時儲存 SRAM 發生問題:', error);
      } finally {
        dispose();
      }
    },
  };

  try {
    backend.restoreSaveData();
    if (core === 'snes' && isTengaiMakyoZero(romName)) {
      await autoStartTengaiMakyoZero(backend, signal);
    }
  } catch (error) {
    await backend.stop();
    throw error;
  }

  return backend;
}