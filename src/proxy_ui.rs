//! 代理页：Clash Verge 的运行状态、模式切换、节点选择与流量。
//!
//! 数据来自 `crate::proxy` 的后台轮询快照；这里的点击只往后台线程投递动作，
//! 界面在下一次轮询里自然刷新，不做乐观更新，避免和真实状态打架。
use crate::{
    app::{App, Cmd, PROXY_H, PW},
    paint::{mix, Card, H},
    proxy::{Action, Snapshot},
    theme::{self, W},
};
use eframe::egui::Color32;

const MUTED: Color32 = Color32::from_rgb(140, 140, 148);
const FAINT: Color32 = Color32::from_rgb(92, 92, 100);
const CARD: Color32 = Color32::from_rgb(30, 30, 33);
const CARD_HOT: Color32 = Color32::from_rgb(42, 42, 46);
const ROW_H: f32 = 21.0;
const ROWS: usize = 4;

impl App {
    pub(crate) fn page_proxy(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let snapshot = self.proxy.snapshot();
        if !snapshot.connected {
            self.proxy_offline(c, &snapshot);
            return;
        }
        let left = 16.0;
        let right = PW - 16.0;

        // —— 第一行：版本、系统代理、连接数 ——
        c.centered_text(left, 15.0, &format!("Clash Verge {}", snapshot.version), 11.0, W::Semibold, theme::WHITE, H::Left);
        c.circle(left + 2.0, 27.0, 2.0, if snapshot.sysproxy { theme::GREEN } else { FAINT });
        c.centered_text(
            left + 8.0,
            27.0,
            crate::tr!("系统代理", "System proxy"),
            9.0,
            W::Regular,
            if snapshot.sysproxy { MUTED } else { FAINT },
            H::Left,
        );
        c.centered_text(
            right,
            15.0,
            &format!("{} {}", snapshot.connections, crate::tr!("个连接", "conns")),
            9.0,
            W::Regular,
            MUTED,
            H::Right,
        );
        c.centered_text(right, 27.0, &format!("↑ {}  ↓ {}", flow(snapshot.upload), flow(snapshot.download)), 9.0, W::Regular, FAINT, H::Right);

        // —— 第二行：模式三选 ——
        let modes = [("rule", crate::tr!("规则", "Rule")), ("global", crate::tr!("全局", "Global")), ("direct", crate::tr!("直连", "Direct"))];
        let gap = 6.0;
        let width = (right - left - gap * 2.0) / 3.0;
        for (index, (key, label)) in modes.into_iter().enumerate() {
            let x = left + (width + gap) * index as f32;
            let selected = snapshot.mode == key;
            let response = c.hit(x, 36.0, width, 24.0, ("proxy-mode", key));
            let (hover, pressed) = c.hover_t(&response);
            let fill = if selected { theme::BLUE } else { mix(CARD, CARD_HOT, hover.max(pressed * 0.6)) };
            c.fill(x, 36.0, width, 24.0, 8.0, fill);
            if !selected && hover > 0.02 {
                c.stroke(x, 36.0, width, 24.0, 8.0, 1.0, Color32::from_white_alpha((26.0 * hover) as u8));
            }
            c.centered_text(
                x + width / 2.0,
                48.0,
                label,
                10.0,
                W::Semibold,
                if selected { theme::WHITE } else { MUTED },
                H::Center,
            );
            if c.live && response.clicked() && !selected {
                let _ = self.proxy.act(Action::SetMode(key.to_string()));
            }
        }

        // —— 第三行：当前节点 + 延迟 + 测速 ——
        let node_row = 66.0;
        c.centered_text(left, node_row, &self.settings_group_label(&snapshot), 9.0, W::Regular, FAINT, H::Left);
        let delay_text = snapshot.delay.map(|delay| format!("{delay} ms")).unwrap_or_else(|| "—".into());
        let delay_color = match snapshot.delay {
            Some(delay) if delay < 150 => theme::GREEN,
            Some(delay) if delay < 350 => Color32::from_rgb(236, 186, 74),
            Some(_) => theme::RED,
            None => FAINT,
        };
        c.centered_text(left + 74.0, node_row, &delay_text, 9.0, W::Semibold, delay_color, H::Left);
        let test = c.hit(right - 46.0, node_row - 9.0, 46.0, 18.0, "proxy-delay");
        let (test_hover, test_pressed) = c.hover_t(&test);
        c.fill(right - 46.0, node_row - 9.0, 46.0, 18.0, 9.0, mix(CARD, CARD_HOT, test_hover.max(test_pressed * 0.7)));
        c.centered_text(right - 23.0, node_row, &crate::tr!("测速", "Test"), 9.0, W::Semibold, mix(MUTED, theme::WHITE, test_hover), H::Center);
        if c.live && test.clicked() {
            let _ = self.proxy.act(Action::TestDelay);
        }
        c.centered_text(left, 82.0, &c.fit(&snapshot.node, 11.5, W::Bold, right - left - 52.0), 11.5, W::Bold, theme::WHITE, H::Left);

        // —— 节点列表：每屏 4 个，按页翻 ——
        let nodes = &snapshot.nodes;
        let pages = nodes.len().div_ceil(ROWS).max(1);
        if self.proxy_page >= pages {
            self.proxy_page = 0;
        }
        let first = self.proxy_page * ROWS;
        for row in 0..ROWS {
            let Some(name) = nodes.get(first + row) else { break };
            let y = 96.0 + ROW_H * row as f32;
            let selected = *name == snapshot.node;
            let id = ("proxy-node", first + row);
            let response = c.hit(left, y, right - left, ROW_H, id);
            let (hover, pressed) = c.hover_t(&response);
            if selected || hover > 0.01 {
                let fill = if selected { mix(CARD, theme::BLUE, 0.22) } else { mix(CARD, CARD_HOT, hover.max(pressed * 0.7)) };
                c.fill(left, y, right - left, ROW_H, 6.0, fill);
            }
            c.centered_text(left + 7.0, y + ROW_H / 2.0, &c.fit(name, 9.5, W::Regular, right - left - 60.0), 9.5, if selected { W::Semibold } else { W::Regular }, if selected { theme::WHITE } else { MUTED }, H::Left);
            if selected {
                c.circle(right - 9.0, y + ROW_H / 2.0, 2.4, theme::BLUE);
            }
            if c.live && response.clicked() && !selected {
                let _ = self.proxy.act(Action::SelectNode(name.clone()));
            }
        }

        // —— 底行：翻页 ——
        let bottom = PROXY_H - 10.0;
        if pages > 1 {
            let prev = c.hit(left, bottom - 8.0, 18.0, 16.0, "proxy-prev");
            let next = c.hit(right - 48.0, bottom - 8.0, 18.0, 16.0, "proxy-next");
            let (prev_hover, _) = c.hover_t(&prev);
            let (next_hover, _) = c.hover_t(&next);
            c.centered_text(left + 6.0, bottom, "‹", 13.0, W::Semibold, mix(FAINT, theme::WHITE, prev_hover), H::Center);
            c.centered_text(right - 42.0, bottom, "›", 13.0, W::Semibold, mix(FAINT, theme::WHITE, next_hover), H::Center);
            c.centered_text(
                right - 24.0,
                bottom,
                &format!("{}/{}", self.proxy_page + 1, pages),
                8.5,
                W::Regular,
                FAINT,
                H::Right,
            );
            if c.live && prev.clicked() {
                self.proxy_page = (self.proxy_page + pages - 1) % pages;
            }
            if c.live && next.clicked() {
                self.proxy_page = (self.proxy_page + 1) % pages;
            }
        }
    }

