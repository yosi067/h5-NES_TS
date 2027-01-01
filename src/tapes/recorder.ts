/**
 * 遊戲錄音帶的錄音鍵：F6、選單或 3D 畫面上方的「錄音」。錄的是遊戲原本的聲音，包含音效。
 * 遊戲暫停（開選單、切到別的分頁）時跟著停，錄好的帶子不會中間空一段。
 */
import { runtime } from '../app/runtime';
import { getActiveBackend } from '../backends/registry';
import { showToast } from '../ui/dialogs';
import { clockText, TAPE_SECONDS, TapeWriter } from './tape-sound';
import { TAPE_LIMIT, tapes } from './tape-store';

interface Session { writer: TapeWriter; file: string; title: string; stopListening: () => void; timer: number }

let session: Session | null = null;
/** 接線要等一下，期間又按了一次就不接了。 */
let turn = 0, starting = false;
const watchers = new Set<(on: boolean) => void>();

export const isRecording = (): boolean => session !== null;

/** 開始或停止錄音時通知；@returns 不再通知 */
export function watchRecorder(watcher: (on: boolean) => void): () => void { watchers.add(watcher); return () => { watchers.delete(watcher); }; }
const changed = (): void => { for (const watcher of watchers) watcher(session !== null); };


// ---- 錄音中的小燈 ----

let light: HTMLButtonElement | null = null;

function showLight(): void {
  if (!light) {
    light = document.createElement('button');
    light.type = 'button';
    light.className = 'tape-light';
    light.title = '停止錄音（F6）';
    light.append(document.createElement('i'), document.createElement('span'));
    light.addEventListener('click', () => { light!.blur(); void stopRecording(); });
    document.body.appendChild(light);
  }
  light.hidden = !session;
  if (!session) return;
  const text = clockText(session.writer.seconds), label = light.querySelector('span')!;
  if (label.textContent === text) return;
  label.textContent = text;
  light.setAttribute('aria-label', `錄音中 ${text}，點一下停止`);
}


export async function startRecording(): Promise<void> {
  if (session || starting) return;
  if (!runtime.gameSessionActive) { showToast('先開始一款遊戲才能錄音'); return; }
  const mine = ++turn;
  starting = true;
  try {
    await tapes.open();
    if (tapes.full) { showToast(`錄音帶最多放 ${TAPE_LIMIT} 卷：先到 3D 收藏室的電腦桌丟掉一卷`, true); return; }
    const writer = new TapeWriter();
    const stopListening = await getActiveBackend().listen((samples, channels, rate) => {
      if (session?.writer === writer && runtime.isRunning && writer.push(samples, channels, rate)) void stopRecording();
    }).catch((error) => { console.warn('[錄音帶] 接不到聲音:', error); return null; });
    // 等待期間離開遊戲或又按了一次。
    if (mine !== turn || !runtime.gameSessionActive) { stopListening?.(); return; }
    if (!stopListening) { showToast('現在錄不到遊戲的聲音'); return; }
    session = { writer, stopListening, file: runtime.currentCatalogFile, title: runtime.currentGameTitle || runtime.currentRomFilename.replace(/\.[^.]+$/, ''), timer: window.setInterval(showLight, 250) };
  } finally { starting = false; }
  showLight();
  changed();
}


/** 停下來並存成一卷；沒有在錄就不做事。離開遊戲時要在拆掉核心之前呼叫。 */
export async function stopRecording(): Promise<void> {
  turn++;
  const ended = session;
  if (!ended) return;
  session = null;
  window.clearInterval(ended.timer);
  ended.stopListening();
  showLight();
  changed();
  const sound = ended.writer.finish();
  if (!sound) { showToast(ended.writer.seconds ? '錄得太短，沒有留下來' : '沒有錄到聲音'); return; }
  const { kept } = await tapes.add({ ...sound, file: ended.file, title: ended.title, at: Date.now() });
  const full = sound.seconds >= TAPE_SECONDS ? '錄滿一卷了' : '錄好了';
  showToast(kept ? `${full}（${clockText(sound.seconds)}），到 3D 收藏室的電腦桌就能聽` : `${full}，但這個瀏覽器存不下來，關掉網頁就會不見`, true);
}


export function toggleRecording(): void { void (session ? stopRecording() : startRecording()); }
