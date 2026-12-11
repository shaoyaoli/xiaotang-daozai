//! 画布点按、悬停与滚轮都在宿主内处理。

use super::{
    geometry::{self, Clip, Transform},
    motion::{group, mix_color, num, LiveOptions, LiveResult},
    CanvasTheme,
};
use crate::{
    paint::{Card, H},
    plugin_canvas::{
        live::{Hit, Hover, Tip},
        Kind, Node, Paint, Token,
    },
    skin_paint, theme,
};
use eframe::egui::{self, pos2, Color32, Pos2, Rect};
use std::collections::BTreeMap;

pub(super) type NodeKey = egui::Id;

/// 拖动滑块时，比例变化超过这个步长才继续发动作。
const SLIDE_STEP: f32 = 0.002;
/// 拖动滑块时两次动作之间的最短间隔。
const SLIDE_INTERVAL: std::time::Duration = std::time::Duration::from_millis(33);
/// 探针：指针每移动这么多（换算成 0 到 1 的比例）才发一次动作。
const PROBE_STEP: f32 = 0.0008;
/// 探针两次动作之间的最短间隔。
const PROBE_INTERVAL: std::time::Duration = std::time::Duration::from_millis(16);
/// 指针停在原地时的补发节奏。
const PROBE_REPEAT: std::time::Duration = std::time::Duration::from_millis(200);
/// 指针离开后，重复补发收起动作的时长。
const PROBE_CLEAR: std::time::Duration = std::time::Duration::from_millis(2500);

pub(super) fn key(parent: NodeKey, index: usize, node: &Node) -> NodeKey {
    node.id.as_ref().map_or_else(
        || parent.with(index),
        |id| egui::Id::new(("canvas-node", id)),
    )
}

#[derive(Clone, Default)]
pub(super) struct InputState {
    scroll: BTreeMap<u64, f32>,
    hover: BTreeMap<u64, HoverTrack>,
    /// 滑块上次发出的比例与时刻，用来限制拖动时的动作频率。
    slides: BTreeMap<u64, (f32, std::time::Instant)>,
    /// 正在被按住的滑块：宿主按这个值实时画滑块头，不用等写入回来。
    pub(super) active_slide: Option<SlideActive>,
    /// 探针上次发出的比例与时刻，用来限制指针移动时的动作频率。
    probes: BTreeMap<u64, (f32, std::time::Instant)>,
    /// 当前有指针停留的探针（区域 key + 动作名），指针离开时补发一个收起动作。
    probe_live: Option<(u64, String)>,
    /// 正在补发的收起动作（动作名、补发截止时刻、上次补发时刻）。
    probe_clear: Option<(String, std::time::Instant, std::time::Instant)>,
}

impl InputState {
    /// 正在被按住的滑块比例；没在拖时返回 None，交给画面里的 value。
    pub(super) fn slide_active(&self) -> Option<&SlideActive> {
        self.active_slide.as_ref()
    }
}

#[derive(Clone, Copy)]
struct HoverTrack {
    from: f32,
    entered: bool,
    at: f64,
}

impl HoverTrack {
    fn value(self, time: f64, duration: f64) -> f32 {
        let t = ((time - self.at) / duration).clamp(0.0, 1.0) as f32;
        self.from + (f32::from(u8::from(self.entered)) - self.from) * t
    }
}

pub(super) struct Input<'a, 'ui> {
    pub c: &'a Card<'ui>,
    pub area: Rect,
    pub theme: CanvasTheme,
    pub options: LiveOptions,
    pub id: NodeKey,
}

struct Region<'a> {
    key: NodeKey,
    id: Option<&'a str>,
    bounds: Rect,
    clip: Clip,
    hit: Option<&'a Hit>,
    slide: bool,
    probe: bool,
    text_input: bool,
    hover: Option<&'a Hover>,
    scroll_end: Option<f32>,
    scroll_scale: f32,
    tip: Option<TipAt>,
}

/// 正在被按住的滑块。一个画布上可能有多条滑块，必须只让被按住的那条跟手，
/// 否则同时出现多条滑块时，拖动其中一条会让其余滑块的头一起乱跑。
#[derive(Clone, Debug)]
pub(super) struct SlideActive {
    /// 滑块的稳定 id（插件给了 `id` 时用它，滚动后坐标会变，id 不会）。
    pub id: Option<String>,
    /// 画布坐标下的范围，用于没给 id 的滑块兜底匹配。
    pub bounds: [f32; 4],
    pub value: f32,
}

