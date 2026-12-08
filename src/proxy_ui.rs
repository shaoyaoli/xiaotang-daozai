//! 代理页：只有一个系统代理开关。
//!
//! 点一下写注册表 ProxyEnable / ProxyServer，再通知系统刷新，正在运行的程序立即生效。
//! 与 Clash Verge 自身的开关不联动，只保证系统代理实际生效。
use crate::{
    app::{App, Cmd, PROXY_H, PW},
    paint::{Card, H},
    theme::{self, W},
};
use eframe::egui::{self, Color32, Stroke};

const MUTED: Color32 = Color32::from_rgb(150, 150, 158);
const FAINT: Color32 = Color32::from_rgb(96, 96, 104);
const TRACK_OFF: Color32 = Color32::from_rgb(64, 64, 70);

impl App {
    pub(crate) fn page_proxy(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let snapshot = self.proxy.snapshot();
        let left = 16.0;
        let width = PW - left * 2.0;
        let top = 12.0;
        let height = PROXY_H - top - 8.0;

        let area = c.hit(left, top, width, height, "proxy-sysproxy-card");
        let (hover, pressed) = c.hover_t(&area);
        let enabled = snapshot.running;

        let subtitle = if snapshot.running {
            let version = if snapshot.version.is_empty() { String::new() } else { format!(" · {}", snapshot.version) };
            format!("Clash Verge{version} · {}", snapshot.address)
        } else {
            crate::tr!("Clash Verge 未运行", "Clash Verge is not running").to_string()
        };
        let title = crate::tr!("系统代理", "System proxy");
        let title_color = if enabled { theme::WHITE } else { MUTED };
        c.centered_text(left + 2.0, top + 22.0, title, 15.0, W::Bold, title_color, H::Left);
        c.centered_text(left + 2.0, top + 45.0, &c.fit(&subtitle, 10.0, W::Regular, width - 120.0), 10.0, W::Regular, FAINT, H::Left);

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
        c.centered_text(left + 2.0, top + height - 16.0, state_text, 10.5, W::Semibold, state_color, H::Left);
        c.centered_text(left + width - 2.0, top + height - 16.0, hint, 9.5, W::Regular, FAINT, H::Right);

        // 开关：轨道 + 白色滑块，打开为绿色，切换时滑块带一点缓动。
        let track_w = 54.0;
        let track_h = 30.0;
        let track_x = left + width - track_w - 2.0;
        let track_y = top + height / 2.0 - track_h / 2.0;
        let shown = on && enabled;
        let progress = c.ui.ctx().animate_bool_with_time(egui::Id::new("proxy-sysproxy-knob"), shown, 0.16);
        let green = Color32::from_rgb(52, 199, 107);
        let track_color = if !enabled {
            TRACK_OFF
        } else {
            let base = crate::paint::mix(TRACK_OFF, green, progress);
            crate::paint::mix(base, Color32::from_rgb(70, 216, 124), pressed * 0.6)
        };
        c.fill(track_x, track_y, track_w, track_h, track_h / 2.0, track_color);
        if enabled && progress > 0.02 {
            c.stroke(track_x, track_y, track_w, track_h, track_h / 2.0, 1.0, Color32::from_white_alpha((34.0 * progress) as u8));
        }
        let knob_r = 12.5;
        let knob_x = track_x + knob_r + 2.5 + progress * (track_w - (knob_r + 2.5) * 2.0);
        let knob_y = track_y + track_h / 2.0;
        c.circle(knob_x, knob_y + 0.8, knob_r, Color32::from_black_alpha(70));
        c.circle(knob_x, knob_y, knob_r, if enabled { Color32::WHITE } else { Color32::from_rgb(222, 222, 226) });
        if progress > 0.5 {
            c.circle(knob_x, knob_y, knob_r * 0.34, green);
        }

        if enabled && c.live && area.clicked() {
            let _ = self.proxy.set_sysproxy(!on);
        }
    }
}

/// 收起状态下的代理徽标：绿色＝系统代理已开启，灰色＝已关闭，暗色＝Clash Verge 未运行。
pub(crate) fn draw_pin(app: &mut App, c: &Card, cx: f32) {
    let snapshot = app.proxy.snapshot();
    let on = snapshot.running && snapshot.sysproxy;
    let color = if !snapshot.running {
        FAINT
    } else if on {
        Color32::from_rgb(52, 199, 107)
    } else {
        MUTED
    };
    let cy = 15.0;
    let r = 6.6;
    let center = c.pos(cx, cy);
    let stroke = Stroke::new(1.25, color);
    c.painter.circle_stroke(center, r, stroke);
    // 经线：一条竖向椭圆用两段弧代替
    c.painter.line_segment([c.pos(cx - r, cy), c.pos(cx + r, cy)], Stroke::new(1.0, color.gamma_multiply(0.9)));
    for dx in [-3.1_f32, 3.1] {
        let half = (r * r - dx * dx).max(0.0).sqrt();
        c.painter.line_segment([c.pos(cx + dx, cy - half * 0.95), c.pos(cx + dx, cy + half * 0.95)], Stroke::new(0.9, color.gamma_multiply(0.7)));
    }
    if on {
        c.painter.circle_filled(c.pos(cx + r + 1.5, cy - r + 0.5), 1.9, Color32::from_rgb(52, 199, 107));
    }
    if c.live && c.hit(cx - 11.0, 3.0, 22.0, 24.0, "proxy-pin").clicked() {
        app.show_page(crate::app::PROXY_PAGE);
    }
}