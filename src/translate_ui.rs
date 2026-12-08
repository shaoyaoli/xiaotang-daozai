//! 翻译页：粘贴即译，DeepSeek 流式出字；底部保留原文摘要。
use crate::{
    app::{App, Cmd, PW},
    paint::{mix, Card, H},
    theme::{self, W},
};
use eframe::egui::{self, Color32};

pub(crate) const PAGE_H: f32 = 236.0;
const MUTED: Color32 = Color32::from_rgb(150, 150, 158);
const FAINT: Color32 = Color32::from_rgb(96, 96, 104);
const CHIP: Color32 = Color32::from_rgb(40, 40, 46);

const LANGS: [(&str, &str, &str); 4] = [("zh", "中", "ZH"), ("en", "EN", "EN"), ("ja", "日", "JA"), ("ko", "한", "KO")];

impl App {
    pub(crate) fn page_translate(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let snap = self.translate.snapshot();
        let left = 16.0;
        let width = PW - left * 2.0;
        let target = self.translate.target();

        // 语言选择：中 / EN / 日 / 한
        let mut x = left;
        for (code, cn, en) in LANGS {
            let label = if crate::locale::is_english() { en } else { cn };
            let chip = c.hit(x, 40.0, 36.0, 24.0, ("tr-lang", code));
            let (hover, press) = c.hover_t(&chip);
            let on = target == code;
            let fill = if on { theme::BLUE } else { mix(CHIP, Color32::from_rgb(56, 56, 62), hover.max(press * 0.8)) };
            c.fill(x, 40.0, 36.0, 24.0, 12.0, fill);
            c.centered_text(x + 18.0, 52.0, label, 11.0, W::Semibold, if on { theme::WHITE } else { MUTED }, H::Center);
            if c.live && chip.clicked() {
                self.translate.set_target(code);
            }
            x += 42.0;
        }

        // 右侧动作：忙碌时变成「停止」
        let action_w = 74.0;
        let action_x = left + width - action_w;
        let busy = snap.busy;
        let action = c.hit(action_x, 40.0, action_w, 24.0, "tr-action");
        let (hover, press) = c.hover_t(&action);
        let (label, tint) = if busy {
            (crate::tr!("停止", "Stop"), Color32::from_rgb(58, 58, 64))
        } else {
            (crate::tr!("粘贴翻译", "Paste"), mix(theme::BLUE, theme::WHITE, press * 0.18).gamma_multiply(1.0 - hover * 0.08))
        };
        c.fill(action_x, 40.0, action_w, 24.0, 12.0, tint);
        c.centered_text(action_x + action_w / 2.0, 52.0, label, 11.0, W::Semibold, theme::WHITE, H::Center);
        if c.live && action.clicked() {
            if busy {
                self.translate.stop();
            } else {
                let _ = self.translate.translate_clipboard();
            }
        }

        // 译文区
        let body_top = 76.0;
        let body_bottom = PAGE_H - 56.0;
        let text = if snap.text.is_empty() {
            if busy {
                String::new()
            } else if let Some(error) = snap.error.as_ref() {
                error.clone()
            } else {
                String::new()
            }
        } else {
            snap.text.clone()
        };
        if text.is_empty() {
            let hint = if busy {
                crate::tr!("正在翻译…", "Translating…")
            } else {
                crate::tr!("复制一段文字，点右上角「粘贴翻译」", "Copy some text, then tap Paste")
            };
            c.centered_text(left + 2.0, body_top + 16.0, hint, 11.5, W::Regular, FAINT, H::Left);
        } else {
            let color = if snap.error.is_some() && snap.text.is_empty() { theme::RED } else { theme::WHITE };
            let max_lines = ((body_bottom - body_top) / 22.0).clamp(1.0, 12.0) as usize;
            let lines = c.wrap(&text, 16.0, W::Regular, width - 6.0, max_lines);
            let mut y = body_top + 18.0;
            for line in &lines {
                c.text(left + 2.0, y, line, 16.0, W::Regular, color, H::Left);
                y += 22.0;
            }
            if busy && lines.len() < max_lines {
                c.text(left + 2.0, y, "▌", 15.0, W::Regular, theme::BLUE, H::Left);
            }
        }

        // 底部：原文摘要 + 复制
        if !snap.source.is_empty() {
            let preview = c.fit(&snap.source.replace('\n', " "), 10.0, W::Regular, width - 90.0);
            c.centered_text(left + 2.0, PAGE_H - 34.0, &preview, 10.0, W::Regular, FAINT, H::Left);
        }
        if !snap.text.is_empty() {
            let copy_w = 64.0;
            let copy_x = left + width - copy_w;
            let button = c.hit(copy_x, PAGE_H - 46.0, copy_w, 24.0, "tr-copy");
            let (hover, press) = c.hover_t(&button);
            c.fill(copy_x, PAGE_H - 46.0, copy_w, 24.0, 12.0, mix(CHIP, Color32::from_rgb(58, 58, 64), hover.max(press * 0.8)));
            c.centered_text(copy_x + copy_w / 2.0, PAGE_H - 34.0, crate::tr!("复制", "Copy"), 11.0, W::Semibold, theme::WHITE, H::Center);
            if c.live && button.clicked() {
                crate::translate::copy_text(&snap.text);
            }
            if busy {
                c.ui.ctx().request_repaint();
            }
        } else if busy {
            c.ui.ctx().request_repaint();
        }
    }

    /// 设置 → 翻译
    pub(crate) fn translate_settings(&mut self, ui: &mut egui::Ui, module_on: bool) {
        use crate::extras::{settings_card, settings_label};
        let has_key = self.translate.has_key();
        ui.add_enabled_ui(module_on, |ui| {
            settings_label(ui, crate::tr!("DeepSeek", "DeepSeek"));
            settings_card(ui, |ui| {
                ui.label(egui::RichText::new(if has_key {
                    crate::tr!("已保存 API Key，翻译请求发往 api.deepseek.com", "API key saved; requests go to api.deepseek.com")
                } else {
                    crate::tr!("还没有 API Key，填一次就会存进 Windows 凭据管理器", "No API key yet; it is stored in Windows Credential Manager")
                }).size(11.5).color(Color32::from_rgb(150, 150, 158)));
                ui.add_space(4.0);
                let id = egui::Id::new("translate-key-input");
                let mut draft = ui.ctx().data(|data| data.get_temp::<String>(id).unwrap_or_default());
                ui.horizontal(|ui| {
                    ui.add(egui::TextEdit::singleline(&mut draft).password(true)
                        .hint_text("sk-…").desired_width(320.0));
                    if ui.button(crate::tr!("保存", "Save")).clicked() {
                        let _ = crate::translate::save_api_key(&draft);
                        draft.clear();
                    }
                });
                ui.ctx().data_mut(|data| data.insert_temp(id, draft));
            });

            settings_label(ui, crate::tr!("翻译", "Translation"));
            settings_card(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(egui::RichText::new(crate::tr!("目标语言", "Target language")).size(12.0));
                    let target = self.translate.target();
                    for (code, cn, en) in LANGS {
                        let label = if crate::locale::is_english() { en } else { cn };
                        if ui.selectable_label(target == code, label).clicked() {
                            self.translate.set_target(code);
                        }
                    }
                });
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