pub(super) enum HoverOverlay {
    Chart(TipAt),
    Hint { text: String, anchor: Rect },
    Details { lines: Vec<String>, anchor: Rect },
}

impl HoverOverlay {
    pub fn draw(self, input: &Input<'_, '_>) {
        let (text, anchor) = match self {
            Self::Chart(tip) => return tip.draw(input),
            Self::Hint { text, anchor } => (text, anchor),
            Self::Details { lines, anchor } => return draw_details(input, &lines, anchor),
        };
        let c = input.c;
        let area = input.area.intersect(c.painter.clip_rect());
        let min = c.to_local(area.min);
        let max = c.to_local(area.max);
        let height = 22.0;
        let available = max.x - min.x;
        if available < 24.0 || max.y - min.y < height {
            return;
        }
        let width = (c.text_w(&text, 11.0, theme::W::Semibold) + 16.0).min(available);
        let x = (c.to_local(anchor.center()).x - width / 2.0).clamp(min.x, (max.x - width).max(min.x));
        let above = c.to_local(anchor.min).y - height - 4.0;
        let below = c.to_local(anchor.max).y + 4.0;
        let y = if above >= min.y { above } else { below }.clamp(min.y, (max.y - height).max(min.y));
        let layer = c.painter.layer_id();
        let first = skin_paint::shape_count(c.ui.ctx(), layer);
        let clipped = c.clipped(min.x, min.y, available, max.y - min.y);
        let background = crate::paint::mix(input.theme.background, input.theme.token(&Token::Card), 0.75);
        clipped.fill(x, y, width, height, 6.0, background);
        clipped.stroke(x, y, width, height, 6.0, 1.0, input.theme.token(&Token::Dim).gamma_multiply(0.5));
        clipped.centered_text(
            x + width / 2.0, y + height / 2.0,
            &clipped.fit(&text, 11.0, theme::W::Semibold, width - 16.0),
            11.0, theme::W::Semibold, input.theme.token(&Token::Text), H::Center,
        );
        skin_paint::tone_since(c.ui.ctx(), layer, first, |color, _| color);
    }
}

fn draw_details(input: &Input<'_, '_>, lines: &[String], anchor: Rect) {
    let c = input.c;
    let bounds = input.area.intersect(c.painter.clip_rect());
    let min = c.to_local(bounds.min);
    let max = c.to_local(bounds.max);
    let available = max.x - min.x;
    let line_height = 17.0;
    let rows = (((max.y - min.y - 14.0) / line_height) as usize).min(lines.len());
    if available < 60.0 || rows == 0 { return; }
    let height = 14.0 + line_height * rows as f32;
    let suffix_width = c.text_w(" …", 11.0, theme::W::Regular);
    let width = lines.iter().take(rows).enumerate().map(|(index, line)| {
        let suffix = if index + 1 == rows && rows < lines.len() { suffix_width } else { 0.0 };
        c.text_w(line, 11.0, theme::W::Regular) + suffix + 22.0
    })
        .fold(0.0_f32, f32::max).min(available);
    let right = c.to_local(anchor.max).x + 6.0;
    let below = c.to_local(anchor.max).y + 5.0;
    let above = c.to_local(anchor.min).y - height - 5.0;
    let (x, y) = if right + width <= max.x {
        (right, c.to_local(anchor.min).y)
    } else {
        ((max.x - width).max(min.x), if below + height <= max.y { below } else { above })
    };
    let y = y.clamp(min.y, max.y - height);
    let clipped = c.clipped(min.x, min.y, available, max.y - min.y);
    let layer = c.painter.layer_id();
    let first = skin_paint::shape_count(c.ui.ctx(), layer);
    let background = crate::paint::mix(input.theme.background, input.theme.token(&Token::Card), 0.82);
    clipped.fill(x, y, width, height, 8.0, background);
    clipped.stroke(x, y, width, height, 8.0, 1.0, input.theme.token(&Token::Dim).gamma_multiply(0.5));
    for (index, line) in lines.iter().take(rows).enumerate() {
        let weight = if index == 0 { theme::W::Semibold } else { theme::W::Regular };
        let line = if index + 1 == rows && rows < lines.len() { format!("{line} …").into() }
            else { std::borrow::Cow::Borrowed(line.as_str()) };
        clipped.centered_text(x + width / 2.0, y + 7.0 + (index as f32 + 0.5) * line_height,
            &clipped.fit(&line, 11.0, weight, width - 18.0), 11.0, weight, input.theme.token(&Token::Text), H::Center);
    }
    skin_paint::tone_since(c.ui.ctx(), layer, first, |color, _| color);
}

