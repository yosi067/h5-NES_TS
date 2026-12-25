/**
 * 載入自製核心。同一份程式編成兩個檔案（tools/build-core.mjs）：
 * 裝置看得懂向量指令就用快速版，其他的用一般版；畫面、聲音與存檔完全相同。
 */
import init from '../../wasm/nes_wasm.js';
import fastCoreUrl from '../../wasm/nes_wasm_simd_bg.wasm?url';

/** 只含一個向量指令的最小模組：瀏覽器認為有效，就代表看得懂。 */
const VECTOR_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

export async function loadCore(): Promise<void> {
  if (WebAssembly.validate(VECTOR_PROBE)) {
    try {
      await init({ module_or_path: fastCoreUrl });
      return;
    } catch (error) {
      // 例如離線時只存過一般版。
      console.warn('快速版核心載入失敗，改用一般版:', error);
    }
  }
  await init();
}
