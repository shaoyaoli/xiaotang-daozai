//! 屏幕底部的悬浮字幕条：识别原文一行 + 译文一行，可拖动位置。
use eframe::egui::{self, Align2, Color32, FontId, Vec2};

const ID_POS: &str = "daozai-subtitle-offset";

/// 每帧调用；没有字幕时什么都不做（不创建窗口）。
pub fn show(ctx: &egui::Context) {
    let subtitle = crate::subtitle::Subtitle::shared();
    subtitle.poll();
    let (running, _status, error, _source, size, lines, _count) = subtitle.snapshot();
    if !running && lines.is_empty() && error.is_none() {
        return;
    }
    let font = match size { 1 => 18.0, 2 => 22.0, _ => 28.0 };
    let height = font * 2.0 + 44.0;
    let width = (ctx.input(|input| input.viewport().monitor_size).unwrap_or(Vec2::new(1920.0, 1080.0)).x * 0.46).clamp(520.0, 1200.0);
    let id = egui::ViewportId::from_hash_of("daozai-subtitles");
    let builder = egui::ViewportBuilder::default()
        .with_title("岛仔字幕")
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top()
        .with_active(false)
        .with_resizable(false)
        .with_taskbar(false)
        .with_inner_size([width, height]);
    ctx.show_viewport_immediate(id, builder, |ctx, _class| {
        let monitor = ctx.input(|input| input.viewport().monitor_size).unwrap_or(Vec2::new(1920.0, 1080.0));
        let offset = ctx.data(|data| data.get_temp::<Vec2>(egui::Id::new(ID_POS)).unwrap_or(Vec2::ZERO));
        let origin = egui::pos2(
            ((monitor.x - width) / 2.0 + offset.x).clamp(0.0, (monitor.x - width).max(0.0)),
            (monitor.y - height - 96.0 + offset.y).clamp(0.0, (monitor.y - height).max(0.0)),
        );
        ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition(origin));

        egui::CentralPanel::default()
            .frame(egui::Frame::new().fill(Color32::TRANSPARENT))
            .show(ctx, |ui| {
                let rect = ui.max_rect();
                let card = rect.shrink2(egui::vec2(8.0, 6.0));
                let painter = ui.painter();
                painter.rect_filled(card.translate(egui::vec2(0.0, 3.0)), 18.0, Color32::from_black_alpha(70));
                painter.rect_filled(card, 18.0, Color32::from_black_alpha(176));

                let (running, _status, error, _source, _size, lines, _count) = crate::subtitle::Subtitle::shared().snapshot();
                let (source_line, target_line) = if let Some(error) = error.filter(|_| lines.is_empty()) {
                    (String::new(), error)
                } else if let Some(line) = lines.last() {
                    (
                        line.src.clone(),
                        if line.dst.is_empty() { "…".to_string() } else { line.dst.clone() },
                    )
                } else {
                    (String::new(), crate::tr!("正在聆听…", "Listening…").to_string())
                };

                let pad = 16.0;
                let target_font = FontId::proportional(font);
                let source_font = FontId::proportional((font * 0.56).max(11.0));
                let text_rect = card.shrink2(egui::vec2(pad, 8.0));
                painter.text(
                    egui::pos2(text_rect.center().x, text_rect.bottom() - 6.0),
                    Align2::CENTER_BOTTOM,
                    &target_line,
                    target_font,
                    Color32::from_rgb(255, 255, 255),
                );
                if !source_line.is_empty() {
                    painter.text(
                        egui::pos2(text_rect.center().x, text_rect.top() + 2.0),
                        Align2::CENTER_TOP,
                        &source_line,
                        source_font,
                        Color32::from_rgb(168, 168, 176),
                    );
                }
                if !running {
                    painter.text(
                        card.right_top() + egui::vec2(-10.0, 8.0),
                        Align2::RIGHT_TOP,
                        "■",
                        FontId::proportional(9.0),
                        Color32::from_rgb(120, 120, 128),
                    );
                }

                // 拖动：按住字幕条移动，位置记住。
                let response = ui.interact(rect, egui::Id::new("daozai-subtitle-drag"), egui::Sense::drag());
                if response.dragged() {
                    let now = offset + response.drag_delta();
                    ctx.data_mut(|data| data.insert_temp(egui::Id::new(ID_POS), now));
                }
            });
        ctx.request_repaint_after(std::time::Duration::from_millis(200));
    });
}