#[derive(Clone)]
pub(super) struct TipAt {
    tip: Tip,
    x: f32,
    chart: Rect,
}

impl TipAt {
    pub fn draw(self, input: &Input<'_, '_>) {
        let c = input.c;
        let area = input.area.intersect(c.painter.clip_rect());
        let p = c.to_local(pos2(self.x, self.chart.bottom()));
        let y = c.to_local(self.chart.min).y;
        let theme = input.theme;
        let layer = c.painter.layer_id();
        let first = skin_paint::shape_count(c.ui.ctx(), layer);
        let ink = theme.token(&crate::plugin_canvas::Token::Text);
        let card = theme.token(&crate::plugin_canvas::Token::Card);
        let dim = theme.token(&crate::plugin_canvas::Token::Dim);
        let width = (c
            .text_w(&self.tip.label, 10.0, theme::W::Regular)
            .max(c.text_w(&self.tip.value, 11.0, theme::W::Semibold))
            + 16.0)
            .min(area.width() / c.s);
        let left = c.to_local(area.min).x;
        let right = c.to_local(area.max).x - width;
        let x = (p.x + 7.0).clamp(left, right.max(left));
        let top = (y + 4.0)
            .min(c.to_local(area.max).y - 37.0)
            .max(c.to_local(area.min).y);
        let clipped = c.clipped(
            left,
            c.to_local(area.min).y,
            area.width() / c.s,
            area.height() / c.s,
        );
        clipped.seg((p.x, y), (p.x, p.y), 1.0, dim);
        clipped.fill(x, top, width, 37.0, 6.0, card);
        clipped.stroke(x, top, width, 37.0, 6.0, 1.0, dim.gamma_multiply(0.4));
        clipped.centered_text(
            x + 8.0,
            top + 10.0,
            &clipped.fit(&self.tip.label, 10.0, theme::W::Regular, width - 16.0),
            10.0,
            theme::W::Regular,
            dim,
            H::Left,
        );
        clipped.centered_text(
            x + 8.0,
            top + 25.0,
            &clipped.fit(&self.tip.value, 11.0, theme::W::Semibold, width - 16.0),
            11.0,
            theme::W::Semibold,
            ink,
            H::Left,
        );
        skin_paint::tone_since(c.ui.ctx(), layer, first, |color, _| color);
    }
}

