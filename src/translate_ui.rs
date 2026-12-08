//! 翻译页：文本 / 实时字幕两个页签，布局对齐 Wisland。
//!
//! 文本页：上面是可编辑的输入框，中间「翻译」「翻译剪贴板」，下面是译文框（右上角复制）。
//! 字幕页：开始/停止、来源、字号，字幕本身显示在屏幕底部的悬浮条里。
use crate::{
    app::{App, Cmd, PW},
    paint::{mix, Card, H},
    theme::{self, W},
};
use eframe::egui::{self, Color32};

pub(crate) const PAGE_H: f32 = 312.0;
const MUTED: Color32 = Color32::from_rgb(152, 152, 160);
const FAINT: Color32 = Color32::from_rgb(98, 98, 106);
const BOX: Color32 = Color32::from_rgba_premultiplied(255, 255, 255, 10);
const BOX_EDGE: Color32 = Color32::from_rgba_premultiplied(255, 255, 255, 16);
const CHIP: Color32 = Color32::from_rgb(46, 46, 52);
const GREEN: Color32 = Color32::from_rgb(52, 199, 107);

const LANGS: [(&str, &str, &str); 4] = [("zh", "中", "ZH"), ("en", "EN", "EN"), ("ja", "日", "JA"), ("ko", "한", "KO")];

/// 文本页签：0；实时字幕页签：1。
const TAB_TEXT: u8 = 0;
const TAB_LIVE: u8 = 1;

impl App {
    pub(crate) fn page_translate(&mut self, c: &Card, _cmds: &mut Vec<Cmd>) {
        let left = 14.0;
        let width = PW - left * 2.0;
        let tab = self.translate_tab;

        // ---- 页签：文本 / 实时字幕 -------------------------------------
        let mut x = left;
        for (index, (cn, en)) in [(TAB_TEXT, ("文本", "Text")), (TAB_LIVE, ("实时字幕", "Live"))] {
            let w = if index == TAB_TEXT { 58.0 } else { 76.0 };
            let label = if crate::locale::is_english() { en } else { cn };
            let rect = c.hit(x, 32.0, w, 24.0, ("tr-tab", index));
            let (hover, press) = c.hover_t(&rect);
            let on = tab == index;
            if on {
                c.fill(x, 32.0, w, 24.0, 12.0, CHIP);
            } else if hover.max(press) > 0.02 {
                c.fill(x, 32.0, w, 24.0, 12.0, Color32::from_white_alpha((10.0 * hover.max(press)) as u8));
            }
            c.centered_text(x + w / 2.0, 44.0, label, 11.5, if on { W::Semibold } else { W::Regular }, if on { theme::WHITE } else { MUTED }, H::Center);
            if c.live && rect.clicked() {
                self.translate_tab = index;
            }
            x += w + 6.0;
        }

        // 右上角：目标语言（点一下切换 中→EN→日→한）
        let target = self.translate.target();
        let chip_w = 44.0;
        let chip_x = left + width - chip_w;
        let chip = c.hit(chip_x, 32.0, chip_w, 24.0, "tr-target");
        let (hover, press) = c.hover_t(&chip);
        c.fill(chip_x, 32.0, chip_w, 24.0, 12.0, mix(Color32::from_white_alpha(8), Color32::from_white_alpha(18), hover.max(press)));
        let label = if crate::locale::is_english() { LANGS.iter().find(|(code, _, _)| *code == target).map(|(_, _, en)| *en).unwrap_or("ZH") } else { LANGS.iter().find(|(code, _, _)| *code == target).map(|(_, cn, _)| *cn).unwrap_or("中") };
        c.centered_text(chip_x + chip_w / 2.0, 44.0, &format!("→ {label}"), 10.5, W::Semibold, MUTED, H::Center);
        if c.live && chip.clicked() {
            let next = match target.as_str() { "zh" => "en", "en" => "ja", "ja" => "ko", _ => "zh" };
            self.translate.set_target(next);
        }

        if tab == TAB_LIVE {
            self.live_tab(c, left, width);
        } else {
            self.text_tab(c, left, width);
        }
    }

