//! 代理页：只有一个系统代理开关。
//!
//! 点一下写注册表 ProxyEnable / ProxyServer，再通知系统刷新，正在运行的程序立即生效。
//! Clash Verge 没在跑时开关置灰，避免打开系统代理却没人接流量。
use crate::{
    app::{App, Cmd, PROXY_H, PW},
    paint::{mix, Card, H},
    theme::{self, W},
};
use eframe::egui::{self, Color32};

const MUTED: Color32 = Color32::from_rgb(150, 150, 158);
const FAINT: Color32 = Color32::from_rgb(96, 96, 104);
const CARD: Color32 = Color32::from_rgb(29, 29, 32);
const CARD_HOT: Color32 = Color32::from_rgb(38, 38, 42);
const TRACK_OFF: Color32 = Color32::from_rgb(66, 66, 72);

impl App {
    pub(crate) fn page_proxy(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let snapshot = self.proxy.snapshot();
        let left = 16.0;
        let width = PW - left * 2.0;
        let top = 14.0;
        let height = PROXY_H - top - 14.0;

        let card = c.hit(left, top, width, height, "proxy-sysproxy-card");
        let (hover, pressed) = c.hover_t(&card);
        let enabled = snapshot.running;
        let fill = if enabled { mix(CARD, CARD_HOT, hover.max(pressed * 0.7)) } else { CARD };
        c.fill(left, top, width, height, 14.0, fill);
        if hover > 0.02 && enabled {
            c.stroke(left, top, width, height, 14.0, 1.0, Color32::from_white_alpha((22.0 * hover) as u8));
        }

        let subtitle = if snapshot.running {
            let version = if snapshot.version.is_empty() { String::new() } else { format!(" · {}", snapshot.version) };
            format!("Clash Verge{version} · {}", snapshot.address)
        } else {
            crate::tr!("Clash Verge 未运行", "Clash Verge is not running").to_string()
        };
        let title = crate::tr!("系统代理", "System proxy");
        c.centered_text(left + 18.0, top + 34.0, title, 15.0, W::Bold, if enabled { theme::WHITE } else { MUTED }, H::Left);
        c.centered_text(left + 18.0, top + 56.0, &c.fit(&subtitle, 10.0, W::Regular, width - 130.0), 10.0, W::Regular, FAINT, H::Left);

        let on = snapshot.sysproxy;
        let (state_text, state_color) = if !enabled {
            (crate::tr!("不可用", "Unavailable"), FAINT)
        } else if on {
            (crate::tr!("已开启", "On"), theme::GREEN)
        } else {
            (crate::tr!("已关闭", "Off"), MUTED)
        };
        let hint = if !enabled {
            crate::tr!("启动 Clash Verge 后可用", "Start Clash Verge to enable")
        } else if on {
            crate::tr!("所有程序经本地端口转发", "Traffic goes through the local port")
        } else {
            crate::tr!("点击开关启用", "Tap the switch to enable")
        };
        c.centered_text(left + 18.0, top + height - 20.0, state_text, 10.5, W::Semibold, state_color, H::Left);
        c.centered_text(left + width - 18.0, top + height - 20.0, hint, 9.5, W::Regular, FAINT, H::Right);

        // 开关：轨道 + 白色滑块，切换时滑块带一点缓动。
        let track_w = 54.0;
        let track_h = 30.0;
        let track_x = left + width - track_w - 18.0;
        let track_y = top + height / 2.0 - track_h / 2.0;
        let shown = on && enabled;
        let progress = c.ui.ctx().animate_bool_with_time(egui::Id::new("proxy-sysproxy-knob"), shown, 0.16);
        let track_color = if !enabled { TRACK_OFF } else { mix(TRACK_OFF, theme::BLUE, progress) };
        c.fill(track_x, track_y, track_w, track_h, track_h / 2.0, track_color);
        if enabled && progress > 0.02 {
            c.stroke(track_x, track_y, track_w, track_h, track_h / 2.0, 1.0, Color32::from_white_alpha((36.0 * progress) as u8));
        }
        let knob_r = 12.5;
        let knob_x = track_x + knob_r + 2.5 + progress * (track_w - (knob_r + 2.5) * 2.0);
        let knob_y = track_y + track_h / 2.0;
        c.circle(knob_x, knob_y + 0.8, knob_r, Color32::from_black_alpha(70));
        c.circle(knob_x, knob_y, knob_r, if enabled { Color32::WHITE } else { Color32::from_rgb(222, 222, 226) });
        if progress > 0.5 {
            c.circle(knob_x, knob_y, knob_r * 0.34, theme::BLUE);
        }

        if enabled && c.live && card.clicked() {
            let _ = self.proxy.set_sysproxy(!on);
        }
    }
}