impl InputState {
    pub fn apply(
        &mut self,
        input: &Input<'_, '_>,
        nodes: &mut [Node],
        time: f64,
        result: &mut LiveResult,
    ) -> Option<HoverOverlay> {
        if !input.options.interactive {
            return None;
        }
        if !input.c.ui.input(|state| state.pointer.any_down()) {
            self.active_slide = None;
        }
        let c = input.c;
        let ctx = c.ui.ctx();
        let pointer = ctx.input(|state| state.pointer.hover_pos());
        let root = Transform::at(c.s, input.area.min);
        let root_clip = Clip::new(input.area.intersect(c.painter.clip_rect()));
        let mut regions = Vec::new();
        self.regions(c, nodes, root, &root_clip, input.id, pointer, &mut regions);
        let under_pointer =
            |r: &&Region<'_>| pointer.is_some_and(|p| r.bounds.contains(p) && r.clip.contains(p));
        // 指针压在可点区域上时把这块的屏幕矩形记下来：外层翻页据此让路，
        // 免得在小控件上滚一格格的时候把岛屿翻到下一页。
        let wheel_zone = regions
            .iter()
            .rev()
            .filter(under_pointer)
            .find(|r| r.hit.is_some())
            .map(|r| r.bounds);
        if let Some(zone) = wheel_zone {
            let now = ctx.input(|i| i.time);
            ctx.data_mut(|data| {
                data.insert_temp(egui::Id::new("canvas-wheel-zone"), (zone, now));
            });
        }
        let hovered = regions
            .iter()
            .rev()
            .filter(under_pointer)
            .find(|r| r.hover.is_some())
            .map(|r| r.key);
        let mut tip = regions
            .iter()
            .rev()
            .filter(under_pointer)
            .find_map(|r| {
                r.hover.and_then(|hover| {
                    if !hover.details.is_empty() {
                        Some(HoverOverlay::Details { lines: hover.details.clone(), anchor: r.bounds })
                    } else { hover.hint.as_ref().map(|hint| HoverOverlay::Hint { text: hint.clone(), anchor: r.bounds }) }
                }).or_else(|| r.tip.clone().map(HoverOverlay::Chart))
            });
        if let Some(scroll) = regions
            .iter()
            .rev()
            .filter(under_pointer)
            .find(|r| r.scroll_end.is_some())
        {
            result.scroll_area = Some(scroll.bounds.intersect(scroll.clip.rect));
            let dy = ctx.input_mut(|state| {
                let dy = state.smooth_scroll_delta.y;
                state.smooth_scroll_delta.y = 0.0;
                state.raw_scroll_delta.y = 0.0;
                dy
            });
            if dy != 0.0 {
                let offset = self.scroll.entry(scroll.key.value()).or_default();
                *offset = (*offset - dy / scroll.scroll_scale)
                    .clamp(0.0, scroll.scroll_end.unwrap_or_default());
                result.animating = true;
            }
        }
        let mut pressed: Option<NodeKey> = None;
        // 滚轮：指针停在带动作的区域上（且这一片没有滚动区接手），就把滚动量交给插件，
        // 做成 date-picker 那种「滚一格换一天」的手感。滚动区优先，避免图表页抢走翻列表。
        if result.scroll_area.is_none() {
            let dy = ctx.input_mut(|state| {
                let dy = state.raw_scroll_delta.y;
                if dy != 0.0 {
                    state.raw_scroll_delta.y = 0.0;
                    state.smooth_scroll_delta.y = 0.0;
                }
                dy
            });
            if dy != 0.0 {
                if let Some(region) = regions
                    .iter()
                    .rev()
                    .filter(under_pointer)
                    .find(|r| matches!(r.hit, Some(Hit::Action(_))))
                {
                    if let Some(Hit::Action(name)) = &region.hit {
                        let step = if dy > 0.0 { -1 } else { 1 };
                        result.hit = Some(Hit::Action(format!("{name}@w{step}")));
                        // 画布已经把这格滚轮吃掉了：记一笔时间，外层翻页看这个时间戳让路，
                        // 否则滚日期滚筒时会顺手把岛屿翻到下一页。
                        let now = ctx.input(|i| i.time);
                        ctx.data_mut(|data| data.insert_temp(egui::Id::new("canvas-wheel-at"), now));
                    }
                }
            }
        }
        for region in &regions {
            // 动作永远注册成可点：能不能立刻提交由上层队列决定（提交不了就排队）。
            // 之前这里跟着 allow_action 一起关掉，正好落在“插件正在跑、写入正在飞”的那几百毫秒里，
            // 于是连按下反馈都没有，手感就是“时灵时不灵、怎么点都没反应”。
            let Some(action) = region.hit.as_ref() else {
                continue;
            };
            let rect = region.bounds.intersect(region.clip.rect);
            if !rect.is_positive() {
                continue;
            }
            let details = region.hover.filter(|hover| !hover.details.is_empty());
            // 滑块的交互 id 不带 revision：写入回来时画面会换一版，
// 带 revision 的话拖动状态每写一次就断一次，手感就是一卡一卡。
            // 交互 id 不带 revision：插件每秒会换 4 版画面，带 revision 等于每秒换 4 次 id，
            // 手指按下到松开只要跨过一次刷新，这一下点击就作废（表现为“点不动、要连点”）。
            // 画面过期由 submit_action 里的 revision 校验兜底，不必靠 id 区分。
            let id = if region.slide {
                c.ui.make_persistent_id(("canvas-slide", input.id, region.key.value()))
            } else {
                c.ui.make_persistent_id(("canvas-hit", input.id, region.key.value()))
            };
            let sense = if region.slide {
                egui::Sense::click_and_drag()
            } else {
                egui::Sense::click()
            };
            let response = c.ui.interact(rect, id, sense);
            // 按下就立刻给反馈：不等写入回来，也不等下一帧刷新。
            if response.is_pointer_button_down_on() || response.dragged() {
                pressed = Some(region.key);
            }
            if response.has_focus() && tip.is_none() {
                if let Some(hover) = details {
                    tip = Some(HoverOverlay::Details { lines: hover.details.clone(), anchor: region.bounds });
                }
            }
            if response.hovered() && under_pointer(&region) {
                ctx.set_cursor_icon(egui::CursorIcon::PointingHand);
            }
            if region.text_input {
                // 输入框：点一下拿焦点，之后把键盘敲进去的东西按 id@t… 发回插件。
                // 自己维护光标和文本都交给插件，宿主只做转发，免得两边状态打架。
                if let Hit::Action(name) = action {
                    if response.clicked() {
                        response.request_focus();
                    }
                    if response.has_focus() {
                        ctx.set_cursor_icon(egui::CursorIcon::Text);
                        let mut typed = String::new();
                        let mut back = false;
                        let mut enter = false;
                        let mut esc = false;
                        ctx.input(|i| {
                            for event in &i.events {
                                match event {
                                    egui::Event::Text(t) => typed.push_str(t),
                                    egui::Event::Key { key, pressed: true, .. } => match key {
                                        egui::Key::Backspace => back = true,
                                        egui::Key::Enter => enter = true,
                                        egui::Key::Escape => esc = true,
                                        _ => {}
                                    },
                                    _ => {}
                                }
                            }
                        });
                        if back {
                            result.hit = Some(Hit::Action(format!("{name}@bs")));
                        }
                        if !typed.is_empty() {
                            result.hit = Some(Hit::Action(format!("{name}@t{typed}")));
                        }
                        if enter {
                            result.hit = Some(Hit::Action(format!("{name}@ok")));
                        }
                        if esc {
                            result.hit = Some(Hit::Action(format!("{name}@esc")));
                        }
                    }
                }
                continue;
            }
            if region.slide {
                if let Hit::Action(name) = action {
                    let pressed = response.is_pointer_button_down_on() || response.dragged();
                    if pressed {
                        ctx.set_cursor_icon(egui::CursorIcon::ResizeHorizontal);
                    }
                    if (pressed || response.clicked() || response.drag_stopped()) && pointer.is_some() {
                        if let Some(p) = pointer {
                            let t = ((p.x - rect.left()) / rect.width()).clamp(0.0, 1.0);
                            // 拖动中把指针位置记下来，宿主据此实时画滑块头。
                            if pressed {
                                self.active_slide = Some(SlideActive {
                                    id: region.id.map(str::to_string),
                                    bounds: [
                                        rect.left(),
                                        rect.top(),
                                        rect.width(),
                                        rect.height(),
                                    ],
                                    value: t,
                                });
                            }
                            if response.drag_stopped() {
                                self.active_slide = None;
                            }
                            let now = std::time::Instant::now();
                            let changed = self.slides.get(&region.key.value()).is_none_or(
                                |(last, at)| {
                                    (t - last).abs() >= SLIDE_STEP
                                        && now.duration_since(*at) >= SLIDE_INTERVAL
                                },
                            );
                            if changed || response.drag_stopped() {
                                self.slides.insert(region.key.value(), (t, now));
                                result.hit = Some(Hit::Action(format!("{name}@{t:.3}")));
                            }
                        }
                    }
                }
                continue;
            }
            // 探针：指针落在区域里就按横坐标发比例，不用按下。图表悬停竖线、读数联动全靠这个。
            if region.probe {
                if let Hit::Action(name) = action {
                    if let Some(p) = pointer.filter(|_| under_pointer(&region)) {
                        let t = ((p.x - rect.left()) / rect.width()).clamp(0.0, 1.0);
                        let now = std::time::Instant::now();
                        let last = self.probes.get(&region.key.value()).copied();
                        // 指针不动的时候也要按节奏补发一次：插件换画面那一下会把上一次动作判成过期，
                        // 只发一次的写法会表现为“停在那儿就没联动，得再抖一下鼠标才出来”。
                        let send = match last {
                            None => true,
                            Some((last, at)) => {
                                let since = now.duration_since(at);
                                ((t - last).abs() >= PROBE_STEP && since >= PROBE_INTERVAL)
                                    || since >= PROBE_REPEAT
                            }
                        };
                        if send {
                            self.probes.insert(region.key.value(), (t, now));
                            self.probe_live = Some((region.key.value(), name.clone()));
                            result.hit = Some(Hit::Action(format!("{name}@{t:.4}")));
                            result.animating = true;
                        }
                    }
                }
                continue;
            }
            let keyboard_selection = details.is_some() && response.has_focus()
                && !response.clicked_by(egui::PointerButton::Primary);
            if response.clicked() && (keyboard_selection || pointer.is_none() || under_pointer(&region)) {
                result.hit = Some((*action).clone());
            }
        }
        // 指针从探针上移开：补发收起动作，插件据此把竖线和读数还原成实时值。
        // 一次写入可能被“画面刚换过”判成过期，所以这段时间里反复补几次，插件那边也按时间兜底。
        let on_probe = pointer.is_some_and(|_| regions.iter().any(|r| r.probe && under_pointer(&r)));
        if let Some((key, name)) = self.probe_live.clone() {
            let still = pointer.is_some_and(|_| {
                regions
                    .iter()
                    .any(|r| r.probe && r.key.value() == key && under_pointer(&r))
            });
            if !still {
                self.probe_live = None;
                self.probes.remove(&key);
                // last 往前退一个间隔：离开的那一帧就把收起动作发出去，别等 200ms 才动
                let now = std::time::Instant::now();
                self.probe_clear = Some((name, now + PROBE_CLEAR, now - PROBE_REPEAT));
            }
        }
        if on_probe {
            self.probe_clear = None;
        } else if let Some((name, until, last)) = self.probe_clear.clone() {
            let now = std::time::Instant::now();
            if now >= until {
                self.probe_clear = None;
            } else if now.duration_since(last) >= PROBE_REPEAT {
                self.probe_clear = Some((name.clone(), until, now));
                if result.hit.is_none() {
                    result.hit = Some(Hit::Action(format!("{name}@-1")));
                    result.animating = true;
                }
            }
        }
        self.probes.retain(|id, _| {
            regions.iter().any(|region| region.probe && region.key.value() == *id)
        });
        self.slides.retain(|id, _| {
            regions.iter().any(|region| region.slide && region.key.value() == *id)
        });
        self.scroll.retain(|id, _| {
            regions
                .iter()
                .any(|region| region.key.value() == *id && region.scroll_end.is_some())
        });
        self.visuals(input, nodes, input.id, hovered, pressed, time, &mut result.animating);
        tip
    }

