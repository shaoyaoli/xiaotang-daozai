//! 代理页：只有一个开关，用来启动和关停 Clash Verge。
//!
//! 开关状态取真实进程：clash-verge.exe 在跑就是开。启动用命令行拉起主程序并把系统代理指过去；
//! 关闭会结束主程序并关掉系统代理，流量回到直连（窗口叉号只会收到托盘，程序化退出只能杀进程）。
//! 核心 verge-mihomo 由系统服务托管，普通权限杀不掉，但系统代理已关、TUN 没开时它不会被用到。标题由页面头部绘制。
use crate::{
    app::{App, Cmd, PROXY_H, PW},
    paint::Card,
};
use eframe::egui::{self, Color32, Stroke};

const FAINT: Color32 = Color32::from_rgb(96, 96, 104);
const TRACK_OFF: Color32 = Color32::from_rgb(64, 64, 70);
const GREEN: Color32 = Color32::from_rgb(52, 199, 107);
/// 启动要几秒，比切系统代理给的时间长一些。
const PENDING_SECS: f32 = 8.0;

impl App {
    pub(crate) fn page_proxy(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let snapshot = self.proxy.snapshot();
        // 点击后先按目标状态显示，回读一致或超时再交给真实状态。
        if let Some((target, at)) = self.proxy_pending {
            if target == snapshot.app_running || at.elapsed().as_secs_f32() > PENDING_SECS {
                self.proxy_pending = None;
            }
        }
        let on = self.proxy_pending.map(|(target, _)| target).unwrap_or(snapshot.app_running);

        // 开关放在页面正中间：标题在上方，齿轮在右上角，互相不挡。
        let track_w = 54.0;
        let track_h = 30.0;
        let center_y = 34.0 + (PROXY_H - 34.0) / 2.0;
        let track_x = (PW - track_w) / 2.0;
        let track_y = center_y - track_h / 2.0;

        let area = c.hit(track_x - 32.0, center_y - 20.0, track_w + 64.0, 40.0, "proxy-sysproxy-card");
        let (_hover, pressed) = c.hover_t(&area);

        let progress = c.ui.ctx().animate_bool_with_time(egui::Id::new("proxy-sysproxy-knob"), on, 0.16);
        let base = crate::paint::mix(TRACK_OFF, GREEN, progress);
        let track_color = crate::paint::mix(base, Color32::from_rgb(70, 216, 124), pressed * 0.6);
        c.fill(track_x, track_y, track_w, track_h, track_h / 2.0, track_color);
        if progress > 0.02 {
            c.stroke(track_x, track_y, track_w, track_h, track_h / 2.0, 1.0, Color32::from_white_alpha((34.0 * progress) as u8));
        }
        let knob_r = 12.5;
        let knob_x = track_x + knob_r + 2.5 + progress * (track_w - (knob_r + 2.5) * 2.0);
        c.circle(knob_x, center_y + 0.8, knob_r, Color32::from_black_alpha(70));
        c.circle(knob_x, center_y, knob_r, Color32::WHITE);
        if progress > 0.5 {
            c.circle(knob_x, center_y, knob_r * 0.34, GREEN);
        }

        if c.live && area.clicked() {
            let target = !on;
            if self.proxy.set_app_running(target).is_ok() {
                self.proxy_pending = Some((target, std::time::Instant::now()));
            }
            c.ui.ctx().request_repaint();
            c.ui.ctx().request_repaint_after(std::time::Duration::from_millis(400));
        }
    }
}

/// 收起状态下的代理徽标：绿色＝Clash Verge 正在运行，暗色＝未运行。
pub(crate) fn draw_pin(app: &mut App, c: &Card, cx: f32) {
    let running = app.proxy.snapshot().app_running;
    let color = if running { GREEN } else { FAINT };
    let cy = 15.0;
    let r = 6.6;
    let center = c.pos(cx, cy);
    c.painter.circle_stroke(center, r, Stroke::new(1.25, color));
    c.painter.line_segment([c.pos(cx - r, cy), c.pos(cx + r, cy)], Stroke::new(1.0, color.gamma_multiply(0.9)));
    for dx in [-3.1_f32, 3.1] {
        let half = (r * r - dx * dx).max(0.0).sqrt();
        c.painter.line_segment([c.pos(cx + dx, cy - half * 0.95), c.pos(cx + dx, cy + half * 0.95)], Stroke::new(0.9, color.gamma_multiply(0.7)));
    }
    if running {
        c.painter.circle_filled(c.pos(cx + r + 1.5, cy - r + 0.5), 1.9, GREEN);
    }
    if c.live && c.hit(cx - 11.0, 3.0, 22.0, 24.0, "proxy-pin").clicked() {
        app.show_page(crate::app::PROXY_PAGE);
    }
}