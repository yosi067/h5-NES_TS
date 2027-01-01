/**
 * 載入遊戲（伺服器或本機檔案）與返回大廳。
 */
import { getRomAssetUrl } from '../rom-assets';
import JSZip from 'jszip';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { isAbortError, throwIfSignalAborted } from '../app/async';
import { clearAudioQueue } from '../audio/audio-output';
import { dropAudio, opensOwnAudio, prepareAudio } from '../audio/early-audio';
import { isSnes9xActive } from '../backends/active';
import { stopSnes9xBackend } from '../backends/emulatorjs/emulatorjs-backend';
import { startFbNeoGame, stopFbNeoBackend } from '../backends/fbneo/fbneo-backend';
import { isFbNeoArcadeRomName } from '../backends/fbneo/fbneo-games';
import { stopEmulation } from '../backends/lifecycle';
import { stopN64Backend } from '../backends/n64/n64-backend';
import { resetWasmCore, startGame } from '../backends/native/native-core';
import { detectRomSystem, getRomCatalogEntry, getRomDisplayName } from '../catalog/machines';
import { resetSpeedControls } from '../features/speed';
import { stopRecording } from '../tapes/recorder';
import { startLobbyCrtPreview, stopLobbyCrtPreview } from '../lobby/crt-preview';
import { renderMachineSelector, romCatalog } from '../lobby/lobby-view';
import { autosaveNow, hideResumeBanner } from '../saves/autosave';
import { saveSram } from '../saves/sram';
import { gameHold } from './auto-pause';
import { syncBackButton } from './back-button';
import { endGameSession } from './game-session';
import { touchControls } from '../ui/controller-layout';
import { showAppAlert, showAppConfirm } from '../ui/dialogs';
import { cancelPendingGameLoad, hideGameLoading, readResponseWithProgress, showGameLoading, showLoadCancel, updateGameLoading, updateGameLoadingProgress } from '../ui/loading-overlay';
import { updateIOSInstallHint } from '../ui/responsive';

const CONSOLE_ROM = /\.(nes|smc|sfc|fig|gb|gbc|gg|sms|md|gen|smd|z64|n64|v64)$/i;

/** ZIP 裡的第一個家用主機遊戲；街機的 ZIP 裡只有晶片資料，會回傳 null。 */
function findConsoleRom(zip: JSZip): JSZip.JSZipObject | null {
  return Object.values(zip.files).find((entry) => !entry.dir && CONSOLE_ROM.test(entry.name)) ?? null;
}


async function unpackConsoleRom(entry: JSZip.JSZipObject, loadingSequence: number): Promise<{ name: string; data: ArrayBuffer }> {
  const data = await entry.async('arraybuffer', ({ percent }) => {
    updateGameLoadingProgress(loadingSequence, percent, `正在解壓縮遊戲檔案… ${Math.round(percent)}%`);
  });
  return { name: entry.name.split('/').pop() || entry.name, data };
}


/** 還在下載或解壓縮時，把這一局的資料改回載入之前；開始啟動模擬器之後就不能反悔了。 */
let undoGameLoad: (() => void) | null = null;


function beginGameLoad(): AbortController {
  // 前一款還沒下載完就換別款：以真正在玩的那一局為準。
  undoGameLoad?.();
  const { gameSessionActive, currentCatalogFile, currentGameTitle } = runtime;
  undoGameLoad = () => Object.assign(runtime, { gameSessionActive, currentCatalogFile, currentGameTitle });
  showLoadCancel(true);
  if (runtime.gameSessionActive) {
    // 遊戲中改載入另一款：先同步擷取自動存檔，再拆掉目前核心。
    void autosaveNow();
    void stopRecording();
    online.onEnd?.();
    runtime.gameSessionActive = false;
    hideResumeBanner();
    resetSpeedControls();
  }
  runtime.gameLoadAbortController?.abort();
  runtime.gameLoadAbortController = new AbortController();
  return runtime.gameLoadAbortController;
}


/** 遊戲檔到手了：接下來會拆掉原本的核心，不能再取消。 */
function beginEmulator(loadingSequence: number): void {
  undoGameLoad = null;
  online.borrowed = online.borrowNext;
  showLoadCancel(false);
  updateGameLoading(loadingSequence, '正在啟動模擬器…');
}


function endGameLoad(loadController: AbortController, loadingSequence: number): void {
  if (runtime.gameLoadAbortController === loadController) {
    runtime.gameLoadAbortController = null;
    undoGameLoad = null;
    dropAudio();
  }
  if (loadingSequence > 0) hideGameLoading(loadingSequence);
  syncBackButton();
}


/** 取消還在下載或解壓縮的遊戲，回到原本的地方；原本在玩的那一局不受影響。 */
export function cancelGameDownload(): void {
  if (!undoGameLoad) return;
  undoGameLoad();
  undoGameLoad = null;
  cancelPendingGameLoad();
  dropAudio();
  syncBackButton();
}


/**
 * 從伺服器載入 ROM（支援 ZIP）
 */