    fn regions<'a>(
        &self,
        c: &Card<'_>,
        nodes: &'a [Node],
        transform: Transform,
        clip: &Clip,
        parent: NodeKey,
        pointer: Option<Pos2>,
        regions: &mut Vec<Region<'a>>,
    ) {
        if !clip.rect.is_positive() || !(0.0 < transform.scale && transform.scale <= 1024.0) {
            return;
        }
        for (index, node) in nodes.iter().enumerate() {
            if node.style.opacity.initial() <= 0.0 {
                continue;
            }
            let key = key(parent, index, node);
            let scroll = node.scroll.as_ref();
            if node.hit.is_some()
                || node.hover.is_some()
                || scroll.is_some()
                || !node.tips.is_empty()
            {
                let bounds = bounds(c, node, transform).intersect(clip.rect);
                if bounds.is_positive() {
                    let scale = match &node.kind {
                        Kind::Group { scale, .. } => transform.scale * scale.initial(),
                        _ => transform.scale,
                    };
                    let scroll_end = scroll
                        .map(|scroll| scroll.content - bounds.height() / scale)
                        .filter(|size| *size > 0.0);
                    let tip = pointer.and_then(|p| {
                        let local = transform.local(p);
                        let tip = node.tips.iter().min_by(|a, b| {
                            (a.x - local.x).abs().total_cmp(&(b.x - local.x).abs())
                        })?;
                        Some(TipAt {
                            tip: tip.clone(),
                            x: transform.xy(tip.x, local.y).x,
                            chart: bounds,
                        })
                    });
                    regions.push(Region {
                        key,
                        id: node.id.as_deref(),
                        bounds,
                        clip: clip.clone(),
                        hit: node.hit.as_ref(),
                        slide: node.slide,
                        probe: node.probe,
                        text_input: node.text_input,
                        hover: node.hover.as_ref(),
                        scroll_end,
                        scroll_scale: scale,
                        tip,
                    });
                }
            }
            if let Kind::Group {
                group,
                translate,
                rotate,
                scale,
                clip: inner,
            } = &node.kind
            {
                let mut child = transform.child(translate, rotate.initial(), scale.initial());
                let clipped = inner.as_ref().map(|bounds| clip.child(bounds, child));
                if let Some(offset) = self.scroll.get(&key.value()) {
                    child = child.child(&[num(0.0), num(-offset)], 0.0, 1.0);
                }
                self.regions(
                    c,
                    group,
                    child,
                    clipped.as_ref().unwrap_or(clip),
                    key,
                    pointer,
                    regions,
                );
            }
        }
    }

    fn visuals(
        &mut self,
        input: &Input<'_, '_>,
        nodes: &mut [Node],
        parent: NodeKey,
        hovered: Option<NodeKey>,
        pressed: Option<NodeKey>,
        time: f64,
        animating: &mut bool,
    ) {
        for (index, node) in nodes.iter_mut().enumerate() {
            let key = key(parent, index, node);
            if let Kind::Group {
                group: children, ..
            } = &mut node.kind
            {
                self.visuals(input, children, key, hovered, pressed, time, animating);
                if let Some(offset) = self
                    .scroll
                    .get(&key.value())
                    .copied()
                    .filter(|offset| *offset > 0.0)
                {
                    *children = vec![group(std::mem::take(children), [0.0, -offset], 0.0, None)];
                }
            }
            let is_pressed = Some(key) == pressed;
            // 没有声明 hover 的节点也要有按压反馈。
            let Some(hover) = node.hover.clone() else {
                if is_pressed {
                    *node = press_wrap(input.c, node.clone(), 0.0);
                    *animating = true;
                }
                continue;
            };
            let entered = Some(key) == hovered;
            let duration = node
                .animate
                .as_ref()
                .map_or(0.0, |animation| f64::from(animation.ms) / 1000.0);
            let target = f32::from(u8::from(entered));
            let mut value = target;
            if duration > 0.0 {
                let track = self.hover.entry(key.value()).or_insert(HoverTrack {
                    from: 0.0,
                    entered: false,
                    at: time,
                });
                if entered != track.entered {
                    *track = HoverTrack {
                        from: track.value(time, duration),
                        entered,
                        at: time,
                    };
                }
                value = track.value(time, duration);
                *animating |= value != target;
            }
            if let Some(opacity) = &hover.opacity {
                let start = node.style.opacity.initial();
                node.style.opacity = num(start + (opacity.initial() - start) * value);
            }
            if let Some(fill) = &hover.fill {
                let before = match &node.style.fill {
                    Some(Paint::Solid(color)) => input.theme.color(color),
                    _ => Color32::TRANSPARENT,
                };
                if value > 0.0 {
                    node.style.fill = Some(Paint::Solid(mix_color(
                        before,
                        input.theme.color(fill),
                        value,
                    )));
                }
            }
            let lift = hover
                .lift
                .as_ref()
                .map(|lift| lift.initial() * value)
                .filter(|lift| *lift != 0.0)
                .unwrap_or(0.0);
            if lift != 0.0 || is_pressed {
                // 按下时下沉 1px 并轻微缩一下，松手立刻回弹：手感跟原生按钮一致。
                *node = if is_pressed {
                    *animating = true;
                    press_wrap(input.c, node.clone(), lift)
                } else {
                    group(vec![node.clone()], [0.0, -lift], 0.0, None)
                };
            }
        }
    }
}

