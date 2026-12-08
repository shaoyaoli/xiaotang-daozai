//! 代理页：只有一个系统代理开关。
//!
//! 点一下写注册表 ProxyEnable / ProxyServer，再通知系统刷新，正在运行的程序立即生效。
//! 与 Clash Verge 自身的开关不联动，只保证系统代理实际生效。标题由页面头部绘制。
use crate::{
    app::{App, Cmd, PROXY_H, PW},
    paint::Card,
};
use eframe::egui::{self, Color32, Stroke};

const MUTED: Color32 = Color32::from_rgb(150, 150, 158);
const FAINT: Color32 = Color32::from_rgb(96, 96, 104);
const TRACK_OFF: Color32 = Color32::from_rgb(64, 64, 70);
const GREEN: Color32 = Color32::from_rgb(52, 199, 107);

impl App {
    pub(crate) fn page_proxy(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let snapshot = self.proxy.snapshot();
        // 点击后先按目标状态显示，回读一致或超过 3 秒就交给真实状态。
        if let Some((target, at)) = self.proxy_pending {
            if target == snapshot.sysproxy || at.elapsed().as_secs_f32() > 3.0 {
                self.proxy_pending = None;
            }
        }
        let enabled = snapshot.running;
        let on = self.proxy_pending.map(|(target, _)| target).unwrap_or(snapshot.sysproxy);

        // 开关放在页面正中间：标题在上方，齿轮在右上角，互相不挡。
        let track_w = 54.0;
        let track_h = 30.0;
        let center_y = 34.0 + (PROXY_H - 34.0) / 2.0;
        let track_x = (PW - track_w) / 2.0;
        let track_y = center_y - track_h / 2.0;

        let area = c.hit(track_x - 32.0, center_y - 20.0, track_w + 64.0, 40.0, "proxy-sysproxy-card");
        let (_hover, pressed) = c.hover_t(&area);

        let shown = on && enabled;
        let progress = c.ui.ctx().animate_bool_with_time(egui::Id::new("proxy-sysproxy-knob"), shown, 0.16);
        let track_color = if !enabled {
            TRACK_OFF
        } else {
            let base = crate::paint::mix(TRACK_OFF, GREEN, progress);
            crate::paint::mix(base, Color32::from_rgb(70, 216, 124), pressed * 0.6)
        };
        c.fill(track_x, track_y, track_w, track_h, track_h / 2.0, track_color);
        if enabled && progress > 0.02 {
            c.stroke(track_x, track_y, track_w, track_h, track_h / 2.0, 1.0, Color32::from_white_alpha((34.0 * progress) as u8));
        }
        let knob_r = 12.5;
        let knob_x = track_x + knob_r + 2.5 + progress * (track_w - (knob_r + 2.5) * 2.0);
        c.circle(knob_x, center_y + 0.8, knob_r, Color32::from_black_alpha(70));
        c.circle(knob_x, center_y, knob_r, if enabled { Color32::WHITE } else { Color32::from_rgb(222, 222, 226) });
        if progress > 0.5 {
            c.circle(knob_x, center_y, knob_r * 0.34, GREEN);
        }

        if enabled && c.live && area.clicked() {
            let target = !on;
            if self.proxy.set_sysproxy(target).is_ok() {
                self.proxy_pending = Some((target, std::time::Instant::now()));
            }
            c.ui.ctx().request_repaint();
            c.ui.ctx().request_repaint_after(std::time::Duration::from_millis(400));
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
        GREEN
    } else {
        MUTED
    };
    let cy = 15.0;
    // 双向箭头：表示“流量经本地端口转发”，比地球更贴合系统代理。
    let half_w = 6.4;
    let half_h = 4.6;
    let head = 2.2;
    c.stroke(cx - half_w, cy - half_h, half_w * 2.0, half_h * 2.0, 3.0, 1.15, color);
    let inner = color.gamma_multiply(0.95);
    c.painter.line_segment([c.pos(cx - 3.4, cy - 2.0), c.pos(cx + 3.4, cy - 2.0)], Stroke::new(1.0, inner));
    c.painter.line_segment([c.pos(cx + 3.4, cy - 2.0), c.pos(cx + 1.6, cy - 3.4)], Stroke::new(1.0, inner));
    c.painter.line_segment([c.pos(cx + 3.4, cy - 2.0), c.pos(cx + 1.6, cy - 0.6)], Stroke::new(1.0, inner));
    c.painter.line_segment([c.pos(cx + 3.4, cy + 2.0), c.pos(cx - 3.4, cy + 2.0)], Stroke::new(1.0, inner));
    c.painter.line_segment([c.pos(cx - 3.4, cy + 2.0), c.pos(cx - 1.6, cy + 0.6)], Stroke::new(1.0, inner));
    c.painter.line_segment([c.pos(cx - 3.4, cy + 2.0), c.pos(cx - 1.6, cy + 3.4)], Stroke::new(1.0, inner));
    if on {
        c.painter.circle_filled(c.pos(cx + 7.6, cy - 6.2), 1.9, GREEN);
    }
    if c.live && c.hit(cx - 11.0, 3.0, 22.0, 24.0, "proxy-pin").clicked() {
        app.show_page(crate::app::PROXY_PAGE);
    }
}