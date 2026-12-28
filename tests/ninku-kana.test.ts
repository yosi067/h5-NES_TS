/**
 * 《忍空》的翻譯版把平假名改畫成英文字母，卻只翻了開頭的旁白。
 * 核心補回平假名之後，英文旁白和日文對話要同時讀得出來。
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EmuWasm, initSync } from '../src/wasm/nes_wasm.js';

const ROM = 'roms/Ninku (Japan) [T-En by Some Good Shit Translations v0.1] [i].gg';
const START = 3;

/** of war, */
const COMMA = [
  '#.....#...###....#..###.....',
  '#..#..#......#...#.#........',
  '#..#..#...####...##.........',
  '#.#.#.#..#...#...#.........#',
  '.#...#....#####..#.........#',
  '..........................#.',
];
/** Ninkū. */
const LONG_U = [
  '#.....#..................#............',
  '##....#....#.............#.......#####',
  '#.#...#...........####...#...##.......',
  '#..#..#....#......#...#..#.##....#...#',
  '#...#.#....#......#...#..##......#...#',
  '#....##....#......#...#..#.##....#...#',
  '#.....#....#......#...#..#...##...####',
];
/** aren't */
const APOSTROPHE = [
  '..................................#..........',
  '..................................#.......#..',
  '.###....#..###...####....####....#......#####',
  '....#...#.#.....#....#...#...#............#..',
  '.####...##......######...#...#............#..',
  '#...#...#.......#........#...#............#..',
  '.#####..#........#####...#...#.............##',
];
/** どこだろうなあ。 */
const KANA = [
  '.....#.#.............#.#....................................',
  '.....#.#.............#.#....................................',
  '.#...............#.......#####....###.....#.......#.........',
  '.#.......#####..#####.......#...........####.#..######......',
  '.#..##...........#.........#.....#####...#....#...#.........',
  '..##.............#.####...####..#.....#..#..#....#####......',
  '.#.......#.......#.......#....#.......#.#...#...#.#.#.#.....',
  '#.......#.......#..#....#.....#......#....###...#.##..#...#.',
  '#.......#.......#..#..........#.....#....#..##..#.#...#..#.#',
  '.#####...######.#...###....###...###......##..#..#..##....#.',
];

/** 畫面上有沒有這幾個字，不管在哪裡 */
function shows(core: EmuWasm, text: string[]): boolean {
  const { buffer } = core.getWasmMemory() as WebAssembly.Memory;
  const pixels = new Uint32Array(buffer, core.getFrameBufferPtr(), core.getFrameBufferLen() / 4);
  const width = core.getScreenWidth();
  const rows = Array.from({ length: core.getScreenHeight() }, (_, y) =>
    Array.from(pixels.subarray(y * width, (y + 1) * width), (color) => ((color & 0xffffff) === 0xffffff ? '#' : '.')).join(''));
  return rows.some((row, y) => {
    for (let x = row.indexOf(text[0]); x >= 0; x = row.indexOf(text[0], x + 1)) {
      if (text.every((line, below) => rows[y + below]?.startsWith(line, x))) return true;
    }
    return false;
  });
}

it('忍空：旁白是英文，地圖上的對話是日文', () => {
  initSync({ module: readFileSync('src/wasm/nes_wasm_bg.wasm') });
  const core = new EmuWasm();
  expect(core.loadGgRom(new Uint8Array(readFileSync(ROM)))).toBe(true);
  const seen = new Set<string[]>();
  for (let frame = 0; frame < 6700; frame++) {
    // 第一次按開始跳過片頭，第二次選 NEW GAME
    core.setButton(0, START, (frame >= 1700 && frame < 1705) || (frame >= 2200 && frame < 2205));
    core.frame();
    core.consumeAudioSamples();
    if (frame % 50 === 0) for (const text of [COMMA, LONG_U, APOSTROPHE, KANA]) if (shows(core, text)) seen.add(text);
  }
  core.free();
  expect([COMMA, LONG_U, APOSTROPHE, KANA].map((text) => seen.has(text))).toEqual([true, true, true, true]);
}, 60_000);
