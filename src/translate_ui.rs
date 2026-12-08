//! 翻译页：只有一个「翻译粘贴板」按钮和一个译文框。
//!
//! 点按钮 → 读取剪贴板 → 自动识别语种 → 统一翻译成简体中文 → 写进下面的文本框。
//! 表面用半透明白，跟着主题走（深浅皮肤都不会突兀）。
use crate::{
    app::{App, Cmd, PW},
    paint::{mix, Card, H},
    theme::{self, W},
};
use eframe::egui::{self, Color32};

pub(crate) const PAGE_H: f32 = 178.0;
/// 译文框：轻薄半透明白面板，比纯深色更接近 Wisland 的观感。
const SURFACE: Color32 = Color32::from_rgba_premultiplied(14, 14, 14, 14);
const SURFACE_EDGE: Color32 = Color32::from_rgba_premultiplied(26, 26, 26, 26);

impl App {
    pub(crate) fn page_translate(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let left = 14.0;
        let width = PW - left * 2.0;
        let snap = self.translate.snapshot();

        // ---- 按钮：翻译粘贴板 -------------------------------------------
        let y = 33.0;
        let btn_w = 112.0;
        let button = c.hit(left, y, btn_w, 28.0, "tr-clip");
        let (hover, press) = c.hover_t(&button);
        let fill = if snap.busy {
            mix(Color32::from_white_alpha(20), Color32::from_white_alpha(30), hover.max(press * 0.8))
        } else {
            mix(theme::BLUE, theme::WHITE, press * 0.15).gamma_multiply(1.0 - hover * 0.08)
        };
        c.fill(left, y, btn_w, 28.0, 14.0, fill);
        icon_clipboard(c, left + 13.0, y + 13.5, theme::WHITE);
        c.text(left + 28.0, y + 19.0, crate::tr!("翻译粘贴板", "Translate clipboard"), 11.0, W::Semibold, theme::WHITE, H::Left);
        if c.live && button.clicked() {
            let _ = self.translate.translate_clipboard();
            c.ui.ctx().request_repaint();
        }

        // 右侧状态：忙碌 / 出错
        let status = if snap.busy {
            crate::tr!("翻译中…", "Translating…").to_string()
        } else if let Some(error) = snap.error.clone() {
            error
        } else {
            String::new()
        };
        if !status.is_empty() {
            let shown = c.fit(&status, 10.5, W::Regular, width - btn_w - 14.0);
            let color = if snap.busy { theme::DIM } else { theme::RED };
            c.text(left + btn_w + 10.0, y + 19.0, &shown, 10.5, W::Regular, color, H::Left);
        }

        // ---- 译文框 -----------------------------------------------------
        let box_top = 69.0;
        let box_h = PAGE_H - box_top - 14.0;
        c.fill(left, box_top, width, box_h, 14.0, SURFACE);
        c.stroke(left, box_top, width, box_h, 14.0, 1.0, SURFACE_EDGE);

        let text_left = left + 12.0;
        let text_width = width - 24.0;
        let max_lines = ((box_h - 20.0) / 21.0).clamp(1.0, 4.0) as usize;
        if !snap.text.is_empty() {
            let lines = c.wrap(&snap.text, 15.0, W::Regular, text_width, max_lines);
            let mut y = box_top + 20.0;
            for line in &lines {
                c.text(text_left, y, line, 15.0, W::Regular, theme::WHITE, H::Left);
                y += 21.0;
            }
        } else {
            let hint = if snap.busy {
                crate::tr!("正在翻译剪贴板…", "Translating the clipboard…")
            } else {
                crate::tr!("复制一段文字，点上面的按钮，译文出现在这里", "Copy some text, tap the button above")
            };
            let lines = c.wrap(hint, 12.0, W::Regular, text_width, 2);
            let mut y = box_top + 24.0;
            for line in &lines {
                c.text(text_left, y, line, 12.0, W::Regular, theme::DIM.gamma_multiply(0.85), H::Left);
                y += 19.0;
            }
        }

        if snap.busy && c.live {
            c.ui.ctx().request_repaint();
        }
    }

    /// 设置 → 翻译
    pub(crate) fn translate_settings(&mut self, ui: &mut egui::Ui, module_on: bool) {
        use crate::extras::{settings_card, settings_label};
        let linked = crate::translate::linked_account();
        ui.add_enabled_ui(module_on, |ui| {
            settings_label(ui, crate::tr!("DeepSeek", "DeepSeek"));
            settings_card(ui, |ui| {
                let (text, color) = match linked {
                    Some(alias) => (
                        crate::tr!("与「AI 额度」里的 DeepSeek 账号共用 Key：", "Shares the API key with the DeepSeek account in AI Usage: ").to_string() + &alias,
                        Color32::from_rgb(150, 150, 158),
                    ),
                    None => (
                        crate::tr!("还没在「AI 额度」里连接 DeepSeek，翻译会提示缺少 Key", "No DeepSeek account connected in AI Usage yet").to_string(),
                        theme::RED,
                    ),
                };
                ui.label(egui::RichText::new(text).size(11.5).color(color));
                ui.add_space(4.0);
                if ui.button(crate::tr!("去「AI 额度」连接", "Open AI Usage")).clicked() {
                    self.settings_tab = crate::app::PAGE_SETTINGS_TABS[6];
                }
            });

            settings_label(ui, crate::tr!("翻译", "Translation"));
            settings_card(ui, |ui| {
                ui.label(egui::RichText::new(crate::tr!("自动识别粘贴板里的语种，统一翻译成简体中文。", "Detects the clipboard language and translates it into Simplified Chinese.")).size(11.5).color(Color32::from_rgb(150, 150, 158)));
                ui.add_space(2.0);
                ui.horizontal(|ui| {
                    ui.label(egui::RichText::new(crate::tr!("模型", "Model")).size(12.0));
                    let mut model = self.translate.model();
                    let response = ui.add(egui::TextEdit::singleline(&mut model).desired_width(200.0));
                    if response.lost_focus() && model.trim() != self.translate.model() {
                        self.translate.set_model(&model);
                    }
                });
                ui.label(egui::RichText::new(crate::tr!("默认 deepseek-chat；也可填 deepseek-reasoner", "Defaults to deepseek-chat; deepseek-reasoner also works")).size(11.0).color(Color32::from_rgb(150, 150, 158)));
            });
        });
    }
}

fn icon_clipboard(c: &Card, x: f32, cy: f32, color: Color32) {
    let w = 8.5;
    let h = 10.5;
    let top = cy - h / 2.0;
    c.stroke(x, top, w, h, 2.2, 1.05, color);
    c.fill(x + w / 2.0 - 2.2, top - 1.4, 4.4, 2.6, 1.2, color);
    c.seg((x + 2.2, top + 4.4), (x + w - 2.2, top + 4.4), 0.9, color.gamma_multiply(0.8));
    c.seg((x + 2.2, top + 6.9), (x + w - 2.2, top + 6.9), 0.9, color.gamma_multiply(0.6));
}