    /// 未连上时只显示原因，不画一堆空控件。
    fn proxy_offline(&mut self, c: &Card, snapshot: &Snapshot) {
        let left = 16.0;
        let right = PW - 16.0;
        c.centered_text(left, 16.0, crate::tr!("代理", "Proxy"), 11.0, W::Semibold, theme::WHITE, H::Left);
        let reason = if snapshot.error.is_empty() {
            crate::tr!("未检测到 Clash Verge", "Clash Verge not detected").to_string()
        } else {
            snapshot.error.clone()
        };
        c.centered_text(left, 42.0, &c.fit(&reason, 10.0, W::Regular, right - left), 10.0, W::Regular, MUTED, H::Left);
        c.centered_text(
            left,
            60.0,
            &crate::tr!("启动 Clash Verge 后这里会自动连上", "Start Clash Verge and this page connects itself"),
            9.0,
            W::Regular,
            FAINT,
            H::Left,
        );
    }

    fn settings_group_label(&self, snapshot: &Snapshot) -> String {
        if snapshot.group.is_empty() {
            crate::tr!("当前节点", "Current").to_string()
        } else {
            snapshot.group.clone()
        }
    }
}

fn flow(bytes: u64) -> String {
    const K: f64 = 1024.0;
    let value = bytes as f64;
    if value >= K * K * K {
        format!("{:.1} GB", value / (K * K * K))
    } else if value >= K * K {
        format!("{:.1} MB", value / (K * K))
    } else if value >= K {
        format!("{:.0} KB", value / K)
    } else {
        format!("{bytes} B")
    }
}
