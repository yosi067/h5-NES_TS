// ============================================================
// 除錯用：把超任核心的狀態寫成文字，給開發者主控台看（window.debugState() 之類）
// ============================================================

use super::emulator::SnesEmulator;

impl SnesEmulator {
    pub fn debug_state(&self) -> String {
        let (cpu, board) = (&self.cpu, &self.board);
        let (regs, time, ppu, apu, dma) = (&board.regs, &board.time, &board.ppu, &board.apu, &board.dma);
        let hex = |bank: u8, start: u16| (0..8u16).map(|i| format!("{:02X}", board.peek((bank as u32) << 16 | start.wrapping_add(i) as u32))).collect::<Vec<_>>().join(" ");
        let hdma: Vec<String> = dma.channels.iter().enumerate().filter(|(i, _)| dma.hdma_enable >> i & 1 != 0).map(|(i, c)| {
            format!("ch{i}(→21{:02X} ctrl={:02X} {:02X}:{:04X} data={:02X}:{:04X} lines={:02X})", c.b_addr, c.control, c.a_bank, c.hdma_addr, c.hdma_bank, c.count, c.hdma_line_counter)
        }).collect();
        format!(
            "CPU: PC={:02X}:{:04X} A={:04X} X={:04X} Y={:04X} SP={:04X} P={:02X} DP={:04X} DB={:02X} E={} stopped={} waiting={}\n\
             Bytes@PC: {}\nStack@SP+1: {}\n\
             Beam: line={} clock={} field={} | NMITIMEN={:02X} HTIME={} VTIME={} nmi={}/{} irq={}\n\
             PPU: force_blank={} brightness={} mode={} size={:?}\n\
             M7: a={} b={} c={} d={} hofs={} vofs={} cx={} cy={} sel={:02X}\n\
             HDMA: enable={:02X} active={:02X} [{}]\n\
             Cart: {:?} title={} dsp1={} cx4={}\n\
             APU: PC={:04X} A={:02X} X={:02X} Y={:02X} SP={:02X} PSW={:02X} ports in={:02X?} out={:02X?} clock={}/{}\n\
             Frame={}",
            cpu.pb, cpu.pc, cpu.a, cpu.x, cpu.y, cpu.sp, cpu.p, cpu.dp, cpu.db, cpu.emulation, cpu.stopped, cpu.waiting,
            hex(cpu.pb, cpu.pc), hex(0, cpu.sp.wrapping_add(1)),
            ppu.line, time.clock, ppu.field, regs.nmitimen, regs.htime, regs.vtime, time.nmi_pending, time.nmi_flag, time.irq_line,
            ppu.force_blank, ppu.brightness, ppu.bg_mode, ppu.screen_size(),
            ppu.m7a, ppu.m7b, ppu.m7c, ppu.m7d, ppu.m7hofs, ppu.m7vofs, ppu.m7x, ppu.m7y, ppu.m7sel,
            dma.hdma_enable, dma.hdma_active, hdma.join(" "),
            board.cart.map_mode, board.cart.title, board.dsp1.present, board.cx4.present,
            apu.pc, apu.a, apu.x, apu.y, apu.sp, apu.psw, apu.ports_from_cpu, apu.ports_from_spc, apu.clock, apu.now,
            self.frame_count,
        )
    }

    /// 混色和視窗的設定
    pub fn debug_ppu_color_state(&self) -> String {
        let ppu = &self.board.ppu;
        format!(
            "CGWSEL={:02X} clip={} prevent={} add={} | CGADSUB={:02X} sub={} half={} layers={:06b}\n\
             TM={:02X} TS={:02X} TMW={:02X} TSW={:02X}\nW12SEL={:02X} W34SEL={:02X} WOBJSEL={:02X} WH={:?} WBGLOG={:02X} WOBJLOG={:02X}\n\
             Brightness={} ForceBlank={} Mode={} BG3Pri={} Mosaic={:02X} SETINI={:02X}\nFixedColor=({},{},{}) CGRAM[0]={:04X}\nFrame={}",
            ppu.cgwsel, ppu.cgwsel >> 6, ppu.cgwsel >> 4 & 3, if ppu.cgwsel & 2 != 0 { "sub" } else { "fixed" },
            ppu.cgadsub, ppu.cgadsub & 0x80 != 0, ppu.cgadsub & 0x40 != 0, ppu.cgadsub & 0x3F,
            ppu.tm, ppu.ts, ppu.tmw, ppu.tsw, ppu.w12sel, ppu.w34sel, ppu.wobjsel, ppu.wh, ppu.wbglog, ppu.wobjlog,
            ppu.brightness, ppu.force_blank, ppu.bg_mode, ppu.bg3_priority, ppu.mosaic, ppu.setini,
            ppu.fixed_color_r, ppu.fixed_color_g, ppu.fixed_color_b, ppu.cgram[0], self.frame_count,
        )
    }

