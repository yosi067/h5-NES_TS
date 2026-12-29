# 模擬核心優化與相容性計畫

> 現況：各主機已不再靜默降級未支援的格式，並完成若干時序修正。下一步的重點是先擴充正式 Rust/Wasm 核心的 conformance 測試，再修改硬體時序。
> N64 另見 [N64 核心](N64_CORE_OPTIMIZATION_PLAN.md)。

## 已完成

**共用 UI 與音訊**

- 所有原生確認與錯誤提示，都改用與遊戲讀取卡一致的站內對話框。
- 伺服器提供 `Content-Length` 時顯示實際下載百分比；ZIP 解壓時顯示 JSZip 的實際進度；沒有可靠資料時不顯示百分比。
- 點選遊戲畫面下方的 `H5-NES` 標題可以返回主機選單。確認後會先保存 SRAM，再停止模擬與 N64 backend，最後還原首頁。
- 音訊輸出從 deprecated 的 `ScriptProcessorNode` 遷移到 AudioWorklet；模擬的開始、停止與靜音狀態會同步到音訊執行緒。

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
- 2026-12-29 照真機的時間重寫整顆核心，畫面和 SameBoy 逐格相同，見 [GB-2](TROUBLESHOOTING.md#gb-2照真機的時間重寫和-sameboy-逐格比對)。

## N64

處理器、畫圖、步調和聲音在 2026-12-29 重做，電腦和手機用同一份自己重建的 Mupen64Plus，見 [N64 核心](N64_CORE_OPTIMIZATION_PLAN.md) 和 [N64 聲音](N64_IPHONE_AUDIO.md)。剩下的是實機驗收：Android Chrome 和 iPhone Safari 各玩 15 分鐘。

`nes-wasm/src/n64` 只是早期的骨架，沒有聲音、繪圖處理器和完整的 CPU，不在使用中。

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

目前只做黑白機（DMG）。2026-12-29 照真機的時間重寫，五款遊戲的畫面和 SameBoy 逐格相同，硬體測試的結果和少數例外見 [GB-2](TROUBLESHOOTING.md#gb-2照真機的時間重寫和-sameboy-逐格比對)。支援 MBC1（含多合一）、MBC2、MBC3／MBC30（含時鐘）、MBC5、HuC1、MMM01。副檔名接受 `.gbc`，但一律用黑白模式跑。

別人的測試程式不放進專案。要重跑時下載 [game-boy-test-roms](https://github.com/c-sp/game-boy-test-roms) v7.0，每一套的資料夾裡都有怎麼算通過的說明。

- **P0**：若未實作 CGB VRAM/WRAM bank、彩色 palette、double speed 與 HDMA，UI 應標示為 DMG 相容模式，不宣稱完整支援 GBC。
- **P2**：卡帶的時鐘只跟著遊戲時間走。要讓它在關掉遊戲的時候也走，得另外存現實時間，不能改電池存檔的格式。
- **P2**：HuC3、MBC6、MBC7、TAMA5、相機還沒做，載入時會拒絕。目錄裡沒有這些遊戲。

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
- FC、GB、GG/SMS、超任四顆自製核心都照真機的時間重寫過，也各有自己的測試（`npm run test:rust`）；每一條修正都有測試守著。改硬體時序時，除了跑測試，還要照各章「整顆核心」那一條的方法和參考模擬器逐格比對，以免修好一款遊戲卻弄壞另一款。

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
- **2026-12 更新**：核心改出一般版與快速版兩份，四顆自製核心都照真機的時間重寫過，也都比以前快。降速 4 倍時，每個畫面 GB 約 0.3 ms、GG 約 0.7 ms、FC 約 1.6 ms、SFC 約 4～5 ms，都維持 60 fps，上表最後一欄的掉幀已經改善，更沒有遷移到 Worker 的必要。做法與數字見 [ARCHITECTURE.md](ARCHITECTURE.md)。
- **下一步**：先用效能面板在實機手機收集數據。若實機上 FC／SFC 的模擬 fps 低於 60 或斷音數持續增加，再把自製核心遷移到 Worker 作為獨立專案。
