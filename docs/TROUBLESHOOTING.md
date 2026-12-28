# 問題與修復紀錄

本文件記錄 H5-EMU 多平台模擬器開發中遇到的關鍵技術問題與修復，依平台與子系統分類。
每則條目依「症狀 → 根因 → 修正 → 驗證」整理；「驗證」只列出實際執行過的檢查。
系統架構見 [TECHNICAL_OVERVIEW.md](TECHNICAL_OVERVIEW.md)，建置與測試流程見 [DEVELOPMENT.md](DEVELOPMENT.md)。

## 目錄

- **Arcade（FBNeo）**：ARC-1 ROM set 載入 · ARC-2 切換遊戲越界 · ARC-3 雷電直向畫面 · ARC-4 街機觸控按鍵 · ARC-5 同名的 FC 遊戲 · ARC-6 瘋狂大射擊讀檔停住
- **SNES 整顆核心**：SNES-32 照真機的時間重寫 · SNES-37 讀 Snes9x 的存檔
- **SNES CPU / 匯流排**：SNES-1 RDNMI VBlank 旗標 · SNES-2 LoROM SRAM 寫入 · SNES-3 H-IRQ 觸發 · SNES-4 65816 短分支 cycle · SNES-24 自己讀手把 · SNES-25 存檔記憶體大小
- **SNES PPU**：SNES-5 Mode 5 hi-res · SNES-6 Mode 7 latch · SNES-7 OAM 優先級旋轉 · SNES-8 圖層優先級 · SNES-9 OBJ palette color math · SNES-10 CGWSEL / direct color · SNES-11 水平捲動 latch · SNES-26 副畫面固定色 · SNES-27 Mode 7 優先級 · SNES-28 VRAM 讀取順序 · SNES-33 重寫畫面
- **SNES APU**：SNES-12 FIR 精度 · SNES-13 BRR / Gauss 尺度 · SNES-14 SPC700 分支 cycle · SNES-15 `$B8` opcode · SNES-16 IPL ROM · SNES-17 APU cycle 漂移 · SNES-18 Sub screen backdrop · SNES-29 音效設定讀回 · SNES-30 存檔缺音效晶片 · SNES-34 重寫聲音
- **SNES DMA / HDMA**：SNES-19 HDMA 間接指標 · SNES-20 HDMA 掃描線 0 · SNES-31 HDMA 與 CPU 的順序
- **SNES 協處理器**：SNES-21 DSP-1 Newton 截斷 · SNES-22 DSP-1 Raster Output 迴圈 · SNES-23 CX4 · SNES-35 DSP-1 資料表 · SNES-36 SA-1、S-DD1、SPC7110
- **EmulatorJS（備用核心、Mega Drive）**：EJS-1 只開一半音量
- **N64（Mupen64Plus Web）**：N64-1 首次啟動畫面尺寸 · N64-2 手機掉幀與爆音 · N64-3 效能基準參數 · N64-4 iPhone 瓶頸量測 · N64-5 rebuilt runtime 啟動失敗 · N64-6 Rice renderer 瓶頸定位 · N64-7 剛開始就離開會卡死 · N64-8 瑪利歐網球停在商標
- **NES 整顆核心**：NES-11 照真機的時間重寫 · NES-12 讀 FCEUmm 的存檔
- **NES**：NES-1 CPU off-by-one · NES-2 Mapper 225 鏡像 · NES-3 Mapper 253 · NES-4 DMC silence · NES-5 `$4017` 延遲 · NES-6 DMC / frame counter / pulse 對齊 · NES-7 DMC 搶用 OAM DMA · NES-8 MMC1 圖案 RAM · NES-9 伊蘇國 3 的 mapper · NES-10 台灣 16 張麻將的 mapper · NES-13 顏色太暗 · NES-14 畫面最上面的碎片 · NES-15 檔頭寫錯的卡帶
- **Game Gear / Master System**：GG-1 DAA H 旗標 · GG-2 INI/IND 時序 · GG-3 Line/Frame IRQ · GG-4 CRAM 寫入 · GG-5 精靈 Y 環繞 · GG-6 照真機的時間重寫 · GG-7 重寫畫面 · GG-8 忍空的對話是亂碼 · GG-9 重寫聲音 · GG-10 中斷和 IX、IY · GG-11 按著的鍵被放開 · GG-12 Master System 和特殊卡帶
- **Game Boy**：GB-1 方向鍵

---

## Arcade（FBNeo）— Raiden / Warriors of Fate

### ARC-1：`raiden.zip` / `wof.zip` 被當成一般 ZIP ROM

- **症狀**：上傳或選取後，原流程在 zip 內尋找 `.nes/.sfc/.gb` 等單一 ROM，FBNeo 收不到完整 ROM set。
- **根因**：街機 ROM set 由多個 chip 檔組成，FBNeo 需依遊戲名稱與檔名/CRC 檢查整包內容。
- **修正**：`src/main.ts` 以檔名辨識後直接切到 FBNeo backend；`src/arcade/fbneo-core.ts` 以 JSZip 解包，寫入 `/roms/<game>.zip` 與 `/roms/<game>/` 後啟動 `@mantou/fbneo` runtime。缺檔或 CRC 不符時 stdout/stderr 回傳前端提示。

### ARC-2：切換 FBNeo 遊戲時 `memory access out of bounds`

- **症狀**：先玩《雷電》再切到《吞食天地二》，所有 chip 已列為 `(OK)`，Emscripten runtime 仍可能越界。
- **根因**：Mantou FBNeo runtime 不適合在同一 module instance 內反覆切換大型遊戲，前一款的內部狀態可能殘留。
- **修正**：每次載入都建立新的 `FbNeoArcadeCore` instance，不共用舊的 Emscripten memory 與 native 狀態。

### ARC-3：《雷電》畫面方向不符直向玩法

- **症狀**：原始 framebuffer 為橫向排列，直接貼到 Canvas 不符直向射擊遊戲觀感。
- **修正**：僅對 `raiden` 在前端左轉 90 度：Canvas 由 `256x224` 改為 `224x256`，逐像素 remap；`wof` 的 `384x224` 橫向畫面不受影響。

### ARC-4：手機觸控只有 A/B

- **症狀**：NES/SNES 觸控配置不足以操作格鬥或清版動作遊戲。
- **修正**：新增 `#arcade-controller-area`：十字鍵，加上 COIN、START、MUTE 與 A-F 六顆圓形按鈕。前端仍用 32-bit bitmask，再轉為 Mantou FBNeo `_setEmInput(playerIndex, state, alx, aly, arx, ary)`。

### ARC-5：FC 版《1943》被送去街機核心

- **症狀**：從大廳點 `1943.zip`，等很久後出現「FBNeo 無法識別」。
- **根因**：檔名和街機版 ROM set 相同，只看檔名就交給 FBNeo。
- **修正**：`src/session/game-loader.ts` 另外看目錄上寫的主機，是街機才交給 FBNeo；玩家自己載入的 ZIP 先找裡面有沒有卡帶 ROM。

### ARC-6：《瘋狂大射擊》關掉再打開，讀檔會停住

- **症狀**：比較慢的裝置上，一打開就讀檔，畫面停住也沒有聲音。同一次遊玩裡讀檔沒事，開機完成後再讀也沒事，所以快的電腦上看不到。
- **根因**：FBNeo 存這款遊戲時漏了音效晶片 K053260（官方 2021 年補上，我們用的 npm 套件還是舊的）。主程式送出音效後要等晶片回答「有空」；開機途中讀檔，等到的是開機時的舊答案，就一直等下去。
- **修正**：`src/arcade/parodius-sound.ts` 把晶片的狀態接在存檔最後面（380 bytes），讀檔後放回去。晶片在記憶體的哪裡用內容去找，不寫死位址。
- **舊存檔**：沒有這一段，就放「剛開好機、有空」的值，一樣能接著玩。舊版網站也讀得了新存檔，只是問題還在。
- **驗證**：四個時間點存的檔，重開後讀取，各跑 10,000 格，畫面和沒關掉過完全一樣，舊存檔也是。瀏覽器放慢 12 倍：修正前 3 次都停住，修正後 3 次都正常。兩人連線、朋友用慢的裝置加入也對得齊。其他 30 款街機沒有這個問題。

## SNES — 整顆核心

### SNES-32：照真機的時間重寫，和 Snes9x 逐點比對

- **症狀**：半透明、過場特效、音效的節奏和音量，和原版有落差；38 款和 Snes9x 比，沒有一款完全一樣。
- **根因**：處理器、畫面、聲音各跑各的，一條掃描線才對一次時間。中斷、HDMA 和音效晶片的對話差一點點，之後就越差越多。
- **修正**：`board.rs` 以主時脈排時間，處理器每碰一次記憶體就往前走，走到固定位置就先把該做的事做完。`cpu.rs`、`dma.rs`、`picture.rs`、`sdsp.rs`、`spc700.rs` 一起重寫，見 SNES-33、SNES-34。依公開的硬體說明寫，沒有使用 Snes9x 的程式碼。
- **存檔**：前兩段格式不變，另外在最後面接一段 `EXCT`（`save.rs` 的 `Exact`）記錄確切的時間，舊核心讀到之前就停了。新舊核心互讀，38 款都接得起來。這三段的長度有測試固定住，發布後不能改。
- **驗證**：
  - 處理器：公開題庫 65816 共 412,129 題、SPC700 共 249,535 題，全部正確。
  - 35 款（SA-1、S-DD1、SPC7110 那三款見 SNES-36）用四種按法各跑 16,000–20,000 格，每一點、每一個聲音取樣和 Snes9x 比：聲音全部相同；畫面只有《大盜五右衛門》14 格和《超時空之鑰》海浪那一幕不同，另外變暗的畫面會差 1 階亮度，原因都在下面。
  - 《瑪利歐賽車》單人、雙人、對戰約 3.8 萬格，《超時空之鑰》片頭、大地圖、三組隊伍的招式和魔法約 10.6 萬格，除了海浪那一幕都相同。
  - 狀態傳給另一台後兩邊各跑 2,900 格，38 款都相同（連線遊玩需要）。
  - 瀏覽器裡每格從 2.00 ms 降到 0.79 ms（12 款平均）。