    fn text_tab(&mut self, c: &Card, left: f32, width: f32) {
        let snap = self.translate.snapshot();

        // ---- 输入框 -----------------------------------------------------
        c.fill(left, 64.0, width, 92.0, 14.0, BOX);
        c.stroke(left, 64.0, width, 92.0, 14.0, 1.0, BOX_EDGE);
        let input_rect = c.rect(left + 10.0, 72.0, width - 20.0, 76.0);
        let id = egui::Id::new("translate-input");
        let mut draft = std::mem::take(&mut self.translate_input);
        // 页面共用同一个 painter，但 TextEdit 需要独立的 Ui：在输入框位置临时建一个，
        // 图层和裁剪跟着卡片走，不额外抢焦点。
        let mut field_ui = egui::Ui::new(
            c.ui.ctx().clone(),
            egui::Id::new("translate-input-ui"),
            egui::UiBuilder::new()
                .max_rect(input_rect)
                .layout(egui::Layout::top_down(egui::Align::Min))
                .layer_id(c.ui.layer_id()),
        );
        field_ui.set_clip_rect(c.ui.clip_rect());
        let response = field_ui.put(
            input_rect,
            egui::TextEdit::multiline(&mut draft)
                .id(id)
                .frame(false)
                .margin(egui::Margin::ZERO)
                .text_color(theme::WHITE)
                .font(theme::font(13.0, W::Regular))
                .hint_text(egui::RichText::new(crate::tr!("输入或粘贴要翻译的文字", "Type or paste text to translate")).color(FAINT).font(theme::font(13.0, W::Regular))),
        );
        self.translate_input = draft;
        self.translate_focus = response.has_focus();

        // ---- 动作：翻译 / 翻译剪贴板 -------------------------------------
        let busy = snap.busy;

        let y = 164.0;
        let run_w = 70.0;
        let run = c.hit(left, y, run_w, 28.0, "tr-run");
        let (hover, press) = c.hover_t(&run);
        let run_fill = if busy { mix(CHIP, Color32::from_rgb(60, 60, 66), hover) } else { mix(theme::BLUE, theme::WHITE, press * 0.15).gamma_multiply(1.0 - hover * 0.08) };
        c.fill(left, y, run_w, 28.0, 14.0, run_fill);
        let run_label = if busy { crate::tr!("停止", "Stop") } else { crate::tr!("翻译", "Translate") };
        if busy {
            c.fill(left + 13.0, y + 9.0, 10.0, 10.0, 2.0, theme::WHITE);
            c.text(left + 28.0, y + 19.0, run_label, 11.5, W::Semibold, theme::WHITE, H::Left);
        } else {
            icon_translate(c, left + 12.0, y + 14.0, theme::WHITE);
            c.text(left + 30.0, y + 19.0, run_label, 11.5, W::Semibold, theme::WHITE, H::Left);
        }
        if c.live && run.clicked() {
            if busy {
                self.translate.stop();
            } else if self.translate_input.trim().is_empty() {
                let _ = self.translate.translate_clipboard();
            } else {
                let text = self.translate_input.clone();
                self.translate.translate(&text);
            }
            c.ui.ctx().request_repaint();
        }

        let clip_w = 116.0;
        let clip_x = left + run_w + 10.0;
        let clip = c.hit(clip_x, y, clip_w, 28.0, "tr-clip");
        let (hover, press) = c.hover_t(&clip);
        c.fill(clip_x, y, clip_w, 28.0, 14.0, mix(CHIP, Color32::from_rgb(62, 62, 68), hover.max(press * 0.8)));
        icon_clipboard(c, clip_x + 12.0, y + 13.5, theme::WHITE);
        c.text(clip_x + 28.0, y + 19.0, crate::tr!("翻译剪贴板", "Paste & translate"), 11.0, W::Semibold, theme::WHITE, H::Left);
        if c.live && clip.clicked() {
            let _ = self.translate.translate_clipboard();
            c.ui.ctx().request_repaint();
        }

        // ---- 译文框 -----------------------------------------------------
        let box_top = 200.0;
        let box_h = PAGE_H - box_top - 12.0;
        c.fill(left, box_top, width, box_h, 14.0, BOX);
        c.stroke(left, box_top, width, box_h, 14.0, 1.0, BOX_EDGE);

        let has_text = !snap.text.is_empty();
        let copy_size = 22.0;
        let copy_x = left + width - copy_size - 10.0;
        let copy_y = box_top + 8.0;
        if has_text && !snap.busy {
            let copy = c.hit(copy_x, copy_y, copy_size, copy_size, "tr-copy");
            let (hover, press) = c.hover_t(&copy);
            if hover.max(press) > 0.02 {
                c.fill(copy_x, copy_y, copy_size, copy_size, 7.0, Color32::from_white_alpha((20.0 * hover.max(press)) as u8));
            }
            icon_copy(c, copy_x + 5.0, copy_y + 5.0, MUTED.gamma_multiply(0.9 + hover * 0.3));
            if c.live && copy.clicked() {
                crate::translate::copy_text(&snap.text);
            }
        }

        let text_left = left + 10.0;
        let text_width = width - 44.0;
        let body_top = box_top + 14.0;
        if let Some(error) = snap.error.as_ref().filter(|_| !has_text) {
            let lines = c.wrap(error, 12.0, W::Regular, text_width, 3);
            let mut y = body_top + 6.0;
            for line in &lines {
                c.text(text_left, y, line, 12.0, W::Regular, theme::RED, H::Left);
                y += 18.0;
            }
        } else if has_text {
            let max_lines = ((box_h - 26.0) / 21.0).clamp(1.0, 5.0) as usize;
            let lines = c.wrap(&snap.text, 15.0, W::Regular, text_width, max_lines);
            let mut y = body_top + 8.0;
            for line in &lines {
                c.text(text_left, y, line, 15.0, W::Regular, theme::WHITE, H::Left);
                y += 21.0;
            }
            if snap.busy && lines.len() < max_lines {
                c.text(text_left, y, "▌", 14.0, W::Regular, theme::BLUE, H::Left);
            }
        } else if snap.busy {
            c.text(text_left, body_top + 12.0, crate::tr!("正在翻译…", "Translating…"), 12.0, W::Regular, FAINT, H::Left);
        } else {
            c.text(text_left, body_top + 12.0, crate::tr!("译文会出现在这里", "The translation appears here"), 12.0, W::Regular, FAINT, H::Left);
        }

        if snap.busy && c.live {
            c.ui.ctx().request_repaint();
        }
    }