    pub fn debug_dsp_voices(&self) -> String {
        self.board.apu.dsp.describe()
    }

    /// 第 N 個聲道不出聲（位元 N）
    pub fn debug_set_voice_mute(&mut self, mask: u8) {
        self.board.apu.dsp.muted = mask;
    }

    /// 前幾個顏色，一排 16 個
    pub fn debug_cgram(&self, count: u16) -> String {
        self.board.ppu.cgram[..(count as usize).min(256)].chunks(16).enumerate().map(|(row, colors)| {
            let colors: Vec<String> = colors.iter().map(|c| format!("{c:04X}({:2},{:2},{:2})", c & 31, c >> 5 & 31, c >> 10 & 31)).collect();
            format!("{:3}: {}\n", row * 16, colors.join(" "))
        }).collect()
    }

    /// 精靈和背景圖塊的位置，以及畫面上的前 16 個精靈
    pub fn debug_sprite_info(&self) -> String {
        let ppu = &self.board.ppu;
        let mut out = format!(
            "PPU: mode={} brightness={} force_blank={} TM={:02X} TS={:02X}\nOBJ: size={} base={:04X} gap={:04X} rotate={} addr={:03X}\n",
            ppu.bg_mode, ppu.brightness, ppu.force_blank, ppu.tm, ppu.ts, ppu.obj_size, ppu.obj_base, ppu.obj_name_select, ppu.oam_priority, ppu.oam_addr,
        );
        for bg in 0..4 {
            out += &format!("BG{}: map={:04X} tiles={:04X} scroll=({},{})\n", bg + 1, ppu.bg_tilemap_addr[bg], ppu.bg_chr_addr[bg], ppu.bg_hscroll[bg], ppu.bg_vscroll[bg]);
        }
        let sprites = ppu.oam[..512].chunks(4).enumerate().map(|(i, s)| {
            let extra = ppu.oam[512 + i / 4] >> (i % 4 * 2) & 3;
            (i, s, s[0] as i32 - if extra & 1 != 0 { 256 } else { 0 }, extra & 2 != 0)
        });
        for (i, s, x, large) in sprites.filter(|(_, s, x, _)| s[1] < 224 && *x > -64).take(16) {
            out += &format!("  spr{i}: x={x} y={} tile={:X}{:02X} palette={} priority={} large={large}\n", s[1], s[3] & 1, s[2], s[3] >> 1 & 7, s[3] >> 4 & 3);
        }
        out
    }

    pub fn debug_read_mem(&self, bank: u8, addr: u16, count: u16) -> String {
        let bytes: Vec<String> = (0..count).map(|i| format!("{:02X}", self.board.peek((bank as u32) << 16 | addr.wrapping_add(i) as u32))).collect();
        format!("{bank:02X}:{addr:04X}: {}", bytes.join(" "))
    }

    /// 接下來 count 個指令，每個一行（會真的往前跑）
    pub fn debug_step_trace(&mut self, count: u32) -> String {
        let mut out = String::new();
        for _ in 0..count {
            while !self.begin() {}
            let (cpu, board) = (&self.cpu, &self.board);
            let at = (cpu.pb as u32) << 16;
            let bytes: Vec<String> = (0..4u16).map(|i| format!("{:02X}", board.peek(at | cpu.pc.wrapping_add(i) as u32))).collect();
            out += &format!(
                "{:3}:{:4} {:02X}:{:04X} {} A={:04X} X={:04X} Y={:04X} S={:04X} D={:04X} DB={:02X} P={:02X}\n",
                board.ppu.line, board.time.clock, cpu.pb, cpu.pc, bytes.join(" "), cpu.a, cpu.x, cpu.y, cpu.sp, cpu.dp, cpu.db, cpu.p,
            );
            self.cpu.instruction(&mut self.board);
        }
        out
    }

    /// 先跑幾格，再記錄指令
    pub fn debug_run_then_trace(&mut self, frames: u32, trace_count: u32) -> String {
        (0..frames).for_each(|_| self.frame());
        self.debug_step_trace(trace_count)
    }

    /// 跑到程式進入某一段為止，再記錄指令
    pub fn debug_run_until_pc_in_range(&mut self, bank: u8, low: u16, high: u16, max_frames: u32, trace_count: u32) -> String {
        for _ in 0..max_frames {
            while self.begin() {
                if self.cpu.pb == bank && (low..=high).contains(&self.cpu.pc) {
                    return self.debug_step_trace(trace_count);
                }
                self.cpu.instruction(&mut self.board);
            }
        }
        format!("{max_frames} 格之內沒有跑到 {bank:02X}:{low:04X}–{high:04X}")
    }
}
