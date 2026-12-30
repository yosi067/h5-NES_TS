// 把這個資料夾裡做好的紀錄（<遊戲>-1.bin 前期、<遊戲>-2.bin 後期）包成 src/saves/record-data.ts：node tools/records/pack.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const here = new URL('.', import.meta.url), games = JSON.parse(readFileSync(new URL('games.json', here), 'utf8'));
/** 大部分是一長串的零：連續的零記成「0, 個數」，其他照抄。 */
const squeeze = (b) => { const out = []; for (let i = 0; i < b.length;) { if (b[i]) { out.push(b[i++]); continue; } let n = 0; while (i < b.length && b[i] === 0 && n < 255) { n++; i++; } out.push(0, n); } return Buffer.from(out); };
const rows = Object.entries(games).map(([id, names]) => `  ${id}: [\n${names.map((name, i) => { const file = new URL(`${id}-${i + 1}.bin`, here); if (!existsSync(file)) throw new Error(`少了 ${file.pathname}`); return `    { name: '${name}', data: '${squeeze(readFileSync(file)).toString('base64')}' },`; }).join('\n')}\n  ],`);
writeFileSync(new URL('../../src/saves/record-data.ts', here), `/** 滿級紀錄的內容。由 tools/records/pack.mjs 產生，不要手改；每一份裡有什麼、怎麼做的，見 tools/records/README.md。 */
import { base64ToBytes } from '../app/storage';
import type { PresetRecord } from './preset-records';

const DATA: Record<string, { name: string; data: string }[]> = {
${rows.join('\n')}
};

/** 連續的零記成「0, 個數」，其他照抄。 */
function unpack(text: string): Uint8Array {
  const packed = base64ToBytes(text), out: number[] = [];
  for (let i = 0; i < packed.length; i++) {
    if (packed[i]) out.push(packed[i]);
    else for (let n = packed[++i]; n > 0; n--) out.push(0);
  }
  return Uint8Array.from(out);
}

export const recordsOf = (id: string): PresetRecord[] => DATA[id].map(({ name, data }) => ({ name, data: unpack(data) }));
`);
console.log('包好', Object.keys(games).join('、'));
