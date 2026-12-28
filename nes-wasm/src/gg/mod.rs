// ============================================================
// Game Gear / Master System 模擬器核心
// ============================================================
// cpu.rs        Z80 處理器
// vdp.rs        畫面晶片
// psg.rs        聲音晶片，synth.rs 把它的方波換成取樣
// cartridge.rs  卡帶換頁和電池記憶體
// joypad.rs     手把、地區和連線埠
// emulator.rs   把上面這些接起來
// save.rs       即時存檔
// ninku.rs      《忍空》翻譯版缺的平假名
// ============================================================

pub mod cpu;
pub mod vdp;
pub mod psg;
pub mod synth;
pub mod cartridge;
pub mod joypad;
pub mod emulator;
mod ninku;
mod save;