    fn live_tab(&mut self, c: &Card, left: f32, width: f32) {
        self.subtitle.poll();
        let (running, status, error, source, size, lines, count) = self.subtitle.snapshot();

        // 开始 / 停止
        let y = 64.0;
        let btn_w = 92.0;
        let button = c.hit(left, y, btn_w, 30.0, "sub-toggle");
        let (hover, press) = c.hover_t(&button);
        let fill = if running {
            mix(Color32::from_rgb(58, 58, 64), Color32::from_rgb(74, 74, 80), hover.max(press * 0.8))
        } else {
            mix(GREEN, theme::WHITE, press * 0.15).gamma_multiply(1.0 - hover * 0.08)
        };
        c.fill(left, y, btn_w, 30.0, 15.0, fill);
        c.circle(left + 16.0, y + 15.0, 4.0, if running { theme::WHITE } else { theme::WHITE });
        c.text(left + 27.0, y + 19.5, if running { crate::tr!("停止", "Stop") } else { crate::tr!("开始", "Start") }, 12.0, W::Semibold, theme::WHITE, H::Left);
        if c.live && button.clicked() {
            if running {
                self.subtitle.stop();
            } else if let Err(message) = self.subtitle.start() {
                self.say(message);
            }
            c.ui.ctx().request_repaint();
        }

        // 状态
        let state_text = if let Some(error) = error {
            error
        } else if running {
            format!("{} · 已 {} 句", crate::tr!("聆听中", "Listening"), count)
        } else {
            crate::tr!("未开始", "Idle").to_string()
        };
        let color = if running { theme::WHITE } else { MUTED };
        let _ = status;
        let shown = c.fit(&state_text, 11.0, W::Regular, width - btn_w - 18.0);
        c.text(left + btn_w + 12.0, y + 20.0, &shown, 11.0, W::Regular, color, H::Left);

        // 来源：系统声音 / 麦克风
        let mut x = left;
        for (value, cn, en) in [("loopback", "系统声音", "System audio"), ("mic", "麦克风", "Microphone")] {
            let w = if value == "loopback" { 76.0 } else { 62.0 };
            let rect = c.hit(x, 104.0, w, 24.0, ("sub-source", value));
            let (hover, press) = c.hover_t(&rect);
            let on = source == value;
            c.fill(x, 104.0, w, 24.0, 12.0, if on { CHIP } else { mix(BOX, Color32::from_white_alpha(18), hover.max(press)) });
            c.centered_text(x + w / 2.0, 116.0, if crate::locale::is_english() { en } else { cn }, 10.5, if on { W::Semibold } else { W::Regular }, if on { theme::WHITE } else { MUTED }, H::Center);
            if c.live && rect.clicked() && !running {
                self.subtitle.set_source(value);
            }
            x += w + 6.0;
        }

        // 字号：小 / 中 / 大
        let mut x = left;
        let label_w = 34.0;
        c.text(x, 140.0, crate::tr!("字号", "Size"), 10.5, W::Regular, FAINT, H::Left);
        x += label_w;
        for (index, cn, en) in [(1usize, "小", "S"), (2, "中", "M"), (3, "大", "L")] {
            let w = 34.0;
            let rect = c.hit(x, 128.0, w, 22.0, ("sub-size", index));
            let (hover, press) = c.hover_t(&rect);
            let on = size == index;
            c.fill(x, 128.0, w, 22.0, 11.0, if on { CHIP } else { mix(BOX, Color32::from_white_alpha(18), hover.max(press)) });
            c.centered_text(x + w / 2.0, 139.0, if crate::locale::is_english() { en } else { cn }, 10.5, if on { W::Semibold } else { W::Regular }, if on { theme::WHITE } else { MUTED }, H::Center);
            if c.live && rect.clicked() {
                self.subtitle.set_size(index);
            }
            x += w + 6.0;
        }

        // 最近识别到的句子（只做预览，真正的字幕条在屏幕底部）
        let mut y = 168.0;
        if lines.is_empty() {
            c.text(left, y, crate::tr!("点「开始」后，识别到的日语原文和译文会显示在屏幕底部", "Press Start; recognized text shows in the bar at the bottom"), 10.5, W::Regular, FAINT, H::Left);
        } else {
            for line in lines.iter().rev().take(3) {
                let src = c.fit(&line.src, 10.0, W::Regular, width - 8.0);
                c.text(left, y, &src, 10.0, W::Regular, FAINT, H::Left);
                y += 15.0;
                let dst = if line.dst.is_empty() { crate::tr!("翻译中…", "Translating…").to_string() } else { line.dst.clone() };
                let dst = c.fit(&dst, 11.5, W::Regular, width - 8.0);
                c.text(left, y, &dst, 11.5, W::Regular, theme::WHITE, H::Left);
                y += 21.0;
            }
        }

        if running && c.live {
            c.ui.ctx().request_repaint_after(std::time::Duration::from_millis(400));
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

            settings_label(ui, crate::tr!("实时字幕", "Live subtitles"));
            settings_card(ui, |ui| {
                ui.label(egui::RichText::new(crate::tr!("识别日语语音，译文显示在屏幕底部的悬浮字幕条上；点字幕条可以拖动位置。", "Recognizes Japanese speech and shows the translation in a draggable bar at the bottom of the screen.")).size(11.5).color(Color32::from_rgb(150, 150, 158)));
            });
        });
    }
}

fn icon_translate(c: &Card, x: f32, cy: f32, color: Color32) {
    // 「A」+「文」交错：比一个地球更明确地表达“互译”。
    c.text(x, cy + 4.0, "A", 9.5, W::Bold, color, H::Left);
    c.text(x + 8.5, cy + 4.5, "文", 8.0, W::Bold, color.gamma_multiply(0.85), H::Left);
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

fn icon_copy(c: &Card, x: f32, cy: f32, color: Color32) {
    c.stroke(x, cy, 8.0, 8.0, 2.0, 1.0, color);
    c.stroke(x + 3.0, cy + 3.0, 8.0, 8.0, 2.0, 1.0, color);
}