export async function loadRomFromServer(filename: string): Promise<void> {
  const loadController = beginGameLoad();
  runtime.currentCatalogFile = filename;
  const rom = getRomCatalogEntry(filename);
  if (opensOwnAudio(detectRomSystem(rom))) prepareAudio();
  runtime.currentGameTitle = getRomDisplayName(rom);
  let loadingSequence = 0;
  try {
    loadingSequence = await showGameLoading(rom.name, '正在下載遊戲檔案…');
    syncBackButton();
    // 使用 Vite 的 BASE_URL 確保在 GitHub Pages 等子目錄部署時路徑正確
    const baseUrl = import.meta.env.BASE_URL;
    const response = await fetch(getRomAssetUrl(baseUrl, filename, rom.rev), { signal: loadController.signal });
    if (!response.ok) {
      throw new Error(`無法載入 ROM: ${filename}`);
    }
    
    const buffer = await readResponseWithProgress(response, loadingSequence);
    throwIfSignalAborted(loadController.signal);
    const lower = filename.toLowerCase();

    // 檔名和街機一樣的家用主機遊戲（例如 FC 的 1943.zip）以目錄登記的主機為準。
    if (isFbNeoArcadeRomName(filename) && detectRomSystem(rom) === 'arcade') {
      beginEmulator(loadingSequence);
      runtime.currentRomFilename = filename;
      await startFbNeoGame(filename, buffer, loadingSequence, loadController.signal);
      return;
    }

    if (lower.endsWith('.zip')) {
      // 解壓 ZIP
      updateGameLoading(loadingSequence, '正在解壓縮遊戲檔案…');
      const romFile = findConsoleRom(await JSZip.loadAsync(buffer));
      if (!romFile) {
        await showAppAlert('ZIP 檔案中找不到遊戲 ROM');
        return;
      }

      const unpacked = await unpackConsoleRom(romFile, loadingSequence);
      throwIfSignalAborted(loadController.signal);
      beginEmulator(loadingSequence);
      runtime.currentRomFilename = unpacked.name;
      await startGame(unpacked.data, loadController.signal);
    } else {
      beginEmulator(loadingSequence);
      runtime.currentRomFilename = filename;
      await startGame(buffer, loadController.signal);
    }
  } catch (error) {
    if (isAbortError(error)) return;
    console.error('載入 ROM 失敗:', error);
    await showAppAlert('載入遊戲失敗，請重試');
  } finally {
    endGameLoad(loadController, loadingSequence);
  }
}


/**
 * 從檔案載入 ROM（支援 ZIP）
 */
export async function loadRomFromFile(file: File): Promise<void> {
  const loadController = beginGameLoad();
  runtime.currentCatalogFile = '';
  const rom = getRomCatalogEntry(file.name, file.name);
  // ZIP 要解開才知道是哪一台，有些超任遊戲也會改用 Snes9x；用不到的話，載入完就關掉。
  if (opensOwnAudio(detectRomSystem(rom)) || /\.(zip|smc|sfc|fig)$/i.test(file.name)) prepareAudio();
  runtime.currentGameTitle = getRomDisplayName(rom).replace(/\.[^.]+$/, '');
  let loadingSequence = 0;
  try {
    loadingSequence = await showGameLoading(rom.name, '正在讀取遊戲檔案…');
    syncBackButton();
    const lower = file.name.toLowerCase();
    let buffer: ArrayBuffer;
    let romName = file.name;

    if (lower.endsWith('.zip')) {
      const zipBuffer = await file.arrayBuffer();
      throwIfSignalAborted(loadController.signal);
      updateGameLoading(loadingSequence, '正在解壓縮遊戲檔案…');
      const romFile = findConsoleRom(await JSZip.loadAsync(zipBuffer));
      throwIfSignalAborted(loadController.signal);
      if (!romFile && isFbNeoArcadeRomName(file.name)) {
        beginEmulator(loadingSequence);
        runtime.currentRomFilename = file.name;
        await startFbNeoGame(file.name, zipBuffer, loadingSequence, loadController.signal);
        return;
      }
      if (!romFile) {
        await showAppAlert('ZIP 檔案中找不到遊戲 ROM');
        return;
      }

      // 用 ZIP 裡的實際檔名判斷主機。
      ({ name: romName, data: buffer } = await unpackConsoleRom(romFile, loadingSequence));
      throwIfSignalAborted(loadController.signal);
    } else {
      buffer = await file.arrayBuffer();
      throwIfSignalAborted(loadController.signal);
    }

    beginEmulator(loadingSequence);
    runtime.currentRomFilename = romName;
    await startGame(buffer, loadController.signal);
  } catch (error) {
    if (isAbortError(error)) return;
    console.error('載入 ROM 失敗:', error);
    await showAppAlert('載入遊戲失敗，請重試');
  } finally {
    endGameLoad(loadController, loadingSequence);
  }
}


/**
 * 隱藏 ROM 選擇器
 */
export function hideRomSelector(): void {
  stopLobbyCrtPreview();
  if (runtime.romSelector) runtime.romSelector.style.display = 'none';
  if (runtime.gameboyShell) runtime.gameboyShell.style.removeProperty('display');
  document.body.classList.add('game-active');
  updateIOSInstallHint();
  syncBackButton();
}


/**
 * 顯示 ROM 選擇器
 */
export async function showRomSelector(): Promise<void> {
  undoGameLoad = null;
  cancelPendingGameLoad();
  dropAudio();
  await endGameSession();
  if (!isSnes9xActive()) saveSram();
  stopEmulation();
  await stopN64Backend();
  await stopSnes9xBackend();
  stopFbNeoBackend();
  resetWasmCore();
  clearAudioQueue();
  online.borrowed = false;
  runtime.currentN64RomData = null;
  touchControls?.releaseAll();
  runtime.powerLed?.classList.remove('on');
  if (romCatalog.length > 0) renderMachineSelector();
  if (runtime.romSelector) runtime.romSelector.style.display = 'flex';
  if (runtime.gameboyShell) runtime.gameboyShell.style.display = 'none';
  document.body.classList.remove('game-active', 'screen-shrunk');
  updateIOSInstallHint();
  syncBackButton();
  void startLobbyCrtPreview();
}


export async function confirmReturnToMachineMenu(): Promise<void> {
  // 還在考慮的時候遊戲先停著，選「否」就接著玩。
  const letGo = gameHold.hold();
  try {
    if (await showAppConfirm('是否返回遊戲主機選單')) await showRomSelector();
  } finally {
    letGo();
  }
}
