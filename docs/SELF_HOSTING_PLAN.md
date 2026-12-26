# 搬到自己主機：計畫與接手說明

> 現況（2026-12-26）：計畫已定，**還沒有開始實作**，程式碼沒有任何改動。
> 決定：網站、遊戲檔與存檔都搬到自己的主機；GitHub 只留程式碼和備用入口，不再放遊戲檔。
> 下一步是[階段 0](#階段-0先修好不需要主機)，不需要主機就能做。

換一台電腦接手時，先讀這份，環境與指令再看[開發指南](DEVELOPMENT.md)。

## 在另一台電腦開始

```bash
git clone https://github.com/yosi067/h5-NES_TS.git   # 歷史紀錄約 1.65 GB，含遊戲檔
cd h5-NES_TS
npm install
npm run wasm:build    # 需要 Rust 和 wasm-pack；src/wasm 不在 git 裡，一定要先做
npm run dev
```

用 AI 助手接手時，可以直接說：「讀 docs/SELF_HOSTING_PLAN.md，從階段 0 開始做。」

### 改動時要守住的規則

- **舊存檔一定要讀得到。**不改存檔的名稱（`emu_savestate_*`、`emu_sram_*`、`NES-SAVE-1:`），不在核心會存檔的結構裡增減欄位。
- **按鈕不能移位或被蓋住。**手把按鈕、☰，以及手機橫放時的大廳都要檢查。
- 改完跑 `npm test` 和 `npm run test:browser`。`tests/browser/fixtures/old-saves.json.br` 不可以重新產生。
- 3D 房間的新物件一律用 Claude 3D Builds 製作，見 [ROOM3D.md](ROOM3D.md)。大廳的搜尋列是刻意拿掉的，不要加回來。
- 推上 `main` 會直接更新公開網站，先試玩確認再推。

## 搬完之後的樣子

| 地方 | 放什麼 | 用途 |
|---|---|---|
| 自己的主機 | 網站、遊戲檔（約 1 GB）、玩家存檔 | 主站 |
| GitHub | 程式碼和備用入口，沒有遊戲（約 76 MB） | 主站正常就帶玩家過去；主站掛了，還能用自己裝置裡的遊戲檔玩 |
| 另一顆硬碟或雲端 | 遊戲檔和存檔的每日備份 | GitHub 現在也是遊戲檔的備份，拿掉之前要先有新的一份 |

建議的技術：Caddy 負責網站和 HTTPS，一個 Node/TypeScript 小程式管帳號和存檔，資料放 SQLite 和檔案，整套包成 Docker。

## 要先知道的事

- **網站程式幾乎不用改。**2026-12-26 用根路徑 `/` 的新網址試打包，234 款遊戲都在，`layout`、`saves`、`back`、`lobby`、`share` 五項瀏覽器檢查全部通過。設定是 `VITE_BASE_PATH=/` 和 `VITE_SITE_URL=<新網址>/`，不設 `PAGES_DEPLOY`。在 Git Bash 裡 `/` 會被改寫成 Windows 路徑，請用 PowerShell，或先設 `MSYS_NO_PATHCONV=1`、`MSYS2_ENV_CONV_EXCL=VITE_BASE_PATH`。
- **存檔綁在網址上。**新網址讀不到舊存檔，只有同一個 GitHub 帳號的 `github.io` 網址讀得到，所以備用入口要留在原帳號。
- **只刪掉遊戲檔不夠。**[舊的提交紀錄裡還抓得到](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)，要換一個乾淨的新倉庫，舊的改名並改成私人。新倉庫沿用 `h5-NES_TS` 這個名稱，網址就不變；它要維持公開，因為[免費方案的私人倉庫不能開網站](https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages)。
- **檢查需要真的遊戲檔。**瀏覽器檢查、部分單元測試和每週全遊戲檢查都會讀 `roms/`，之後要改在主機或開發電腦上跑。若用 GitHub 的 self-hosted runner，[只能接私人倉庫](https://docs.github.com/en/actions/reference/security/secure-use)。

## 階段

| 階段 | 做什麼 | 什麼時候算完成 |
|---|---|---|
| 0. 先修好（不需要主機） | 修下面列的問題，補齊備份內容和離線功能 | 試玩確認，推上現在的網站 |
| 1. 主機試營運 | 架好網站和遊戲檔，一個指令更新、出錯能退回；只有自己進得去 | 手機和電腦都玩過一輪沒問題 |
| 2. 開放搬家 | 新站改成邀請登入，舊站出現「搬到新家」 | 用真的舊存檔測過，一筆不少 |
| 3. 切換 | 換成新倉庫，GitHub 只剩備用入口 | 舊連結和主畫面捷徑都會帶到新站 |
| 4. 維護 | 每日備份、斷線通知、每週自動試玩 | 實際還原過一次備份 |

第 3 階段之前，現在的網站照常運作，隨時可以退回。

搬存檔的做法：舊站把完整備份上傳，拿到一次性代碼；新站輸入代碼、還原並核對筆數，成功後刪掉暫存包。舊站上的存檔不刪。

## 階段 0：先修好（不需要主機）

### 1. 超任遊戲按鍵沒反應

《勇者鬥惡龍 3》《勇者鬥惡龍 6》《超級瑪利歐大集合》（進關卡後）、《超級大金剛》《超悟空傳 突擊篇》。原因是核心讀 `$4016`／`$4017` 永遠得到 0。前三款套用下面的修正後可以玩；後兩款仍不行，改交給 Snes9x，在 `src/backends/core-overrides.ts` 各加一行：

| 遊戲 | size | crc | 修正後仍有的問題 |
|---|---|---|---|
| 超級大金剛 | 4,194,304 | `0x3EAA5697` | 核心至少給 32 KB 存檔記憶體，卡帶只有 2 KB，會跳防拷畫面（`cartridge.rs`） |
| 超悟空傳 突擊篇 | 2,097,664 | `0xEFBC4700` | 仍然卡在迴圈，原因未查明 |

### 2. 畫面顏色或背景錯誤

- 超任有 14 款顏色不對，例如《洛克人 X3》整片泛白、《薩爾達》開場不夠暗。原因是副畫面沒有圖案時要用固定色。
- FC《伊蘇國》背景錯亂：MMC1 搭配圖形 RAM 時要能切兩個 4 KB 區塊。

這兩項和按鍵的修正都在試驗版核心跑過，顏色與 Snes9x 幾乎一致。**還沒放進專案，也還沒用試驗版跑過舊存檔檢查**，放進去後要跑 `npm run test:browser -- --only=saves`。

```diff
--- nes-wasm/src/snes/controller.rs   （新欄位不可加入存檔）
 pub struct Controller {
+    strobe: bool,      // 初始值 false
+    shift: u16,        // 初始值 0xFFFF
 pub fn auto_read(&mut self) {
     self.auto_read_result = self.state;
+    self.shift = 0xFFFF;
 }
+pub fn write_strobe(&mut self, on: bool) {
+    if on || self.strobe { self.shift = self.state; }
+    self.strobe = on;
+}
+pub fn read_serial(&mut self) -> u8 {
+    if self.strobe { return (self.state >> 15) as u8; }
+    let bit = (self.shift >> 15) as u8;
+    self.shift = (self.shift << 1) | 1;
+    bit
+}

--- nes-wasm/src/snes/emulator.rs   （兩條寫入路徑都要加，放在 0x4200..=0x42FF 前面）
+0x4016 => { let on = val & 1 != 0; self.ctrl1.write_strobe(on); self.ctrl2.write_strobe(on); }
 fn read_cpu_register
-0x4016 => { /* Joypad serial - 簡化 */ 0 }
-0x4017 => 0,
+0x4016 => (self.open_bus & 0xFC) | self.ctrl1.read_serial(),
+0x4017 => (self.open_bus & 0xE0) | 0x1C | self.ctrl2.read_serial(),

--- nes-wasm/src/snes/ppu.rs
-let (sr, sg, sb) = if using_fixed {
+let (sr, sg, sb) = if using_fixed || self.sub_src[x] == 5 {

--- nes-wasm/src/mappers.rs   （Mapper1）
-let total_chr_banks = (self.chr_banks as u32 * 2).max(1);
+let total_chr_banks = (self.chr_banks as u32 * 2).max(2);
 fn ppu_write
-if addr < 0x2000 && self.chr_banks == 0 { Some(addr as u32) } else { None }
+if self.chr_banks == 0 { self.ppu_read(addr) } else { None }
```

還沒有修正方法的兩款：

- FC《伊蘇國 3》（393,232 bytes，CRC `0xE9E13C0E`）缺背景和文字。檔頭寫 mapper 4，實際是 118。交給 FCEUmm 畫面正確，但自製核心的舊存檔會讀不到，所以優先考慮在自製核心支援 mapper 118。
- 超任《雷霆任務》任務說明幾乎看不見、地圖有紅黃雜點，原因未查明，Snes9x 正常。

### 3. 自動存檔被蓋掉

重新打開遊戲、沒按「繼續上次進度」就切到別的 App，舊的自動存檔會被標題畫面蓋掉。提示 12 秒後消失，選單裡也沒有自動存檔。要改成不覆蓋上次的進度，並在讀檔選單列出自動存檔。

### 4. 音量

超任約 −36.7 dB，FC 約 −21.5 dB，差了約 15 dB。要拉近兩者，並在遊戲中加上音量與靜音。

### 5. 備份檔補齊

`src/features/save-backup.ts` 目前包含存檔、卡帶記憶、金手指、收藏、最近玩過和 N64 存檔，還缺：

- 存檔縮圖（資料庫 `h5emu-save-pictures`）
- 3D 房間的金幣、玩具、飲料、每日任務等（`h5emu.room3d-*`）與照片（資料庫 `h5emu-room3d`）
- 按鍵與畫面設定（`h5emu.input-bindings.v1`、`h5emu.stage-settings.v1`、`h5emu.features.v1`）

舊版備份檔仍要能匯入。

### 6. 主機斷線時仍能打開

模擬主機故障，測試來過的玩家（網站副本已經在裝置裡）：

| 狀況 | 現在 | 試修後 |
|---|---|---|
| 拒絕連線 | 大廳 0.1 秒打開 | 0.1 秒 |
| 主機回傳 502 | 停在錯誤頁，打不開 | 0.1 秒 |
| 主機不回應 | 空白超過 60 秒 | 3.2 秒 |

試修的做法是改 `public/sw.js` 的 `networkFirst`（還沒放進專案，要補進 `tests/service-worker.test.ts`）：

```js
let downUntil = 0;
async function networkFirst(event) {
  const { request } = event;
  const cached = await caches.match(request)
    || (request.mode === 'navigate' ? await caches.match(SCOPE_PATH) || await caches.match(`${SCOPE_PATH}index.html`) : undefined);
  if (cached && Date.now() < downUntil) return cached;
  try {
    const answer = fetch(request);
    const response = await (cached
      ? Promise.race([answer, new Promise((_, fail) => { setTimeout(() => fail(new Error('timeout')), 3000); })])
      : answer);
    if (response.status >= 500 && cached) throw new Error('server error');
    if (isCacheable(response)) event.waitUntil(putInCache(request, response.clone()));
    return response;
  } catch (error) {
    if (cached) { downUntil = Date.now() + 30000; return cached; }
    throw error;
  }
}
```

### 7. 每週檢查再嚴格一點

目前只看有沒有畫面，所以上面的問題沒被抓到。要加上「有按鍵和沒按鍵的畫面不同」，並和備用核心比對畫面。

### 可以接著做的操作改善

- N64 類比搖桿分輕推和全推（現在兩者一樣）。
- 用手把玩時螢幕不要自動變暗；大廳和選單也能用手把操作。

## 有主機之後可以做的項目

**第一批：搬完就值得做**

- 雲端存檔：換裝置接著玩，每款保留最近幾份，蓋錯能退回。
- 上架後台：拖檔案上架、自動配封面、自動試玩確認按鍵有反應。
- 問題回報：黑畫面或打不開時自動記錄。

**第二批：一起玩**

- 連線雙人：用房號配對。雛形在同一台電腦上跑過，60 fps、約 1～1.2 Mbps、按下到看見約 50～80 毫秒；**還沒在真的手機和外部網路上測過**。
- 手機當手把、觀戰：和連線雙人用同一套技術。
- 每日挑戰排行、邀請通知、參觀朋友的 3D 房間。

**第三批：實驗性質**

- 沒有 1 GB 上限後，《侍魂 5》《SVC Chaos》《越南大戰 4》《越南大戰 5》《1943》在階段 1 就能放回公開網站。
- PlayStation 等更大的主機，先測手機記憶體夠不夠。
- 日文遊戲畫面交給 AI 翻譯，結果存起來重複使用；金鑰只放在主機上。

## 還沒決定的事

1. 主機在哪裡、什麼系統。硬碟留 20 GB 就很寬裕；上傳 40 Mbps 時，最大的遊戲（79 MB）約 16 秒下載完。
2. 用哪個網域。離線遊玩和加到主畫面都需要 HTTPS。
3. 誰可以用。建議邀請制，登入後才能下載遊戲檔，並且不讓搜尋引擎收錄。
4. 每日備份放在哪裡。
