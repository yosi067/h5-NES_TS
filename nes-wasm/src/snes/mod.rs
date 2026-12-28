// ============================================================
// 超級任天堂 (SNES/SFC) 模擬器核心
// ============================================================
// cpu        主處理器 65C816 的指令
// board      記憶體怎麼排、時間怎麼走、中斷
// dma        資料傳輸 DMA／HDMA
// ppu        畫面晶片的暫存器和記憶體；picture 把一條掃描線畫出來
// apu        聲音這一側：spc700 是音效處理器，sdsp 是音效晶片
// cartridge  卡帶；dsp1、cx4、sa1、sdd1、spc7110（和它的時鐘 rtc4513）是部分卡帶裡的輔助晶片
// save       即時存檔；old_sound 是舊存檔裡聲音那一段的格式，snes9x_state 讀 Snes9x 的即時存檔
//
// 處理器、畫面、聲音都和 Snes9x 逐個指令、逐個點、逐個取樣比對過，做法記在 docs/TROUBLESHOOTING.md。
// ============================================================

pub mod apu;
pub mod board;
pub mod cartridge;
pub mod controller;
pub mod cpu;
pub mod cx4;
mod debug;
pub mod dma;
pub mod dsp1;
pub mod emulator;
mod old_sound;
mod picture;
pub mod ppu;
mod rtc4513;
mod save;
pub mod sa1;
pub mod sdd1;
pub mod sdsp;
mod snes9x_state;
mod spc700;
pub mod spc7110;
