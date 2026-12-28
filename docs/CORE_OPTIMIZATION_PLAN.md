# 模擬核心優化與相容性計畫

> 現況：各主機已不再靜默降級未支援的格式，並完成若干時序修正。下一步的重點是先擴充正式 Rust/Wasm 核心的 conformance 測試，再修改硬體時序。
> N64 的詳細計畫另見 [N64_CORE_OPTIMIZATION_PLAN.md](N64_CORE_OPTIMIZATION_PLAN.md)。

## 已完成

**共用 UI 與音訊**

- 所有原生確認與錯誤提示，都改用與遊戲讀取卡一致的站內對話框。
- 伺服器提供 `Content-Length` 時顯示實際下載百分比；ZIP 解壓時顯示 JSZip 的實際進度；沒有可靠資料時不顯示百分比。
- 點選遊戲畫面下方的 `H5-NES` 標題可以返回主機選單。確認後會先保存 SRAM，再停止模擬與 N64 backend，最後還原首頁。
- 音訊輸出從 deprecated 的 `ScriptProcessorNode` 遷移到 AudioWorklet；模擬的開始、停止與靜音狀態會同步到音訊執行緒。

**N64**

- 所有手機 profile 都固定為 320x240。iOS 使用 cached interpreter、rAF 與 no-SkipFrame；Android 依 profile 使用 dynamic recompiler、timer 與 SkipFrame。
- 手機使用 64 MiB fork + triangle streaming ring；桌機使用 npm runtime，可用 `?n64Runtime=npm` 回退。
- SDL 發生 underrun 時保留可播放的前段，只對不足的尾端補靜音。
- 首頁說明改為「建議在電腦上玩」。N64 profile 測試與完整 production build 均通過。

**NES**

- 未實作的 mapper 與 NES 2.0 擴充格式會明確拒絕載入，不再靜默改用 Mapper 0。既有 mapper 的 NES 2.0 submapper 0 與標準容量編碼可正常載入。
- IRQ 改為依 APU/Mapper 的當前 level 重算。MMC3 IRQ 只在 `$E000` acknowledge 後解除，修正 Captain Tsubasa II 的幽靈 IRQ 與 stack frame 損壞；已加入回歸測試。Captain Tsubasa II 與 Super Mario Bros. 3 已通過瀏覽器啟動畫面驗證。
- 加入 NTSC frame PPU clock 基線測試。

**SNES**

- 修正 65816 16-bit decimal ADC 無法設定 carry 的問題，並加入 `9999 + 1` 回歸測試。
- SPC700 的 256 個 opcode 由 exhaustive match 強制覆蓋，移除 unknown-as-NOP fallback。
- slow ROM、FastROM、WRAM/I/O bus access penalty 已接入每條指令的 master clock 計算。
- 水平捲動改用硬體的 PPU1/PPU2 雙 latch，細捲動可以逐像素更新，並有 0-15px 的 register-level 回歸測試。

**GB**

- 未實作的 MBC 或 cartridge type 會明確拒絕載入，不再降級為 NoMBC。

## N64

目前可玩的後端是 `mupen64plus-web` 1.5.7（Mupen64Plus + Rice/WebGL2）。手機使用可重建的 64 MiB fork 與 triangle streaming ring，桌機使用 npm runtime。`nes-wasm/src/n64` 只是 scaffold，還沒有音訊、RCP、PIF/SI 與完整 CPU，不能取代現有後端。主要瓶頸是 Rice 的 GL draw 入口與 WebGL 資料提交，不是 VR4300。

後續路線依序是：renderer batching 與同步等待；現有後端的低風險優化，包括逐遊戲 Rice override 與 context-loss UI；接著做替換核心 PoC。PoC 要使用維護中的成熟核心，必須包含 VR4300 dynarec、RSP、RDP、AI、PIF 與存檔，不延伸 Rust scaffold 自行開發；只有在目標手機至少快 20%，且三款驗收遊戲相容性不退步時才替換。最後才評估 WebGPU。WebGPU 只能改善 RDP 圖形工作，必須保留 WebGL2 fallback；Threads 版本需要 COOP/COEP。最終驗收要在 Android Chrome 與 iPhone Safari 各測 15 分鐘。

