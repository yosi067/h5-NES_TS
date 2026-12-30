/**
 * 先把遊戲程式編譯好的背景執行緒。對話的另一頭是 compile-ahead.ts。
 *
 * 瀏覽器要到函式第一次執行時才真的編譯，所以每個都跑一次。這裡的記憶體是空的，
 * 每個函式開頭都要先讀記憶體，一讀就停下來，什麼都不會做到。
 */
export interface CompileRequest {
  bytes: Uint8Array<ArrayBuffer>;
  /** 核心的函式表有多大；模組會把自己的函式放進核心指定的那幾格。 */
  tableSize: number;
}
/** null 代表這裡做不到。 */
export type CompileReply = WebAssembly.Module | null;

const scope = self as unknown as { postMessage(reply: CompileReply): void; onmessage: (event: MessageEvent<CompileRequest>) => void };

/** 核心給模組用的函式有幾個；這裡都跑不到。 */
const IMPORTS = 8;
const memory = new WebAssembly.Memory({ initial: 0 });
const table = new WebAssembly.Table({ element: 'anyfunc', initial: 0 });
const imports: Record<string, WebAssembly.ExportValue> = { m: memory, t: table };
for (let i = 0; i < IMPORTS; i++) imports[i] = () => 0;

function compile({ bytes, tableSize }: CompileRequest): WebAssembly.Module {
  if (table.length < tableSize) table.grow(tableSize - table.length);
  const module = new WebAssembly.Module(bytes);
  new WebAssembly.Instance(module, { e: imports });
  for (let slot = 0; slot < table.length; slot++) {
    const run = table.get(slot) as (() => void) | null;
    if (!run) continue;
    try { run(); } catch { /* 讀不到記憶體，本來就會停在這裡 */ }
    table.set(slot, null);
  }
  return module;
}

scope.onmessage = ({ data }) => {
  let reply: CompileReply = null;
  try { reply = compile(data); } catch { /* 交回去讓核心自己編 */ }
  scope.postMessage(reply);
};
