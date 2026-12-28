/**
 * 把自製核心（nes-wasm）編成兩份：一般版，和整顆都用向量指令的快速版（超任每格約快 7%，其他主機差不多）。
 * 網頁開啟時依裝置挑一份（src/backends/native/load-core.ts），兩份共用同一個 JS 橋接檔。
 *
 * 用法：npm run wasm:build
 */
import { execSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const crate = new URL('../nes-wasm/', import.meta.url);
const normal = new URL('../src/wasm/', import.meta.url);
const fast = new URL('target/simd-pkg/', crate);

/** 快速版的檔名。 */
const fastCore = new URL('nes_wasm_simd_bg.wasm', normal);

const build = (options, env = {}) => execSync(`wasm-pack build --target web ${options}`,
  { cwd: fileURLToPath(crate), stdio: 'inherit', env: { ...process.env, ...env } });

// wasm-pack 會處理資料夾裡每一個 .wasm；上次留下的快速版要先拿掉，不然它會用一般版的設定去處理而失敗。
rmSync(fastCore, { force: true });
build('--out-dir ../src/wasm');
// --profiling 和正式版一樣最佳化，只是讓 wasm-pack 讀 Cargo.toml 裡另一組 wasm-opt 設定。
// 編譯設定不同，中間檔另外放，兩份才不會每次都把對方的蓋掉重來。
build('--out-dir target/simd-pkg --profiling', {
  RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C target-feature=+simd128`.trim(),
  CARGO_TARGET_DIR: `${process.env.CARGO_TARGET_DIR ?? 'target'}/simd`,
});

const bridge = 'nes_wasm.js';
if (!readFileSync(new URL(bridge, normal)).equals(readFileSync(new URL(bridge, fast)))) {
  console.error(`兩份核心的 ${bridge} 不一樣，不能共用同一個橋接檔。`);
  process.exit(1);
}
copyFileSync(new URL('nes_wasm_bg.wasm', fast), fastCore);
rmSync(fast, { recursive: true });