/// 按压反馈：以节点自身中心缩到 97%，再视 hover 的 lift 一起下沉 1px。
/// `Kind::Group` 的 scale 是绕画布原点缩放的，直接给 0.97 会让按钮整体往左上跳几个像素，
/// 所以这里用 translate 把缩放基准搬回节点中心。
fn press_wrap(c: &Card<'_>, node: Node, lift: f32) -> Node {
    const PRESS: f32 = 0.97;
    let rect = bounds(c, &node, Transform::new(1.0));
    let [dx, dy] = if rect.is_positive() {
        let center = rect.center();
        [
            center.x * (1.0 - PRESS),
            center.y * (1.0 - PRESS) + 1.0 - lift,
        ]
    } else {
        [0.0, 1.0 - lift]
    };
    let mut wrapper = group(vec![node], [dx, dy], 0.0, None);
    if let Kind::Group { scale, .. } = &mut wrapper.kind {
        *scale = num(PRESS);
    }
    wrapper
}

pub(super) fn bounds(c: &Card<'_>, node: &Node, transform: Transform) -> Rect {
    if !(0.0 < transform.scale && transform.scale <= 1024.0) {
        return Rect::NOTHING;
    }
    let width = node
        .style
        .stroke
        .as_ref()
        .map_or(0.0, |_| node.style.width.initial() * transform.scale * 0.5);
    let box_rect = match &node.kind {
        Kind::Rect { rect, .. } | Kind::Image { rect, .. } | Kind::Icon { rect, .. } => transform.bounds(rect),
        Kind::Pet { at, size, .. } => {
            let center = transform.point(at);
            let size = size.initial() * transform.scale;
            Rect::from_center_size(center, egui::vec2(size, size * 0.7))
        }
        Kind::Circle([x, y, r]) => Rect::from_center_size(
            transform.xy(x.initial(), y.initial()),
            egui::Vec2::splat(2.0 * r.initial() * transform.scale),
        ),
        Kind::Arc {
            c: center,
            r,
            start,
            sweep,
        } => Rect::from_points(
            &geometry::arc(
                transform.point(center),
                r.initial() * transform.scale,
                start.initial() + transform.angle.to_degrees(),
                sweep.initial(),
                c.ui.ctx().pixels_per_point(),
            )
            .points,
        ),
        Kind::Line([x0, y0, x1, y1]) => Rect::from_two_pos(
            transform.xy(x0.initial(), y0.initial()),
            transform.xy(x1.initial(), y1.initial()),
        ),
        Kind::Polyline { points, area } => {
            let mut bounds = Rect::from_points(
                &points
                    .iter()
                    .map(|point| transform.point(point))
                    .collect::<Vec<_>>(),
            );
            if let (Some(first), Some(last), Some(area)) = (points.first(), points.last(), area) {
                bounds = bounds.union(Rect::from_two_pos(
                    transform.xy(first[0].initial(), area.initial()),
                    transform.xy(last[0].initial(), area.initial()),
                ));
            }
            bounds
        }
        Kind::Path(commands) => geometry::path(
            commands,
            transform,
            c.ui.ctx().pixels_per_point(),
            // 点击区域要算完整外框，不受绘制预算限制。
            None,
        )
        .into_iter()
        .flatten()
        .fold(Rect::NOTHING, |rect, contour| {
            rect.union(Rect::from_points(&contour.points))
        }),
        Kind::Text {
            text,
            at,
            size,
            weight,
            align,
            max_width,
            lines, font,
            ..
        } => {
            let pixels_per_point = c.ui.ctx().pixels_per_point();
            let galley = c.ui.fonts(|fonts| {
                fonts.layout_job(super::text_job(
                    text,
                    (size.initial() * transform.scale).min(256.0 / pixels_per_point),
                    *weight,
                    align,
                    max_width.as_ref().map(|w| w.initial() * transform.scale),
                    *lines,
                    font.as_deref(),
                    &fonts.families(),
                ))
            });
            let base = galley
                .rows
                .first()
                .and_then(|row| row.glyphs.first())
                .map_or(0.0, |glyph| glyph.pos.y);
            let rotation = egui::emath::Rot2::from_angle(transform.angle);
            galley
                .rect
                .translate(egui::vec2(0.0, -base))
                .rotate_bb(rotation)
                .translate(transform.point(at).to_vec2())
        }
        Kind::Group {
            group,
            clip,
            translate,
            rotate,
            scale,
        } => {
            let child = transform.child(translate, rotate.initial(), scale.initial());
            match clip {
                Some(clip) if node.scroll.is_some() => child.bounds(clip),
                _ => {
                    let bounds = group.iter().fold(Rect::NOTHING, |rect, node| {
                        rect.union(bounds(c, node, child))
                    });
                    clip.as_ref()
                        .map_or(bounds, |clip| bounds.intersect(child.bounds(clip)))
                }
            }
        }
    };
    box_rect.expand(width)
}