- **和 Snes9x 不同、照硬體說明做的地方**：馬賽克中途改大小，要先把目前這一塊畫完（[fullsnes](https://problemkaputt.de/fullsnes.htm) 的 `$2106`），《大盜五右衛門》用到；視窗從圖塊中間開始時，那半塊用自己那一欄的捲動值，《超時空之鑰》海浪用到；先混色再調亮度，暗的畫面差 1 階。

### SNES-37：讀 Snes9x 的存檔 — 六款改用自製核心

- **症狀**：《瑪利歐賽車》《超武鬥傳 3》《皇家騎士團 2》《星海遊俠》《天外魔境 ZERO》《瑪利歐 RPG》從 2026 年 7 月到 12 月用 Snes9x 跑。直接換成自製核心，那段時間的存檔都讀不到。
- **根因**：格式不同，位置也不同：即時存檔在 `emu_savestate_snes9x_`，遊戲內存檔在 `snes9x-save-cache:` 和 EmulatorJS 自己的 IndexedDB。
- **修正**：
  - 核心：`snes9x_state.rs` 讀 Snes9x 的即時存檔，從同一個時刻接著跑。
  - 網站：`src/saves/old-core-saves.ts` 在載入遊戲前看一次，舊的那份比較新就換過來，時間和縮圖一起帶著。換過的記在 IndexedDB 的 `snes9x-taken:`，不會再換第二次。
  - 舊的那一組不刪。被換掉的自製核心存檔（7 月以前存的）搬到 `old:` 開頭的位置。
  - 還原備份檔、雲端的歷史版本、換核心以前丟出來的求救，也都讀得到。
- **哪一份比較新**：存檔時間從 2026 年 10 月才開始記。只有一邊有時間，就用有時間的；兩邊都沒有，只有這六款用 Snes9x 的那一份。其他超任遊戲只在 2026-07-25 那幾個小時跑過 Snes9x，之後都是自製核心，那一天留下的舊檔不能蓋掉後來的進度。
- **驗證**：換核心之前，先在公開網站上用這六款各存一份自動存檔和兩格即時存檔。18 份換過來，畫面都對得上；存檔時間、遊戲內存檔也一樣。同一個時刻的狀態放進兩顆核心各自往下跑，畫面和聲音相同。
- **測試**：`tests/old-core-saves.test.ts`、`test:browser` 的「存檔不會不見」、`test:online` 的「以前用 Snes9x 存的」。`tests/browser/fixtures/old-snes9x-saves.json.br` 就是上面那批真的存檔，**不要用新版重新產生**。

## SNES — CPU / 匯流排

### SNES-1：FF6 / MMX2 開場全黑 — RDNMI（$4210）VBlank 旗標

- **症狀**：Final Fantasy VI、Mega Man X2 開場全黑，主迴圈卡在 `LDA $4210 / BPL`。亦影響超時空之鑰等以 VBlank 輪詢的遊戲。
- **根因**：$4210 實作為讀取後清除 bit 7；NMI handler 先讀走後主迴圈永遠讀到 0。硬體上 bit 7 在整個 VBlank（掃描線 225-261）持續為 1。
- **修正**：讀取不再清除 bit 7；改為掃描線 225 設定、掃描線 0 清除。

### SNES-2：LoROM SRAM 寫入遺失

- **症狀**：LoROM 遊戲存檔後讀回為空或損毀。
- **根因**：`bus_write_system_low()` 缺少 $6000-$7FFF 處理，bank $40-$6F 的 SRAM 寫入被靜默丟棄。
- **修正**：新增 $6000-$7FFF match arm：`sram_addr = ((effective & 0x1F) * 0x2000) + (addr - 0x6000)`。

### SNES-3：H-IRQ 在掃描線內從不觸發

- **症狀**：Super Mario Kart（SMK）Mode 7 賽道的 WRAM 緩衝區全為零，HDMA 傳空資料到 M7 暫存器；追查到 DSP-1 Raster 命令未發出、IRQ handler 從未執行。
- **根因**：H-IRQ 只在 cycle-leftover 區塊檢查，指令執行後不檢查；V+H 組合 IRQ 永遠不會在掃描線中間觸發。
- **修正**：CPU 迴圈每條指令執行後都檢查 H-IRQ 條件。

### SNES-4：65816 短分支固定 2 cycles

- **症狀**：SMK 已能進賽道，但 DSP-1 Raster 與 NMI/IRQ 緊密迴圈時序不正確。
- **根因**：BPL/BMI/BVC/BVS/BRA/BCC/BCS/BNE/BEQ 固定 2 cycles。正確為未採用 2、採用 +1，emulation mode 跨 page 再 +1。
- **修正**：短分支共用 timing helper；BRA 套用必定採用規則；native mode 無跨 page penalty。
- **驗證**：回歸測試涵蓋未採用、同 page、native 跨 page、emulation 跨 page。

### SNES-24：手把只有自動讀取 — 按鍵沒反應

- **症狀**：《勇者鬥惡龍 3》《勇者鬥惡龍 6》《超級大金剛》按什麼都沒反應；《超級瑪利歐大集合》選單正常，進關卡後不能動。
- **根因**：讀 `$4016`／`$4017` 永遠是 0。遊戲自己一顆一顆讀手把時，等於都沒按。勇者鬥惡龍 3、6 用的是自動讀取，但會再讀一次 `$4016`，讀到 0 就當作沒接手把。
- **修正**：`controller.rs` 補上逐顆讀取：`$4016` 位元 0 放開時鎖定按鈕，依序送出 16 顆，之後都是 1；自動讀取完也是 1。`$4017` 位元 2–4 固定為 1。
- **驗證**：單元測試涵蓋讀取順序、自動讀取之後、兩支手把經過匯流排讀取。四款都在瀏覽器裡用鍵盤玩過。勇者鬥惡龍 3、6 還需要 SNES-29，超級大金剛還需要 SNES-25。

### SNES-25：存檔記憶體沒有照大小重複 — 停在防拷檢查

- **症狀**：《超悟空傳 突擊篇》按鍵也進不了遊戲，一直重播開場；《超級大金剛》修好 SNES-24 之後，選完人數就停在防拷畫面。
- **根因**：核心至少給 32 KB。這兩款真的卡帶是 2 KB 和 8 KB，超過就從頭重複；遊戲寫到超過的位址，發現沒有重複，就當成盜版卡。
- **修正**：照標頭的大小重複（`cartridge.rs`）。原本只改這兩款，SNES-32 之後每款都是。存檔檔案的長度不變；每款都自動按鍵跑過，超過大小的地方最多只寫了 10 個位元組，不是進度，所以舊存檔照樣讀得到。
- **驗證**：單元測試；兩款都進得了遊戲。新舊核心互讀，38 款都接得起來。

## SNES — PPU 渲染

### SNES-5：Mode 5 高解析度文字亂碼（聖劍傳說 2/3）

- **症狀**：Secret of Mana（SoM2）、Seiken Densetsu 3（SD3）的對話框、名字輸入、字幕亂碼或消失；開場 credits 可見但模糊。
- **根因**：Mode 5（hi-res 512px）落入通用 `_ => render_bg(0, y, 4, 4, 8)`。每個 tilemap entry 應覆蓋 16 hi-res 像素（兩個 8x8 character 並排），被當作 256px 模式解讀而錯位。
- **修正**：新增 `render_bg_hires()`：
  - 輸出像素 x 映射到 hi-res 座標 x*2；水平捲動仍以 256px 計數，取樣前須乘 2，否則字形在 tile N/N+1 邊界錯位
  - tile N = 左 8px、tile N+1 = 右 8px；支援 flip_x/flip_y 與 16px 高 tile
  - Mode 4/5/6 各自正確路由

### SNES-6：Mode 7 暫存器 flip-flop 導致 HDMA 錯亂

- **症狀**：SD3 開場 Mode 7 背景劇烈跳動後崩潰；M7A-M7D（$211B-$211E）的 HDMA 寫入值被翻轉組合。影響 SD3、SoM2 等 Mode 7 + HDMA 遊戲。
- **根因**：持久 flip-flop 交替寫低/高 byte；VBlank 一次多餘寫入永久翻轉狀態，之後所有 HDMA 更新高低 byte 互換。
- **修正**：改為標準 byte-latch：`reg = (val << 8) | m7_latch; m7_latch = val`；移除 `m7_flipflop`、`m7_low_buffer`。

### SNES-7：OAM 優先級旋轉未實作 — SMK 賽車閃爍

- **症狀**：SMK 其他車手精靈閃爍且位置錯誤。
- **根因**：$2103 bit 7（priority rotation）已解析但未套用；啟用時應從 `(oam_addr_reload >> 2) & 0x7F` 開始遍歷，而非 sprite 0。
- **修正**：精靈評估從 `first_sprite` 開始、以 0x7F 環繞；收集後依 OAM index 排序再渲染（低 index 在上層）。

### SNES-8：圖層優先級數值錯誤 — FF6 精靈被背景遮擋

- **症狀**：FF6 背景遮擋精靈或精靈順序錯亂。
- **根因**：Mode 0/1 BG priority 數值過高，與 OBJ 範圍重疊甚至超過。
- **修正**：重新校正 Mode 0~7 所有圖層 priority，使 BG（low/high）與 OBJ priority 0~3 正確交錯。

### SNES-9：OBJ 半透明規則反向（palette 0-3 / 4-7）

- **症狀**：不該透明的 OBJ 被混色，或該半透明的 OBJ 未套用 color math（Secret of Mana、SD3 等）。
- **根因**：`composite_scanline()` 把 palettes 4-7 排除在 color math 外、讓 0-3 參與。硬體上 0-3 永不參與，只有 4-7 在 `$2131 CGADSUB` OBJ bit 啟用時參與。
- **修正**：`nes-wasm/src/snes/ppu.rs` 的 OBJ source（`src == 4`）：`main_obj_pal < 4` 不做 color math；`>= 4` 依 `CGADSUB bit 4` 決定。

### SNES-10：Color math 來源反向與缺 direct color（聖劍傳說 2 開頭色彩）

- **症狀**：許多透明物件變成不透明或混色錯誤；Secret of Mana 開頭與部分 256 色背景色彩不自然。
- **根因**：
  1. `$2130 CGWSEL` bit 1 解讀反向：硬體上 bit=0 用 fixed color、bit=1 用 sub screen 作第二來源。
  2. Mode 3/4 BG1 8bpp 在 `$2130` bit 0 啟用 direct color 時仍查 CGRAM（direct color 應由 tile palette bits + pixel bits 直接產生 RGB）。
- **修正**：
  1. `using_fixed` 改為 `self.cgwsel & 0x02 == 0`；bit 1 設定時改用 `sub_buf`。
  2. 新增 `direct_color_to_rgba()`、`uses_direct_color()`，一般 BG 與 Mode 5/6 hires sampler 皆支援 BG1 8bpp direct color。

### SNES-11：水平捲動量化為 8px — 超時空之鑰背景卡頓

- **症狀**：開頭場景橫向移動時，背景停住後一次跳約 8px。
- **根因**：`$210D/$210F/$2111/$2113` 需 PPU1/PPU2 兩個共享 latch；舊實作只有一個，低 3 位沿用該 BG 舊值，1-7px 細捲動被丟棄。
- **修正**：寫入改為 `data << 8 | (latch1 & ~7) | (latch2 & 7)`，每次 H-scroll 寫入後同步更新兩個 latch。
- **驗證**：回歸測試逐一驗證 0-15px。

### SNES-26：副畫面沒有圖案時加錯顏色 — 洛克人 X3 泛白

- **症狀**：《洛克人 X3》整片泛白、《薩爾達傳說》開場不夠暗，另外十多款的部分畫面顏色也不對。
- **根因**：副畫面那一點沒有圖案時，硬體用的是固定色（`$2132`），核心用了調色盤第 0 色（SNES-18 的做法）。
- **修正**：`composite_scanline()` 在副畫面那一點是空的時候改用固定色。
- **驗證**：38 款逐格比對新舊核心，有變化的用同樣的按鍵和 Snes9x 比對，顏色一致。SNES-18 提到的《聖劍傳說 2》取名畫面沒有變化。

### SNES-27：Mode 7 背景的優先級太低 — 太空戰士 5 標題

- **症狀**：《太空戰士 5》標題畫面，該在背景後面的精靈蓋到前面。
- **根因**：Mode 7 背景的優先級是 2，比優先級 0 的精靈（3）還低。
- **修正**：改為 4，排在精靈優先級 0 和 1 之間。
- **驗證**：單元測試；標題畫面與 Snes9x 一致。

### SNES-28：讀 VRAM 的順序顛倒 — 雷霆任務的字、洛克人 X 和超級大金剛的背景

- **症狀**：《雷霆任務》說明文字換行後往左偏 8 點，兩側有殘字；《洛克人 X》第一關下方的背景歪斜；《超級大金剛》叢林的樹有一條斷裂的接縫。
- **根因**：讀 `$2139`／`$213A` 時，硬體先從目前的位址預取，位址才前進；核心先前進才預取，用 VRAM 搬資料的遊戲就差一格。
- **修正**：`ppu.rs` 對調這兩步。
- **驗證**：單元測試；只差這一個改動的兩版核心比對 38 款，只有這三款有變化，都與 Snes9x 一致。

### SNES-33：重寫畫面 — 半透明、馬賽克、512 點寬的字

- **症狀**：半透明的顏色有偏差；過場的馬賽克特效沒有出現；512 點寬的字糊在一起。
- **根因**：混色用 8 位元算，硬體是 5 位元；馬賽克沒有做；512 點寬的畫面被平均成 256 點；模式 0 的調色盤、精靈一條線最多 34 塊圖塊的限制也沒有做對。
- **修正**：`picture.rs` 每一層先畫好再疊、混色、調亮度。畫面可能是 256×224、512×224 或 512×448：`native-render.ts` 遇到細的畫面就把畫布換成 512×448，之後不再換回來，畫面在螢幕上的位置和大小不變。
- **239 條線**：整張畫完才裁成中間的 224 條。《超時空之鑰》的戰鬥視窗會把 `$2133` 改一條線的時間，逐條決定的話會閃一下。
- **驗證**：八種模式的亂數畫面數千張與 Snes9x 逐點相同；一般版面、手機直橫拿、3D 電視、存檔縮圖都看過細的畫面。

## SNES — APU 音頻

### SNES-12：FIR 回聲濾波精度損失 — 音效刺耳 / 回聲過大

- **症狀**：FF6 風聲 SFX 刺耳；SoM2 回聲淹沒主旋律；echo 輸出幅度異常大。
- **根因**：
  1. FIR 每個 tap 各自 `>>6`，小乘積被截為 0，頻率響應失真
  2. BRR 解碼使用 wrapping 而非 clamping，溢出產生噪音
- **修正**：先累加 8 個 tap 乘積再 `>>6` 並 clamp 到 16-bit（同 blargg `clamp16(sum >> 6)`）；BRR 輸出 `.max(-32768).min(32767)`。

### SNES-13：BRR decode 與 Gauss interpolation 尺度不一致 — 特定音色刺耳

- **症狀**：某種樂器或音效仍有刺耳高頻；回退到 commit `0590b1efed1900f7270cb2934a2a4b4fa0cef541` 後改善但仍殘留。
- **根因**：`nes-wasm/src/snes/apu.rs` 的 `generate_sample()` 已回到舊版 Gauss 路徑（末端 `>> 1`），但 `decode_next_sample()` 仍在推入 Gauss ring buffer 前額外 `<< 1`，兩種尺度混用。
- **修正**：BRR decode 還原為 `0590b1e` 行為：filter 2/3 公式回到參考版、filter output 只 clamp 到 16-bit、ring buffer 寫入 `clamped as i16`（不再 `<< 1`）。
- **驗證**：`npm run build` 通過；Secret of Mana 可啟動出圖；特定場景音色仍待聽感確認。

### SNES-14：SPC700 分支指令 cycle 數錯誤

- **症狀**：多款遊戲 APU 時序異常或不穩定。
- **根因**：條件分支（BPL/BMI/BCC/BCS/BNE/BEQ 等）固定 2 cycles；正確為未跳 2、跳轉 4。CBNE、DBNZ、BBS/BBC 也各有不同 taken/not-taken 值。
- **修正**：校正全部 10+ 條分支指令 cycle 數。

### SNES-15：SPC700 缺少 `$B8` opcode — PC 跑飛

- **症狀**：音頻異常或 SPC700 執行亂碼。
- **根因**：`$B8`（SBC dp, #imm）未實作，被跳過後 PC 對齊錯誤，後續解碼全亂。
- **修正**：補上 `$B8: SBC dp, #imm` 完整實作。

### SNES-16：IPL ROM 被 RAM 寫入覆蓋

- **症狀**：APU 初始化後行為異常。
- **根因**：IPL ROM 只存在 RAM 陣列，寫入 $FFC0-$FFFF 會覆蓋 boot ROM。
- **修正**：新增獨立 `ipl_rom: [u8; 64]`，$FFC0-$FFFF 讀取一律由此取值。

### SNES-17：APU 分數 cycle 累積漂移

- **症狀**：長時間遊玩後音訊與畫面逐漸不同步。
- **根因**：每條掃描線的 APU cycle 計算丟棄小數，每幀漂移約 249 SPC cycles。
- **修正**：新增 `apu_master_remainder: u32`：`total_master = 1364 + remainder`、APU cycles = `total_master / 21`、新 remainder = `total_master % 21`。

### SNES-18：Sub screen 背景為純黑 — 色彩數學異常

- **症狀**：SoM2 名字輸入 UI 不可見（混色結果全黑）。
- **根因**：Sub screen 預設填 0x000000，而非 CGRAM[0]（backdrop）；Main + Sub = Main + 黑。
- **修正**：`sub_buf[x]` 初始值改為 `bgr15_to_rgba(cgram[0])`。做色彩數學時後來改用固定色，見 SNES-26。

### SNES-29：音效設定讀不回來 — 勇者鬥惡龍 3、6 停住

- **症狀**：修好 SNES-24 之後，《勇者鬥惡龍 3》《勇者鬥惡龍 6》換曲時整個遊戲停住。
- **根因**：讀 DSP 暫存器時，迴音長度（`$7D`）等一部分暫存器永遠回傳 0。遊戲以為迴音本來就關著，沒有先停掉就搬走緩衝區，迴音因此蓋掉音效程式，主程式一直等它回應。
- **修正**：`Dsp` 記下遊戲寫進每個暫存器的值，照樣讀回；包絡、輸出、播完的聲道仍由晶片提供。迴音緩衝區的位置還是 0 時（剛開機，或讀進舊存檔）不寫入，那裡是音效程式自己的變數。
- **驗證**：單元測試涵蓋讀回和不寫入；兩款都能繼續玩，舊存檔不論開機多久後讀取都能接著玩。

### SNES-30：存檔少了音效晶片 — 讀檔後沒聲音、連線慢慢對不起來

- **症狀**：關掉遊戲再打開、讀檔，換曲之前完全沒有聲音；兩人連線時，兩邊的狀態慢慢不一樣。
- **根因**：存檔沒有 S-DSP、計時器、手把讀取進度、CX4 記憶體等狀態。
- **修正**：在存檔最後面多接一段（`emulator.rs` 的 `StateTail`，一般是 865 bytes）。舊核心讀到這裡之前就停了，所以新舊存檔兩邊都能讀；這一段缺少或壞掉時就略過。**它的欄位和順序就是檔案格式，不能改**，要再存別的就在後面另外接一段。
- **驗證**：把狀態傳給另一台後各跑 900 格，38 款完全相同（修正前 0 款）。38 款的新舊存檔互讀都能接著玩。測試固定了格式的長度，也涵蓋沒有這一段和這一段壞掉的存檔。

### SNES-34：重寫聲音 — 比其他主機小 12 dB、音量起伏不對

- **症狀**：每款都比 Snes9x 小約 12 dB，也比其他主機小聲；漸強漸弱、迴音、音效的節奏對不上。
- **根因**：取樣少乘了兩次 2，最後只剩四分之一大小；八個聲道擠在同一刻更新；迴音長度是 0 時就停住，真機還是會走；音效處理器一條掃描線才追一次時間。
- **修正**：`sdsp.rs` 照真機把一個取樣分成 32 步，`spc700.rs` 每個指令照真機的讀寫順序走。
- **舊存檔**：聲音那段仍用舊格式存一份（`old_sound.rs`），讀進來時把音量補回來。
- **驗證**：38 款各 160 萬個取樣與 Snes9x 完全相同。真的瀏覽器裡量，《超級大金剛》從 -37.1 dB 變 -24.5 dB，和 FC（-19.9～-22.5 dB）、Game Boy（-25.8 dB）差不多。

## SNES — DMA / HDMA

### SNES-19：HDMA 間接定址指標欄位缺失

- **症狀**：使用 HDMA 間接模式的遊戲（如 SMK）光柵效果失敗。
- **根因**：間接模式需從表格讀出 16-bit 指標存入獨立欄位，原實作與 `count` 混用。
- **修正**：DMA channel 新增 `indirect_addr: u16`，init/transfer 時讀取並使用。

### SNES-20：HDMA 掃描線 0 不應傳輸

- **症狀**：HDMA 效果第一行資料錯誤。
- **根因**：掃描線 0 應只載入第一筆 entry 與間接指標，原實作也做了傳輸。
- **修正**：掃描線 0 只 init；1 以後才 transfer → decrement → reload。

### SNES-31：HDMA 排在 CPU 後面 — 雷霆任務地圖雜點

- **症狀**：《雷霆任務》任務說明幾乎看不見，地圖有紅黃雜點。
- **根因**：每條線的 HDMA 等到下一條線開始才做。遊戲在 HBlank 連續寫調色盤，HDMA 從中間插隊把位址改掉，顏色就寫到別格。
- **修正**：一進 HBlank（第 278 點）就先做下一條線的 HDMA，CPU 才繼續；第 1 條線的接在初始化後面。
- **驗證**：單元測試重現同樣的寫法；任務說明、地圖和第一關都正常。

## SNES — 協處理器

### SNES-21：DSP-1 Newton 疊代精度不符 — Mode 7 地面扭曲

- **症狀**：DSP-1 Inverse 結果錯誤，Mode 7 地面紋理與精靈定位失準。
- **根因**：Newton 疊代用 `i32` 累加，snes9x 用 `i16` 截斷，中間值不同。
- **修正**：每步疊代後 `as i16 as i32` 截斷到 16-bit 有號範圍。

### SNES-22：DSP-1 Raster Output 階段無限迴圈

- **症狀**：DSP-1 卡在 Raster Output（54 commands/1800 frames），不退出 Mode 7 計算迴圈。
- **根因**：`write_dr` 在 Raster Output 階段消費寫入並自動 repeat。
- **修正**：skip-without-repeat：每次 dummy write 只丟棄一個待輸出 byte、不觸發 auto-repeat；清空後回 Idle，與 snes9x 一致。
- **驗證**：
  - 測試涵蓋完整 8-byte flush 與已讀半個 word 後的剩餘輸出。
  - 日版 SMK：可進入賽事、CPU 無 BRK、DSP-1 在 Output/Params/Idle 間推進；單幀 trace 為 SL25-114 上方 Mode 7、SL115 分隔列、SL116-224 下方 Mode 7，M7A-D 四條間接 HDMA 各消耗約 104 筆；300 frames 後排名與賽道持續更新，無水平撕裂。

### SNES-23：CX4 協處理器未實作 — Mega Man X2/X3 無法運行

- **症狀**：MMX2、MMX3 載入後無畫面。
- **根因**：Hitachi HG51B169（CX4）未實作；這兩款是唯一使用 CX4 的遊戲。
- **修正**：`cx4.rs`，ROM 偵測為 $F3 + LoROM + 擴展標頭 $7FBF=0x10。原本一個功能一個功能模仿，2026-12-27 改成直接執行卡帶裡 CX4 自己的程式；內建的 1,024 個數學常數用公式算出來，SHA-256 和真晶片的內容相同。指令說明見 [Super Famicom wiki](https://wiki.superfamicom.org/capcom-cx4-hitachi-hg51b169) 和 [fullsnes](https://problemkaputt.de/fullsnes.htm)。
- **驗證**：單元測試；兩款各跑數萬格，畫面和聲音與 Snes9x 相同。

### SNES-35：DSP-1 資料表錯了 764 格 — 瑪利歐賽車的立體運算

- **症狀**：用自製核心跑《瑪利歐賽車》，44 種運算裡有 17 種答案不對（當時網站上這款用 Snes9x，玩家看不到）。
- **根因**：晶片內的 1,024 格資料表少了 16 個 0、有一格數字打錯，後面整段往前錯位。鏡頭往反方向傾斜時的上限也算錯。
- **修正**：換成真晶片的表（MD5 和 [libretro 文件](https://docs.libretro.com/library/bsnes_mercury_balanced/)列的 `dsp1b.data.rom` 相同）；傾斜的上限跟著角度的正負走；沒事時讀到 `80`，`1F` 會送出整張表。鏡頭設定加進存檔。
- **驗證**：44 種運算各用亂數比對，全部與 Snes9x 相同；表的內容和 20,000 個亂數運算的結果有測試固定住。
- **網站**：2026-12-28 起改用自製核心，以前的存檔見 SNES-37。

### SNES-36：卡帶裡的 SA-1、S-DD1、SPC7110 — 三款只能用 Snes9x 跑

- **症狀**：《瑪利歐 RPG》《星海遊俠》《天外魔境 ZERO》不能用自製核心，所以不能連線一起玩，也不能倒帶。
- **根因**：卡帶裡的輔助晶片沒有做。SA-1 是第二顆 65C816；S-DD1、SPC7110 負責解壓縮；《天外魔境 ZERO》另外有時鐘 RTC-4513。
- **修正**：`sa1.rs`、`sdd1.rs`、`spc7110.rs`、`rtc4513.rs`，照 [fullsnes](https://problemkaputt.de/fullsnes.htm) 寫，沒有使用 Snes9x 的程式碼。
- **還是用 Snes9x 的**：只有比對過的三款改用自製核心（`src/snes/snes9x-backend.ts` 的 `VERIFIED_CHIP_GAMES`）。玩家自己打開的其他 SA-1、S-DD1、SPC7110 遊戲、所有 SuperFX 遊戲和歐版《瑪利歐賽車》仍用 Snes9x。
- **SA-1 的速度**：它有八成的指令是在原地等主處理器。`skip_waiting` 不一圈一圈跑，直接算出等完停在哪裡，每格從 1.76 ms 降到 1.12 ms。處理器放慢 6 倍時，《瑪利歐 RPG》用掉 47%，Snes9x 是 55%。
- **時鐘**：遊戲進行中照遊戲裡的時間走，不看電腦的時鐘，連線和倒帶才對得齊。打開遊戲、讀檔、離開一秒以上再回來時，由 `src/backends/native/cartridge-clock.ts` 告訴它現在幾點。和遊戲內存檔放在一起的是當天零點的時刻，所以時鐘在走，存檔也不會一直變動。
- **驗證**：
  - 38 款各 5,000 格，畫面和聲音與 Snes9x 相同；這三款再各跑 9,000–16,000 格，也相同。
  - 《瑪利歐 RPG》逐一比對 2,018 萬個指令，兩顆處理器的時間和暫存器都一樣。
  - SNES-37 的六款用兩台裝置連線，每秒 60 格，沒有對不起來；倒帶正常。

## EmulatorJS — 備用核心、Mega Drive

### EJS-1：只開一半音量

- **症狀**：Mega Drive，還有改用備用核心的超任、紅白機遊戲，聲音比其他遊戲小。
- **根因**：EmulatorJS 的預設音量是 0.5，網站又把它的選單藏起來，玩家調不到。它還會把 0.5 記在瀏覽器裡（`ejs-settings`），所以只改預設值，玩過的人不會變。
- **修正**：`src/snes/snes9x-backend.ts` 在遊戲開始後把音量設成 1。
- **驗證**：單元測試。真的瀏覽器裡量，每款都多 6 dB：《瑪利歐賽車》從 -33.9 變 -27.8 dB，同一款用自製核心跑是 -27.7 dB；Mega Drive 三款約 -30 變 -24 dB。

## N64 — Mupen64Plus Web 後端

詳細量測、benchmark 結果與優化路線見 [N64_CORE_OPTIMIZATION_PLAN.md](N64_CORE_OPTIMIZATION_PLAN.md)；iPhone 音訊見 [N64_IPHONE_AUDIO.md](N64_IPHONE_AUDIO.md)。

### N64-1：首次啟動時畫面內容尺寸錯誤

- **症狀**：畫面上方與右側被裁切或留清屏色；外框仍是正確的 `4:3`。
- **根因**：手機 backing 變成 `390x292`，Rice viewport 仍只畫 `320x240`（非 CSS overflow）。Mupen `start()` 先非同步準備 IDBFS，SDL/Rice 之後才讀 canvas 尺寸，此時 CSS 已放大，SDL 便以顯示尺寸改寫 backing；假 `resize` / `orientationchange` 事件使競態更不穩。
- **修正**（`src/main.ts`）：建立全新 `<canvas id="canvas">`（不重用已取得 2D context 的 `#screen`）；初始化期間以 `body.n64-initializing` 將 CSS 固定為 profile 原生尺寸，Rice 第一個 `beginStats`（第一個 VI）後才鎖定 WebGL backing 並移除該 class；停止或失敗時一律清除；不再發送假 resize。
- **驗證**：Pages base path 的 production preview（iPhone profile）：Super Mario 64 backing `320x240`、CSS `390x292.5` 填滿 `4:3`；切 Mario Kart 64 仍為 `320x240`；切 NES 正確還原 `#screen` 與 `256x240`。

### N64-2：手機嚴重掉幀與音訊爆音

- **根因**：所有裝置固定 `640x480`，Rice 用精確材質映射、mipmap 與 sinc resampler；高更新率手機讓 rAF 主迴圈以 90/120 Hz 喚醒；reset 時複製完整 ROM 造成記憶體尖峰與 GC。
- **修正**：
  - 效能 profile：手機 `320x240` backing、快速材質載入、16-bit texture；Android low-end 保留跳幀 + trivial resampler；iPhone/iPad 用 cached interpreter、不跳幀、rAF 同步、3072/1024 audio buffers、`src-linear` resampler。ROM reset 共用原始 buffer。
  - 音訊短缺：rebuilt fork 只對 SDL callback 不足的尾端補靜音，送往 `n64-audio-processor` AudioWorklet 的 Float32 chunk 不含補零尾端。Worklet 先累積 1024 frames、queue 超過 6144 frames 丟最舊、drain 後以 64-frame crossfade 恢復；SDL ScriptProcessor 留在 zero-gain sink 作 producer 與 fallback。
  - 啟動或切換後無聲：app AudioWorklet 與 Mupen SDL 是不同 AudioContext。保留 click/keydown/touchstart 恢復監聽，Rice 第一個 VI 後恢復 SDL，頁面 visible 時恢復兩者；fork control 必須讀 `Module.SDL2.audioContext`（lexical `SDL2` 會靜默失效）。
  - 正式路徑：mobile 預設載入 64 MiB initial memory 的 rebuilt fork + triangle stream；desktop 維持 npm 1.5.7。`?n64Runtime=npm` / `?n64Runtime=fork` 可強制切換。
- **驗證**：
  - 主控台 `[N64 perf]` 每 5 秒輸出 VI/s、VI avg/max、long VI、recompiles、audio underruns（SDL source-side，非 Worklet underflow）。NTSC 穩定低於約 56 VI/s 代表核心未達 real-time；long VI 與 recompiles 同高代表 Wasm 重編譯卡點；recompiles 下降但 underruns 仍增，代表主執行緒長工作餓死音訊。
  - production preview 模擬兩個 context suspended，visibility 與 click 均觸發兩次 resume。
  - Pages：fork bundle、Wasm、data 共用 asset version 檔名，artifact 不完整則 build 失敗，Actions 依 repository name 設 `VITE_BASE_PATH`；驗收須確認不帶 query 的手機路徑選到 fork 並進入 3D 畫面，不能只看 HTTP 200。
- **限制**：單執行緒 Mupen64Plus/Rice Wasm；音訊緩衝只能遮蔽短暫 gap，持續 underrun 須先降低 renderer stall。

### N64-3：A/B 效能基準參數

- **用法**：`?n64Benchmark=1`：暖機 30 秒、採樣 60 秒，輸出 `[N64 benchmark result]`；未啟用時不覆寫正常設定。須同 ROM、場景、裝置與溫度比較。例：`?n64Benchmark=1&n64EmuMode=2&n64SkipFrame=1&n64Timing=0`。
- **參數**：`n64EmuMode=1|2`（cached interpreter / Wasm recompiler）、`n64SkipFrame=0|1`、`n64Timing=0|1`（rAF / timer）、`n64Runtime=fork`（固定 source/toolchain 重建版；省略為 npm 1.5.7 rollback）、`n64MobileTest=baseline|stream|full`（手機短測，固定 fork，10 秒暖機 + 20 秒採樣）。僅在 benchmark + fork 時生效：`n64NullVideo=1`（NoVideo plugin，黑屏為預期）、`n64SuppressDraw=1`（保留 Rice DList/texture/state，抑制主要 GL draw）、`n64PersistentBuffers=1`（triangle streaming ring）、`n64PersistentRectBuffers=1`（另加 rectangle ring，需搭配前者）。
- **狀態**：baseline/stream/full 手機簡測已完成；下一次只在另一個大型 renderer 調整通過本機三款遊戲驗收後安排。

### N64-4：iPhone 基準的瓶頸判讀

- **數據**（iPhone 17 Pro Max）：
  - SM64：recompiler 27.23 VI/s、cached interpreter 27.65 VI/s；recompiler 穩態仍 163 次 recompiles，吞吐量低約 1.5%，最長 VI 118 → 207 ms。關閉 SkipFrame 僅 27.65 → 27.06 VI/s（約 2.1%）。
  - MK64 / OoT（cached interpreter、no SkipFrame、rAF）：21.24 VI/s（平均 38.89 ms、最長 275 ms，比 SM64 慢約 21.5%，約即時 35%）/ 21.98 VI/s（43.37 ms、212 ms，約 36.6%）。OoT 90 秒內無 diagnostic，但不能據此宣稱長時間閃退已修復。
- **結論**：SkipFrame 收益小只代表它沒避開主要工作；N64-6 確認瓶頸在 Rice GL draw 入口與 WebGL 提交。降解析度不是首選，WebGPU 保留為 WebGL 優化不足時的候選。
- **崩潰分類**：benchmark 模式將 JS error、unhandled rejection、Mupen `setErrorStatus`、`webglcontextlost` POST 到開發伺服器 `/__n64-benchmark`，Vite 主控台以 `[N64 benchmark received]`、`event: diagnostic` 與 `type` 區分來源。Safari 直接終止頁面時來不及送出，需以 Web Inspector 或系統記錄確認。

### N64-5：rebuilt runtime（`n64Runtime=fork`）啟動失敗

- **症狀**：ROM 下載後即顯示啟動失敗。依序出現：無 diagnostic → `initWasmRecompiler` 的 `ReferenceError: wasmExports is not defined` → 588-page artifact 在 `startCore` Asyncify rewind 發生 `memory access out of bounds`（desktop 與 iPhone 皆可重現）→ 正式站另一次越界。
- **根因**：
  1. upstream `main.js` 是給 bundler 的來源入口（extensionless imports、`axios` bare import），不能直接當 browser module。
  2. Emscripten 3.1.25 的 exports 在 `Module['asm']`，舊 `corelib.js` 仍用不存在的 `wasmExports`。
  3. 加入 instrumentation 後仍沿用 npm 的 38,535,168-byte 初始記憶體。
  4. Windows `core.autocrlf=true` 把 binary `.data` 從 537,524 bytes 正規化成 515,609-byte Git blob，Actions 部署了損壞的 preload archive。
- **修正**：
  1. `npm run n64:build` 以 esbuild 產生 `main.bundle.js` 供 fork 載入，並新增 backend startup 與 `start()` rejection diagnostic。
  2. 版本化 core submodule patch，function table 與 memory 存取改用 `Module['asm']`。
  3. （2026-07-19）fork 改為 64 MiB（1024 pages），manifest 記錄 `initialMemoryBytes=67108864`，build 拒絕缺此值的 artifact。
  4. `.gitattributes` 加 `*.data binary`；bundle、data、Wasm 以相同 asset version 檔名原子發布。
- **驗證**：
  - 桌面完成 Rice/RSP/Input 初始化並輸出 VI telemetry；修復後 SM64、MK64 完成第一個 VI，OoT 完成啟動且無越界。
  - iPhone fork 對 npm baseline（5% 驗收門檻內，無相容性回歸；長時間遊玩的歷史閃退仍未排除）：

    | 遊戲 | npm VI/s | fork VI/s | 差異 | 平均 VI (ms) | 最長 VI (ms) |
    | --- | --- | --- | --- | --- | --- |
    | SM64 | 27.060 | 27.082 | +0.08% | 差異 < 0.4%（噪音） | 114 → 107 |
    | MK64 | 21.24 | 21.94 | +3.32% | 38.89 → 37.51 | 275 → 147 |
    | OoT | 21.98 | 22.70 | +3.29% | 43.37 → 41.92 | 212 → 116 |

### N64-6：Rice renderer 瓶頸定位與 triangle stream ring

- **量測方式**：instrumented fork 在 C 端累加 RSP、DList/RDP、present、audio plugin 與五個主要 draw 入口的 triangle/rectangle 時間與呼叫數，隨每 VI 一次的 `endStats` 傳回（`averageCoreResidualMs`、`averageTriangleDrawMs` 等欄位；DList/RDP 已含在 RSP 內，不可再從 residual 扣除；npm rollback 欄位為 0）。
- **SM64 結果**：

  | 模式 | VI/s | ms/VI | 重點 |
  | --- | --- | --- | --- |
  | 正常 Rice | 27.20 | 31.68 | RSP 28.22、DList 28.08（88.6%）、residual 3.45、present 0.012、audio 0.003 ms |
  | null-video（`n64NullVideo=1`） | 60.0 | 6.13 | max 9 ms、0 long VI、residual 6.12 ms |
  | no-draw（`n64SuppressDraw=1`） | 59.98 | 12.19 | DList 0.24 ms（parser/ucode/texture/state 照常執行） |

  約 27.84 ms/VI 位於 GL draw 入口與周邊 WebGL 提交，不應優先重構 R4300 或降解析度；維持 60 VI/s 時 renderer 預算約 10.55 ms/VI，DList 需減少至少 62.4%。應先處理 WebGL 同步點、client array 上傳與 draw batching，再評估 WebGPU。
- **null-video 無結果（bug）**：黑屏如預期但 90 秒後 server 收不到結果。Web cached-interpreter loop 以 `viArrived` 決定何時 yield，Rice 由 `VidExt_GL_SwapBuffers()` 遞增，但 dummy `UpdateScreen()` 為空，loop 永不返回 JS。修正：dummy video 在 `UpdateScreen()` 遞增 `viArrived`（不繪圖）；static console 辨識 `--gfx dummy` 以連接真正的 NoVideo plugin。
- **triangle stream ring**（`n64PersistentBuffers=1`）：position/fog、兩組 texture coordinates 與 color 交錯成 40-byte vertex，寫入單一 2.56 MB `GL_STREAM_DRAW` ring，改用 `glDrawArrays`；每 VI 第一批 orphan buffer、後續依序追加，每 draw 三次 upload 降為一次，批次後恢復原 client pointers。
- **iPhone 固定場景 A/B**（2026-07-19）：

  | 模式 | VI/s | ms/VI | DList ms | triangle ms | rectangle ms | underruns |
  | --- | --- | --- | --- | --- | --- | --- |
  | baseline | 16.71 | 57.69 | 48.16 | 0.469 | 46.47 | 706 |
  | stream | 38.22 | 21.39 | 18.70 | 0.078 | 18.36 | 290 |
  | full（+ rectangle ring，36-byte vertex） | 37.7 | 22.0 | — | — | 18.4 | 449 |
  | stream + audio 4096/2048 | 37.9 | 21.7 | — | — | 18.1 | 435 |

- **結論**：triangle ring 保留（VI/s +128.7%、DList −61.2%、underruns −58.9%）；rectangle 未修改卻同步下降，表示 client-array 同步等待會跨 draw 入口累積。rectangle ring 無收益，flag 維持關閉（使用者主觀較好但仍有輕微爆音，記為可能的 run-to-run 差異）。加大 audio buffer 未改善且延遲稍增，preset 已移除，iOS 維持 3072/1024；剩餘爆音應由降低 renderer stall 處理。

### N64-7：遊戲剛開始就離開，整個分頁卡死

- **症狀**：開始遊戲一秒內回到大廳，約有一半的機會分頁完全沒有反應，只能關掉重開。
- **根因**：核心停在一個畫面的中間等東西（Asyncify），這時關掉它，醒來後會在已經清空的卡帶上一直執行，永遠不把控制權還給瀏覽器。
- **修正**：`src/n64/frame-gate.ts`。離開前先等核心停在兩個畫面之間，停好才關；最多等 4 秒，核心已經不動時不會等不完。
- **驗證**：同一台機器上，修正前 30 次有 15 次卡死，修正後 30 次都沒有。

### N64-8：《瑪利歐網球》停在開頭商標

- **症狀**：出現商標後畫面不再變化。
- **根因**：這款遊戲讓動態重新編譯產生的程式出錯，核心就此停止；改用直譯執行則一切正常。
- **修正**：`src/n64/stable-mode.ts` 依卡帶代碼改用直譯。名單以外的遊戲遇到同樣的錯誤，會自動用直譯重開一次，並記在這台裝置上。

## NES — 整顆核心

核心規格見 [NES_SPECS.md](NES_SPECS.md)。NES-1～NES-7 是 2026-12-29 重寫之前的紀錄，裡面提到的函式多半已經不在。

### NES-11：照真機的時間重寫，和 Mesen 逐點比對

- **症狀**：畫面分割、中斷和取樣音效的時間和真機差一點。公開的硬體測試程式 148 個只過 49 個；遊戲庫有 11 款開不起來、5 款開得起來但玩不了，只好用 FCEUmm。每格要 1.9 ms，是自製核心裡最慢的。
- **根因**：處理器先做完一整個指令，畫面和聲音才補上，兩邊碰面的那一刻（讀 `$2002`、改捲動、取樣搶匯流排）對不準。畫面每一點都把所有規則檢查一遍，聲音每個取樣要乘兩千次，所以又慢。
- **修正**：`nes/` 整個資料夾重寫，依 [NESdev](https://www.nesdev.org/wiki/) 的說明寫，沒有使用其他模擬器的程式碼。
  - 整台機器只有一個時間（`mod.rs` 的 `cycle`）。處理器每碰一次記憶體就往前走一個週期；畫面和聲音平常不動，有人要看它們的時候才補到現在。
  - 會自己發生、處理器又一定要知道的事（VBlank、掃描線通知、聲音通知）先算好最早什麼時候會發生，到了才停下來看。
  - 一條線沒有人打擾就一次畫完，有人中途改設定才逐點畫。兩條路的結果用亂數比過。
- **按鍵早一格反應**：一格改在畫面剛畫完時結束，以前是下一張畫面開始前，所以按下去到看見結果少了 1/60 秒。
- **存檔**：開頭的 `NES-SAVE-1:` 不變，後面換成精簡的格式，一份從約 540 KB 變成 20～31 KB。以前的存檔由 `old_state.rs` 讀。舊版網站讀不了新存檔，會照實說讀不到，不會弄壞。新格式由 `fixtures/fc-state.bin` 固定住，發布後不能改。
- **怎麼比**：Mesen 有幾處沒有照文件做，所以在它的副本裡改正之後才比（見最後一項），兩邊用同樣的按鍵從開機一路跑。硬體測試程式則不看 Mesen，只看它自己說過不過。
- **驗證**：
  - 公開的硬體測試程式（[nes-test-roms](https://github.com/christopherpow/nes-test-roms)）148 個過 125 個；其他的是別種版本的 MMC3、要用眼睛看，或要人按手把的。AccuracyCoin 量得到的 149 項過 142 項，以前是 74 項。
  - 142 款各亂按 1,500 格：119 款的每一個指令和時間都和 Mesen 相同，6 款只有暫存器短暫不同，17 款中途走向不同，原因逐一查過（取樣開始播的時間、控制器沒接的位元、開機的初值）。畫面 71 款每一點都相同，49 款有 1～15 格差幾個點。
  - 存檔：142 款存下來放進另一台，接著 240 格的畫面和整台機器的狀態都相同。舊核心的存檔 131 款都接得起來。
  - 一次畫完和逐點畫，亂數 20,000 輪都相同。
  - 亂改過的存檔九百多萬份、內容是亂數的遊戲 15,000 個，沒有當掉也沒有卡住。
  - 在 Node 裡量，每格從 1.9 ms 降到 0.2 ms。
- **和 Mesen 不同、照文件做的地方**：成立的分支會讓中斷晚一個指令（[CPU_interrupts](https://www.nesdev.org/wiki/CPU_interrupts)）；讀控制器時沒接的位元是匯流排上剩下的值；VRC2 的 `$6000` 只有一個位元，其他也是匯流排的值。

### NES-12：讀 FCEUmm 的存檔 — 最後 16 款改用自製核心

- **症狀**：七寶奇謀、惡魔城傳說、110 合 1、115 合 1、260 合 1、快樂鼠、沙羅曼蛇、兵蜂 3、聖鬥士星矢 黃金傳說、打磚塊 2、幽遊白書 魔界最強列傳（自製核心沒有那種卡帶晶片），勇者鬥惡龍 3、勇者鬥惡龍 4、半熟英雄、瘋狂賽車、幽遊白書 爆鬥暗黑武術會（開得起來但玩不了），都用 FCEUmm 跑：不能連線，不能倒帶，上下還有黑邊。
- **根因**：
  - 沒有晶片：補上 VRC2、VRC3、VRC6、N163、87、115、70／152、157、235、255，見 `mappers.rs`、`boards.rs`。
  - 勇者鬥惡龍 3：聲音晶片發了不該發的中斷，遊戲一開機就跑飛（舊核心關掉聲音反而跑得起來）。
  - 勇者鬥惡龍 4：程式有 512 KB，前後半由圖案 bank 的一個位元決定，舊核心只看得到一半。
  - 瘋狂賽車：靠一個少見的硬體行為。開始畫圖時 `$2003` 不在開頭的話，精靈記憶體最前面的 8 個位元組會換成它指到的那 8 個。
  - 半熟英雄：卡帶是最早期的 MMC1，存檔記憶體關不掉。遊戲先關掉它又去讀，讀不到就全黑。
- **存檔**：`fceumm_state.rs` 讀 FCEUmm 的即時存檔，從同一個時刻接著跑，包括寫 EEPROM 寫到一半的時候；`old-core-saves.ts` 在開遊戲前換過來，規則和 [SNES-37](#snes-37讀-snes9x-的存檔--六款改用自製核心) 相同，舊的那一組不刪。`core-overrides.ts` 那份名單清空之後刪掉了，`tests/library-cores.test.ts` 確認遊戲庫的每一款 FC 和超任都由自製核心開得起來。
- **260 合 1**：檔頭寫 mapper 43，實際是 235。它有的板子把第二顆晶片插在旁邊的位置，檔案裡是連著放的，所以多看一次才選得到正確的遊戲。
- **驗證**：
  - 換核心之前，先在公開網站上用這 16 款各存自動存檔和兩格即時存檔，共 47 份，全部讀得到，畫面都對得上；遊戲內存檔一個位元組都沒少。
  - 沿路每隔一段存一份，約 700 份放進兩顆核心各自往下跑，畫面都對得上。
  - 為每一種晶片拼了一張小卡帶，22 份存檔都由網站用的那一版 FCEUmm 產生。把轉換的程式一處一處故意改壞，104 處都有測試會失敗。
  - 亂改過的存檔 32 萬份，沒有當掉也沒有卡住；讀不成的時候，正在跑的遊戲不受影響。
- **測試**：`fceumm_state.rs`、`tests/old-core-saves.test.ts`、`test:browser` 的「存檔不會不見」、`test:online` 的「以前用 FCEUmm 存的」。`tests/browser/fixtures/old-fceumm-saves.json.br` 是那批真的存檔，**不要用新版重新產生**。

## NES — CPU 時序

### NES-1：CPU 指令 off-by-one — Zombie Hunter 場景跳動

- **症狀**：Zombie Hunter 進入遊戲後場景跳動、部分文字顯示錯誤。
- **根因**：排除 APU、PPU scroll、Mapper 1 後定位到 `cpu_clock()`：指令執行本身佔 1 個 CPU cycle，但 `cycles` 未扣除，所有指令多耗 1 cycle，吞吐量降約 22%，VBlank handler 無法在時限內完成。
- **修正**：`cpu_clock()` 每次執行指令後 `cycles = cycles.saturating_sub(1)`。

## NES — Mapper

### NES-2：Mapper 225 鏡像反轉 — 合集遊戲藍屏

- **症狀**：64 合 1 遊戲開啟後藍屏。
- **根因**：FCEUX 使用 `setmirror(mirr ^ 1)`（MI_V=0、MI_H=1），原實作 bit13 對應相反。
- **修正**：bit13=0 → Horizontal，bit13=1 → Vertical。

### NES-3：Mapper 253 多重錯誤 — 龍珠 Z 破圖

- **症狀**：龍珠 Z 強襲賽亞人部分畫面破圖。
- **根因**：
  1. 缺少 CHR RAM 替換（`chrlo==4||5` 且 `!vlock`）
  2. 缺少 vlock 機制（`chrlo[0]==0xC8` 解鎖、`0x88` 鎖定）
  3. chrhi 儲存錯誤（`data & 0x10` → 應為 `data >> 4`）
  4. 地址解碼錯誤（應使用 FCEUX 公式）
- **修正**：以 FCEUX `253.cpp` 為參考完整重寫，新增 CHR RAM 混合映射。

### NES-8：MMC1 的圖案 RAM 不能分兩塊切換 — 伊蘇國背景錯亂

- **症狀**：《伊蘇國》背景圖案錯亂。
- **根因**：沒有圖案 ROM 的 MMC1 卡帶有 8 KB 圖案 RAM，一樣能分成兩塊 4 KB 切換。核心當成只有一塊，兩塊讀寫的都是第一塊，互相蓋掉。
- **修正**：`Mapper1` 至少算兩塊。
- **舊存檔**：第二塊是空的，直接讀進來背景會全黑，遊戲等不到狀態列畫出來就停住。所以讀到舊存檔時，把第一塊複製到第二塊：先和存檔當時看到的一樣，換場景後就正常。新存檔在 MMC1 `control` 用不到的位元 7 做記號來分辨，舊核心不受影響。
- **驗證**：單元測試；城鎮畫面與 FCEUmm 一致，野外也正常。在 30 個時間點存的舊存檔都能接著玩。FC 遊戲比對新舊核心，只有伊蘇國和伊蘇國 3 有變化。

### NES-9：伊蘇國 3 的檔頭寫錯 mapper — 背景和文字不見

- **症狀**：《伊蘇國 3》缺背景和文字。
- **根因**：檔頭寫 mapper 4，實際是 118（TxSROM）：背景用哪一頁由圖案 bank 的最高位決定，不是 `$A000`。
- **修正**：用 SHA-256 認出這款，打開 `chr_selects_screen`。檔頭會寫進存檔，所以不改 mapper 編號；`MirrorMode` 的新選項 `Pages` 加在最後面，舊存檔裡的編號不變。
- **舊存檔**：能接著玩，背景和文字都正常。狀態列維持存檔當時的樣子（缺外框和部分字），因為遊戲只在開始時畫一次。反過來，這款的新存檔不能拿到舊核心讀。
- **驗證**：單元測試涵蓋切換、舊存檔重新計算、存檔編號；開場和城鎮畫面與 FCEUmm 一致，也玩到了採石場。

### NES-10：台灣 16 張麻將的檔頭寫錯 mapper — 標題和骰子亂掉

- **症狀**：標題畫面和骰子的圖案錯亂，牌桌正常。
- **根因**：檔頭寫 mapper 113，實際是 [149](https://www.nesdev.org/wiki/INES_Mapper_149)（聖謙 SA-0036，只有這款用）：寫到 `$8000` 以上就換圖案，看最高位元。核心等的是寫到 `$4100`，圖案永遠不換。
- **修正**：用 SHA-256 認出這款，打開 `prg_write_selects_chr`。檔頭和存檔格式不變，新舊存檔互相讀得到。
- **驗證**：單元測試；標題、骰子、發牌到打牌都在瀏覽器裡看過。

### NES-15：檔頭寫錯的卡帶 — 遊戲裡的存檔留不下來

- **症狀**：《七龍珠 Z2》《七龍珠 Z3》《七龍珠 Z 外傳》《熱血時代劇》《伊蘇國 3》在遊戲裡存的進度，關掉就沒有了。《五子棋》重新開局後，上一盤的棋子還留在畫面上。
- **根因**：遊戲檔的檔頭寫錯。這五款沒有寫卡帶上有電池，核心就不會把存檔記憶體留下來；七龍珠那三款用的是一顆小小的 EEPROM，以前根本沒有做。五子棋把背景畫面的排法寫反了。
- **修正**：`boards.rs` 用程式加圖案的 CRC-32 認出 19 款，換成卡帶上真正的晶片、電池和排法。檔頭會寫進存檔拿來核對，所以不改檔頭。
- **驗證**：五款都匯出得了 8 KB 的電池存檔（以前是空的），EEPROM 每一步都有單元測試；《五子棋》1,500 格的畫面和 Mesen 完全相同。

## NES — PPU 畫面

### NES-13：顏色太暗 — 白色不是白的

- **症狀**：整個畫面偏暗，白色是灰的（236，不是 255），中間的灰是 152，應該是 171。
- **根因**：以前的調色盤是很多模擬器抄來抄去的舊表，平均比文件上的暗 11 階。
- **修正**：FC 直接輸出電視訊號，沒有 RGB。`ppu.rs` 的 `PALETTE` 改成從 [NESdev 記錄的訊號電壓](https://www.nesdev.org/wiki/NTSC_video)算出來：`$1D` 是黑、`$20` 是白，色相和彩度對齊文件上的日規表。
- **驗證**：和文件上的表平均差 4.1 階，和 Mesen 預設的差 3.2 階。單元測試用電壓重算 64 個顏色。

### NES-14：畫面最上面多出角色的碎片

- **症狀**：《所羅門之鑰》《忍者龜 3》《惡魔城》《冒險島 4》《洛克人 3》等十多款，畫面最上面幾條線一直有小碎片。
- **根因**：遊戲把用不到的精靈放在畫面下方藏起來（Y 在 248 以後）。核心算第幾列時繞了一圈，就把它們畫到最上面。
- **修正**：真機比的是現在這條線減 Y，不會繞。新核心照這樣選。
- **驗證**：和 Mesen 逐點比對，這些遊戲都沒有多出來的東西；電視示範的 49 段新舊並排看過。

## NES — APU 音頻

### NES-4：DMC 通道邏輯缺陷 — Captain Tsubasa II 音效消失

- **症狀**：部分音效聽不到，且有爆音。
- **根因**：DMC 缺少 `silence` 旗標，無資料時仍修改輸出電平；缺少濾波器導致 DC 偏移與高頻雜訊。
- **修正**：新增 silence 旗標、初始 bits_remaining=8、低通/高通濾波器、軟削波。

### NES-5：`$4017` 寫入延遲與 DMC 啟動時序 — FC 音樂細微差異

- **症狀**：部分 FC 遊戲音樂與參考模擬器相比，節奏、包絡或音效進入時機有些微差異。
- **根因**：
  1. `$4017` 寫入當下即重置 frame counter，5-step 模式也立即 clock quarter/half frame；硬體依 CPU cycle 奇偶延遲 3 或 4 CPU cycles，使 envelope、length counter、sweep、linear counter 的 clock 邊界提早。
  2. `$4015` 從 bytes_remaining 0 重新啟用 DMC 時未立即發出第一次 sample fetch request，首個 sample 偏晚。
- **修正**：
  1. 新增 `pending_frame_counter_write`，依 `cycle & 1` 延遲 3 或 4 CPU cycles 後才套用 mode / IRQ inhibit / immediate quarter+half frame clock。
  2. 需要 restart 時呼叫 `fetch_dmc_sample()` 產生初始讀取請求（後續由 NES-6 校正為依 parity 延後）。

### NES-6：DMC / frame counter / pulse 相位與主流模擬器不一致

- **症狀**：DMC 音高偏低或播放速度不對；包絡線、長度計數器與掃頻變化約快一倍；重寫 `$4003/$4007` 後 pulse 相位不一致。
- **根因**（對照 Mesen2 `Core/NES/APU/DeltaModulationChannel.cpp`、`ApuFrameCounter.h` 與 FCEUX `src/sound.cpp`、`documentation/tech/cpu/dmc.txt`）：
  1. DMC rate table 是 CPU cycle 間隔，DMC 必須每個 CPU cycle clock；428、380、…、54 需以 `period - 1` 載入倒數器才得到精確的 `period` cycles。
  2. NTSC frame counter 邊界為 7457、14913、22371、29829；4-step IRQ window 從 29828 開始，29829 才 clock 最後的 quarter/half frame；5-step 最後一步為 37281。原 Rust 值 3729、7457、11186、14915、18641 約為一半。
  3. pulse duty table 採反向計數相位；寫入 `$4003/$4007` 重設為 0 後，下一個 timer rollover 走到位置 7。
  4. DMC 啟用後第一次 fetch 依 CPU parity 延後 2 或 3 個 APU cycles；DMA 依序經過 halt、dummy、必要的 alignment 與 memory read。
- **修正**：
  1. DMC clock 移到每個 CPU cycle，以 `period - 1` 套用 NTSC rate table。
  2. 校正 4-step/5-step frame counter 的 NTSC CPU-cycle 邊界。
  3. pulse sequencer 改為 3-bit 反向計數，保留 length write 的位置重設。
  4. `$4015` 讀取立即解除 frame IRQ line，但 status bit 保留到下一個 APU cycle 才清除；`$4017` 的 IRQ inhibit 仍立即生效。
  5. DMC request 保留到資料真正交付，以 halt/dummy/alignment/read phase 執行：下一個 CPU slot 為偶數耗 3 slots、奇數耗 4 slots；stale request 可在 read 前取消；DMC ready 時可 steal OAM DMA 的 read slot，OAM 傳輸暫停該 slot。
- **驗證**：
  - Rust APU/emulator 測試涵蓋 DMC 精確週期、啟用/停用延遲、DMA parity、取消、OAM overlap、loop/IRQ/address wrap/silence、frame counter 邊界、IRQ acknowledge 與 pulse duty phase。
  - `cargo test --manifest-path nes-wasm/Cargo.toml --lib` 通過：79 個測試通過，3 個需 ROM 的手動 trace 測試預設忽略。
  - 限制：尚未以同一測試 ROM 對 FCEUmm、Nestopia 做 PCM golden comparison；CPU 尚非逐 bus cycle，未完整模擬 `$4000-$401F` internal bus conflict、controller bit deletion 與 DMC/OAM 同時進行時的所有讀取順序。

### NES-7：DMC 搶用 OAM DMA 讀取槽 — 足球小將 2 閃爍彩色方塊

- **症狀**：足球小將 2 開頭人物畫面間歇出現位置與顏色不定的 8x8 方塊（單張截圖不一定捕捉得到）；其他同時使用 DMC 與 OAM DMA 的遊戲也可能有短暫 sprite tile 雜訊。
- **根因**：DMC DMA 在偶數 CPU slot 搶走 OAM DMA 的 source read 後，下一個奇數 write slot 仍把殘留的 `dma_data` 寫入新 OAM 位址並前進 index，使 sprite 的 Y、tile、attribute 或 X byte 偶發重複/錯位。先前的 sprite Y row 修正只校正 CHR 取樣列，無法避免 OAM 被污染。
- **修正**：OAM DMA 新增 `dma_data_ready`：完成 source read 才允許下一個 write，寫入後立即清除；read 被 DMC 搶走時，write slot 停住直到下一次 read 取得資料。
- **驗證**：回歸測試預放 stale `dma_data`、讓 DMC 搶走 OAM read 後推進到 write slot，確認 OAM byte 與 DMA address 皆未變動。Rust suite 79 passed、3 ignored，`npm run build` 通過。

## Game Gear / Master System — 整顆核心

### GG-6：照真機的時間重寫，和 Genesis Plus GX 逐點比對

- **症狀**：《音速小子賽車 2》的路邊每條線都歪一點；《忍空》、《忍者蛙》、《米老鼠傳奇幻境》多出別的角色的碎片；聲音的細節也不對。四款和 Genesis Plus GX 比，沒有一款完全一樣。
- **根因**：一條掃描線全部做完，才處理一次中斷和畫面，中斷本身又不花時間。遊戲在半路上改的捲動、顏色，全部晚一條線才看得到。
- **修正**：整台機器只有一個時間（`emulator.rs` 的 `time`）。畫面和聲音晶片平常不動，遊戲要讀寫它們的時候才追到現在：先用舊的設定做到這一刻，再改。`gg/` 整個資料夾一起重寫，見 GG-7、GG-9～GG-12。依公開的硬體說明寫，沒有使用其他模擬器的程式碼。
- **存檔**：第一段的格式一個位元組都沒變，後面接一段 `EXCT`（`save.rs` 的 `Exact`）記錄確切的時間、聲音和手把，舊核心讀到之前就停了，所以新舊核心互讀都接得起來。兩段的格式都有測試固定住，發布後不能改。舊存檔沒有聲音的狀態，會先靜下來，等遊戲寫下一個音。
- **怎麼比**：
  - Genesis Plus GX 自己也有簡化的地方，所以在它的副本裡照硬體說明改正之後才比；真機驗證過的測試 ROM，則和沒改過的那一份並排看。
  - 它輸出前的濾波會少掉高音（7 kHz 剩 85%、15 kHz 剩 67%），我們的是平的，所以把它每一次的音量變化放進我們的濾波器，再一個取樣一個取樣比。
- **驗證**：
  - 四款各用三到五種按法（亂按或完全不按）跑 120,000 格，共 192 萬格：處理器的每個指令、畫面的每一點、聲音的每次變化都相同，只有遊戲在一條線中間改設定的地方例外，原因在下面。
  - 亂數產生的測試程式：模式 4、加高的畫面、舊模式共 184 個，換頁 104 個，手把和地區 20 個，全部相同。
  - 真機驗證過的 [SMSVDPTest](https://www.smspower.org/Homebrew/SMSVDPTest-SMS)：除了第一代主機才有的「Offscreen Y, col」，每一項都通過。
  - 狀態傳給另一台後兩邊各跑 900 格，四款共 216 次都相同（連線遊玩需要）。
  - 亂寫畫面晶片 6 萬輪、內容全是亂數的遊戲 5 萬個、動過手腳的存檔 2 萬份，核心都沒有停掉。
  - 測試本身也查過：把 60 個修正一次退回一個，每一個都有測試會失敗。
  - 瀏覽器用的核心在 Node 裡量，每格從 0.49 ms 降到 0.17 ms（四款平均）。
- **和 Genesis Plus GX 不同、照[硬體說明](https://www.smspower.org/uploads/Development/msvdp-20021112.txt)做的地方**：一條線中間改的設定從改的那一點開始變，它是整條一起變，《忍者蛙》、《忍空》、《米老鼠傳奇幻境》偶爾用到；精靈相碰的旗標每一點都看，它一條線只算一次；捲動時左邊空出來的幾點是邊框色；放大的精靈碰到左右邊緣時的畫法。

## Game Gear / Master System — Z80 CPU

### GG-1：DAA H 旗標不精確 — Ninku 開頭崩潰

- **症狀**：GG 忍空開頭動畫崩潰。
- **根因**：DAA 的 Half-Carry 旗標計算不正確。
- **修正**：採用 MAME/ZEXALL 公式 `H = ((original_a ^ corrected_a) & 0x10) != 0`。

### GG-2：INI/IND B 遞減時序 — Defenders of Oasis 選單不顯示

- **症狀**：選單無法顯示。
- **根因**：INI/IND 的 B 遞減在 mem_write 之後，不符 Z80 硬體時序。
- **修正**：順序改為 read port → decrement B → write memory。

### GG-10：中斷不花時間、IX 和 IY 的半邊拿錯

- **症狀**：每一格做的事比真機多一點，靠時間的畫面效果對不準；用到 IX、IY 半邊的遊戲會算錯。
- **根因**：接受中斷要 13 T（模式 2 是 19 T），以前是 0；`DD`、`FD` 開頭的搬移和加減拿成 H、L，還少算 4 T；一次搬一整塊的輸出入指令，旗標只改了兩個。
- **修正**：`cpu.rs` 照操作碼的位元拆開重寫。每個指令先加時間再動作，讀寫埠的那一刻才會準；手冊沒寫的旗標（第 3、5 位元）和內部暫存器 WZ 也照真機。
- **驗證**：公開題庫 [SingleStepTests](https://github.com/SingleStepTests/z80) 1,604,000 題（包括手冊沒寫的指令），暫存器、記憶體、埠和時間全部正確。

## Game Gear / Master System — VDP

### GG-3：Line IRQ / Frame IRQ 共用旗標 — 捲軸閃爍

- **症狀**：部分遊戲捲軸與 HUD 閃爍。
- **根因**：行中斷與幀中斷共用 `irq_pending`，讀取狀態時互相清除。
- **修正**：新增 `line_irq_pending` 獨立追蹤，`irq_pending` 動態計算。

### GG-4：CRAM 寫入邏輯錯誤 — 色盤異常

- **症狀**：色彩渲染異常。
- **根因**：CRAM latch 狀態機過於複雜，與 GG 硬體不符。
- **修正**：移除狀態機，偶數位址暫存、奇數位址組合寫入 12-bit RGB444。

### GG-5：精靈 Y 座標環繞 — GG 精靈消失

- **症狀**：GG 模式下某些精靈消失或位置錯誤。
- **根因**：Y >= 0xD1（209）的精靈應 wrap 到畫面頂部但未處理。
- **修正**：以 `(y_raw + 1) % 256` 計算實際 Y。

### GG-7：重寫畫面 — 賽車的路邊、多出來的碎片

- **症狀**：
  - 《音速小子賽車 2》：路的兩邊每條線都歪一點，地圖和賽道中間、畫面最下面各有一條雜點，別人的車疊在音速小子頭上。
  - 《忍空》、《忍者蛙》、《米老鼠傳奇幻境》：多出影子、血條和半顆寶石，兩個角色疊在一起時前後顛倒。
- **根因**：精靈清單用 `$D0` 結尾，以前只有 Master System 會停，Game Gear 把後面的舊資料也畫出來；編號小的精靈應該在上面，以前相反；每條線的捲動和中斷都晚一條線。
- **修正**：`vdp.rs` 把一條線分成抓背景、輸出、選下一條線的精靈，各自記得做到哪一點，所以半路上改設定，從改的那一點開始變。
- **一起補上的**：左邊遮掉的 8 點連精靈一起遮；放大的精靈；224、240 條線；SG-1000 留下來的舊模式；水平計數器（以前永遠是 0）；精靈相碰、太多的旗標什麼時候立起來；Game Gear 的顏色寫完第二個位元組才一起換。
- **驗證**：和 Genesis Plus GX 逐點比對，見 GG-6。同樣的時刻新舊核心各拍一張，《音速小子賽車 2》比賽中 450 張有 361 張不同，不同的地方看過細的畫面，都是上面這些。

### GG-8：忍空的對話是亂碼 — 翻譯版沒有做完

- **症狀**：標題和開頭的英文正常，走進地圖之後，對話變成「jj」、「evbqゃん」這種字。
- **根因**：這份 ROM 是 v0.1 的英文翻譯版。它把字型裡「あ」到「へ」29 個平假名改畫成 a 到 z、ū、逗號和撇號，標題和旁白翻好了，對話卻還是原本的日文，拿同樣的編號去查字型就變成英文字母。「jj」其實是「ここ」，「evbqゃん」是「おにいちゃん」。
- **修正**：`nes-wasm/src/gg/ninku.rs` 在載入時補字，只認 CRC32 相同的這一份。旁白有自己拿字的程式（`$7B08`），所以英文字母搬到同一頁結尾的空位給旁白用，原來的位置還給平假名。原版的字已經不在檔案裡，29 個字是照剩下的假名重新畫的。
- **沒有做的**：對話是日文原文，沒有翻譯。
- **驗證**：`tests/ninku-kana.test.ts` 真的跑到旁白和第一句對話，兩邊的字都要對。用亂數按鍵走了 50 萬格，和只有字型不同的版本比：記憶體相同，畫面只差在對話框的三行字。旁白和原檔比，除了少數幾段早或晚一格，每一點都相同。

## Game Gear / Master System — PSG 音頻

### GG-9：重寫聲音 — 雜訊太尖、高音有雜音

- **症狀**：爆炸和打擊的聲音太尖；高音旁邊有不該有的雜音；讀檔之後的聲音和一路玩下去不一樣。
- **根因**：雜訊每翻一次面就換下一個，真機是兩次才換，所以高了八度；寫給雜訊的第二個位元組被忽略；頻率 0 和 1 被當成靜音，可是有些遊戲放人聲，就是把頻率設到最高再快速改音量（遊戲庫的四款沒用到）；每隔一段時間才看一次輸出，太高的音折回來變成雜音；存檔裡沒有聲音晶片的狀態。
- **修正**：`psg.rs` 只記每個聲道下一次翻面的時間，`synth.rs` 把每次音量變化換成濾好高音的階梯，再慢慢去掉直流。聲音的狀態放進存檔的第二段。
- **音量**：四款的平均和以前差不到 4%。《音速小子賽車 2》和《忍者蛙》最大聲的時候偶爾碰到上限，1,470 萬個取樣裡各有 48 個和 17 個。
- **驗證**：和 Genesis Plus GX 的比對見 GG-6；`synth.rs` 的測試量過 874 Hz、7.0 kHz 和 14.9 kHz，音量都在該有的 1% 以內，折回來的雜音小於千分之一。

## Game Gear / Master System — 手把和卡帶

### GG-11：讀檔、倒帶後按著的鍵被放開，朋友觀戰時按鍵沒有作用

- **症狀**：按著方向鍵讀檔或倒帶，要放開再按才會動；朋友來觀戰的時候，所有按鍵都沒有反應。
- **根因**：網站會把兩支手把的狀態都送進核心。核心沒看是哪一支，第二支「全部放開」，第一支按著的鍵就跟著放開了。
- **修正**：`set_button` 分清楚是哪一支。Game Gear 只有一支，Master System 有兩支。
- **驗證**：用網站的 WASM 照同樣的順序送兩支手把：以前《忍空》和《音速小子賽車 2》跑出來和完全沒按一樣，現在和只送第一支時相同。

### GG-12：Master System 和特殊卡帶補齊

- **症狀**：Master System 按暫停沒有反應；Codemasters 和韓國製的卡帶換不了頁；重新開始遊戲，畫面、聲音和換頁還留著上一次的。
- **根因**：都沒有做，Codemasters 的判斷也關著。
- **修正**：
  - 暫停鍵直接打斷處理器；埠 `$3E`、`$3F` 和地區接腳。主機的地區照卡帶標頭的地區碼，以前一律當成外銷機。
  - `cartridge.rs` 從卡帶內容認出 Codemasters（`$7FE6` 的總和）和韓國製（寫 `$A000`）的換頁電路；電池記憶體可以蓋住 `$C000`；48 KB 以下的直接接上去。
  - 全新的電池記憶體是 `$FF`，不是 0。
- **驗證**：換頁、手把和地區的測試程式見 GG-6。遊戲庫裡沒有這幾種卡帶，沒有用真的遊戲試過。

## Game Boy — Joypad

### GB-1：方向鍵完全無法操作

- **症狀**：GB 遊戲方向鍵無反應。
- **根因**：`read()` 中 `result` 低 4 位初始為 0x0，方向 bank AND 結果永遠為 0x00，等同所有方向同時按下。
- **修正**：低 4 位初始化為 0x0F（全部放開），由選取的 bank 以 AND 清除對應 bit。