完整的數據、決策與分階段計畫見 [N64_CORE_OPTIMIZATION_PLAN.md](N64_CORE_OPTIMIZATION_PLAN.md)，iPhone 音訊見 [N64_IPHONE_AUDIO.md](N64_IPHONE_AUDIO.md)。

## 各主機待辦

### FC / NES

2026-12-29 照真機的時間重寫了整顆核心，遊戲庫的 142 款全部由它跑，做法、驗證和少數例外見 [NES-11](TROUBLESHOOTING.md#nes-11照真機的時間重寫和-mesen-逐點比對)。支援的 mapper：0、1、2、3、4、7、11、15、16、19、22、23、24、26、66、70、71、73、87、113、115、118、149、152、155、157、202、206、225、227、235、245、253、255。

公開的硬體測試程式沒有放進專案。要重跑時，照 `nes/tests.rs` 的 `public_test_programs` 上的說明下載，用環境變數 `NES_TEST_ROMS` 指到資料夾。

- **P1**：玩家在實機上回報的問題，先用同一份 ROM 和 Mesen 比，再改。
- **P2**：依玩家自己載入的遊戲補 mapper（沒做的會改走 FCEUmm）。NES 2.0 的擴充欄位、PAL、磁碟機、光線槍和其他特殊控制器還沒做；《打磚塊 2》的旋鈕目前用十字鍵代替。

### SFC / SNES

2026-12-27 照真機的時間重寫了 65816、PPU、SPC700/S-DSP、DMA/HDMA 和 CX4，DSP-1 也對過。35 款的畫面和聲音與 Snes9x 相同，做法、驗證和少數例外見 [SNES-32](TROUBLESHOOTING.md#snes-32照真機的時間重寫和-snes9x-逐點比對)。

處理器的公開題庫太大，沒有放進專案。要重跑時，照 `cpu.rs`、`spc700.rs` 測試上的說明下載，用環境變數指到資料夾。

- **P1**：玩家在實機上回報的問題，先用同一份 ROM 和 Snes9x 比，再改。
- **P2**：SuperFX 還沒做，走 Snes9x。SA-1、S-DD1、SPC7110 已經做好，目錄裡的三款都比對過（[SNES-36](TROUBLESHOOTING.md#snes-36卡帶裡的-sa-1s-dd1spc7110--三款只能用-snes9x-跑)）；別的遊戲要改用自製核心，先和 Snes9x 比對，再加進 `VERIFIED_CHIP_GAMES`。

### Game Boy / Game Boy Color

目前是 DMG 核心，支援 MBC1/MBC3/MBC5。副檔名接受 `.gbc`，但尚未證明支援完整的 CGB 模式。

- **P0**：若未實作 CGB VRAM/WRAM bank、彩色 palette、double speed 與 HDMA，UI 應標示為 DMG 相容模式，不宣稱完整支援 GBC。
- 補 MBC2、HuC1/HuC3 與 RTC 持久化測試。

### Game Gear / Master System

兩者共用 Z80、VDP、PSG 與換頁電路。2026-12-29 照真機的時間重寫了整顆核心，四款的畫面和聲音與 Genesis Plus GX 相同，做法、驗證和少數例外見 [GG-6](TROUBLESHOOTING.md#gg-6照真機的時間重寫和-genesis-plus-gx-逐點比對)。

處理器的公開題庫太大，沒有放進專案。要重跑時，照 `cpu.rs` 測試上的說明下載，用環境變數指到資料夾。

- **P1**：玩家在實機上回報的問題，先用同一份 ROM 和 Genesis Plus GX 比，再改。
- **P2**：核心已經有、網站還沒接上的：Game Gear 的立體聲（現在混成單聲道）、Master System 的第二支手把。
- **P2**：依 ROM 需求補 YM2413 FM 音源、93C46 電池記憶體（幾款棒球遊戲）、PAL 50 Hz、第一代 Master System 的差異、3D 眼鏡和其他韓國製換頁電路。有些 `.gg` 其實要用 Master System 模式跑，從檔案本身看不出來，也還沒有做。未支援的硬體要在載入時提示。

### FBNeo Arcade

使用成熟的外部 Wasm 核心，但 UI 只接受固定的 17 個 driver/ZIP set，bundle 約 25 MB。

- **P1**：把 driver 支援清單、ROM CRC 與缺檔訊息結構化，並驗證切換遊戲後 Wasm instance 可以回收。
- **P2**：拆分 arcade chunk/runtime 的預載策略，避免不玩街機的使用者承擔下載與記憶體成本。

## 測試基線說明

- 測舊 TypeScript 核心的 `cpu/ppu/mapper` 測試已隨舊核心一併移除（它們從未測到正式的 Rust/Wasm 遊戲路徑）。
- Rust 原始碼只有 N64 cartridge、NES mapper、GB MBC 與 SNES decimal ADC 的少量單元測試，距離 CPU/PPU/APU conformance coverage 還很遠。應先擴充正式核心測試，再修改硬體時序，以免修好一款遊戲卻弄壞另一款。

## 效能量測與 Worker 評估（2026-10）

以效能面板（`?perf=1`）在桌機 Chrome 量測，並用 DevTools 把 CPU 降速 4 倍模擬中低階手機。數字是每次畫面更新花在模擬上的平均毫秒數，畫面預算約 16.7 ms。

| 遊戲 | 後端 | 一般 CPU | 降速 4 倍 |
|---|---|---|---|
| 超級瑪利歐（FC） | 自製 WASM | 60 fps，約 4 ms | 約 44 fps，音訊斷音 |
| 瑪利歐樂園 2（GB） | 自製 WASM | 60 fps，約 1 ms | 60 fps |
| 超級瑪利歐世界（SFC） | 自製 WASM | 60 fps，約 3.5 ms | 約 45 fps，音訊斷音 |
| 瑪利歐賽車、阿拉丁 | EmulatorJS | 60 fps | 60 fps |
| Pac-Man、KOF 97 | FBNeo | 60 fps，約 1 ms | 60 fps |

- **FC 熱點**：具名剖析顯示每幀約三成花在 FCEUmm 品質的音訊 FIR 重取樣（1,024 階、每個輸出取樣約 2,000 次乘加）。已改寫內迴圈並重新啟用 wasm-opt，FC 每幀約 3.6 ms → 2.9 ms，輸出與舊版逐位元相同。
- **Worker 結論：暫不遷移。** 桌機一般 CPU 下所有核心都只用掉不到三成預算，沒有長幀或斷音；只有 FC／SFC 自製核心在降速 4 倍時掉幀。遷移到 Worker 需要改寫輸入、畫面傳遞（OffscreenCanvas）、音訊、同步存檔與自動存檔、倒帶、以及每幀讀取核心記憶體的中文化圖層，風險高。
- **2026-12 更新**：核心改出一般版與快速版兩份，FC 的畫面也不再每一點都檢查所有時機。降速 4 倍時，每個畫面 FC 約 10 ms、SFC 約 12 ms，都在 60 fps 上下，上表最後一欄的掉幀已經改善，更沒有遷移到 Worker 的必要。做法與數字見 [ARCHITECTURE.md](ARCHITECTURE.md)。
- **下一步**：先用效能面板在實機手機收集數據。若實機上 FC／SFC 的模擬 fps 低於 60 或斷音數持續增加，再把自製核心遷移到 Worker 作為獨立專案。
