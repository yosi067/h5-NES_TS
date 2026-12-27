/**
 * 打包自架版到 dist-online/（給 server/ 用），並先把文字類的檔案壓縮好。
 *
 * 用法：npm run build:online
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url)), dist = join(root, 'dist-online');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

// 每一版的代號：兩邊一樣才能連線，大廳也靠它知道網站換版了。還沒 commit 的改動每次都算新的一版。
const changes = git('status', '--porcelain', '--', 'src', 'public', 'index.html', 'pad.html', 'vite.config.ts', 'server/skip-games.json');
const build = git('rev-parse', '--short=10', 'HEAD') + (changes ? `-${Date.now().toString(36)}` : '');

if (!existsSync(join(root, 'src/wasm/nes_wasm_simd_bg.wasm'))) throw new Error('還沒有編譯核心，先執行 npm run wasm:build');
execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: root, stdio: 'inherit', env: { ...process.env, VITE_ONLINE: '1', VITE_BUILD: build } });
writeFileSync(join(dist, 'build.txt'), build);

const TEXT = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm', '.webmanifest', '.glb']);
const files = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && TEXT.has(extname(entry.name)))
  .map((entry) => join(entry.parentPath, entry.name))
  .filter((path) => statSync(path).size > 1024);
const compress = promisify(brotliCompress);
let before = 0, after = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (files.length) {
    const path = files.pop(), data = await readFile(path);
    const small = await compress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
    // 省不到一成的（本來就壓過的模型）不用多放一份。
    if (small.length > data.length * 0.9) continue;
    before += data.length; after += small.length;
    await writeFile(`${path}.br`, small);
  }
}));
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
console.log(`dist-online ${build}：${JSON.parse(readFileSync(join(dist, 'roms.json'), 'utf8')).roms.length} 款遊戲，文字類檔案 ${mb(before)} → ${mb(after)}`);
