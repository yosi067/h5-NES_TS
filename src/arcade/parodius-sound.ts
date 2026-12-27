/**
 * 《瘋狂大射擊》存檔時漏掉的音效晶片（K053260）。
 *
 * 這一版 FBNeo 存這款遊戲時忘了這顆晶片（官方 2021 年補上了，npm 套件還是舊的）。主程式送出音效後
 * 會等晶片說「有空了」；關掉重開再讀檔，等到的是開機時的舊答案，就一直等下去，畫面停住。
 *
 * 這裡把晶片的狀態接在存檔最後面，讀檔時放回去。FBNeo 不看後面多出來的東西，舊版網站也讀得了新存檔。
 */

/** 晶片在核心記憶體裡的排法（一格 4 位元組）：模式、48 個暫存器、音效檔的位址和長度、對照表、四個聲道、音量和左右。 */
const SOUND_END = 50, OUTPUT = 96;
/** 要存的兩段。中間那三格是位址，每次開遊戲都可能不一樣，不能存。 */
const PARTS = [[0, 49], [52, OUTPUT]] as const;
const LENGTH = PARTS.reduce((sum, [from, to]) => sum + (to - from) * 4, 0);
/** 接在存檔最後面，表示前面那一段是晶片的狀態。 */
const MARK = new TextEncoder().encode('K053260:');

/** 音效檔最後一個位置；音量左右都是 0.7、一路給左邊一路給右邊。整個記憶體只有這顆晶片長這樣。 */
const LAST_SOUND_BYTE = 0x7ffff, SETTINGS = [0x66666666, 0x3fe66666, 0x66666666, 0x3fe66666, 1, 2];

/** 晶片放在記憶體的第幾格；找不到是 -1。 */
export function findSoundChip(memory: Int32Array): number {
  for (let i = memory.indexOf(LAST_SOUND_BYTE); i >= 0; i = memory.indexOf(LAST_SOUND_BYTE, i + 1)) {
    const chip = i - SOUND_END;
    if (chip >= 0 && SETTINGS.every((value, n) => memory[chip + OUTPUT + n] === value)) return chip;
  }
  return -1;
}

/** 以前存的檔沒有晶片的狀態，就當作剛開好機：有空、沒有在出聲。模式和左右只有開機時會設，要一起補。 */
function idleChip(): Int32Array {
  const chip = new Int32Array(LENGTH / 4), registers = 1, channels = PARTS[0][1];
  chip[0] = chip[registers + 0x2f] = 6;
  chip[registers + 2] = 0x80;
  chip[registers + 0x2c] = chip[registers + 0x2d] = 4 << 3 | 4;
  // 每個聲道 11 格：第 1 格是長度，留 1 才會馬上播完；第 6 格是左右，4 是正中間。
  for (let i = channels; i < chip.length; i += 11) { chip[i + 1] = 1; chip[i + 6] = 4; }
  return chip;
}

/** 把晶片的狀態接在存檔後面。 */
export function addSoundChip(state: Uint8Array, memory: Int32Array, chip: number): Uint8Array {
  const whole = new Uint8Array(state.length + LENGTH + MARK.length);
  whole.set(state);
  let at = state.length;
  for (const [from, to] of PARTS) {
    whole.set(new Uint8Array(memory.buffer, (chip + from) * 4, (to - from) * 4), at);
    at += (to - from) * 4;
  }
  whole.set(MARK, at);
  return whole;
}

/** FBNeo 讀完存檔之後，把晶片的狀態放回去。 */
export function restoreSoundChip(state: Uint8Array, memory: Int32Array, chip: number): void {
  const mark = state.length - MARK.length, from = mark - LENGTH;
  const saved = from >= 0 && MARK.every((byte, i) => state[mark + i] === byte);
  const words = saved ? new Int32Array(state.slice(from, mark).buffer) : idleChip();
  let at = 0;
  for (const [start, end] of PARTS) {
    memory.set(words.subarray(at, at + end - start), chip + start);
    at += end - start;
  }
}
