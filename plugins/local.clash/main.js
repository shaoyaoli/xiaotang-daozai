// 岛仔「代理」插件 · 主入口
// 本机桥：http://127.0.0.1:48767（H:\ClashBridge\clash_bridge.py）
// 开关不碰进程：走 mihomo 自带接口切 mode + 开关系统代理，核心和 Clash Verge 本体完全不动。

var WIDTH = 387;
var PAD = 10;
var CARD_H = 68;
var EASE = { ms: 220, ease: "spring" };
var INTENT_MS = 8000;

var CHIP_H = 28;
var CHIP_W = 74;
var CHIP_Y = CARD_H + 10;

// ---------------------------------------------------------------- 状态
function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s) return null;
        if (s.ok === false) return null;
        return s;
    } catch (e) {
        return null;
    }
}

function currentState(input) {
    var st = parseState(input.source);
    if (!st) return null;
    var meta = (input.storage && input.storage.meta) || {};
    var now = Date.now();
    if (meta.intent && now - meta.intent.t < INTENT_MS) {
        if (!!meta.intent.on !== !!st.on) st.on = meta.intent.on;
    }
    if (meta.modeIntent && now - meta.modeIntent.t < INTENT_MS) {
        var want = meta.modeIntent.mode;
        if (st.mode !== want) st.mode = st.on ? want : st.mode;
    }
    return st;
}

function modeLabel(st) {
    if (!st.on) return "直连";
    return st.mode === "global" ? "全局" : "规则";
}

// ---------------------------------------------------------------- 画布
function buildCanvas(st) {
    var w = WIDTH - PAD * 2;
    var on = !!(st && st.on);
    var nodes = [];

    nodes.push({ id: "card", rect: [PAD, 0, w, CARD_H], r: 24, fill: "$card", animate: EASE });

    var title = st ? (on ? "走代理" : "直连") : "未连接";
    var sub = st
        ? (on ? modeLabel(st) + "模式 · " + st.address : "系统代理已关闭")
        : "桥没有响应";

    nodes.push({ id: "t1", text: title, at: [PAD + 16, 30], size: 15.5, weight: 600, fill: "$text", animate: EASE });
    nodes.push({ id: "t2", text: sub, at: [PAD + 16, 51], size: 11, fill: "$muted", animate: EASE });

    var trackW = 52;
    var trackH = 30;
    var tx = PAD + w - 14 - trackW;
    var ty = (CARD_H - trackH) / 2;
    nodes.push({
        id: "trk", rect: [tx, ty, trackW, trackH], r: trackH / 2,
        fill: on ? "$accent" : "$track", opacity: on ? 1 : 0.55, animate: EASE,
        hover: { lift: 0.6 }, hit: st ? { action: "px" } : undefined
    });
    var knobR = 12;
    var kx = on ? tx + trackW - 8 - knobR : tx + 8 + knobR;
    nodes.push({
        id: "knob", circle: [kx, ty + trackH / 2, knobR], fill: "#FFFFFF",
        shadow: "sm", animate: EASE, hit: st ? { action: "px" } : undefined
    });

    // 模式胶囊：只在走代理时可用
    var modes = [["rule", "规则"], ["global", "全局"]];
    for (var i = 0; i < modes.length; i++) {
        var cx = PAD + i * (CHIP_W + 8);
        var active = !!st && on && st.mode === modes[i][0];
        nodes.push({
            id: "chip" + i, rect: [cx, CHIP_Y, CHIP_W, CHIP_H], r: CHIP_H / 2,
            fill: active ? "$accent" : "$card",
            opacity: active ? 0.18 : (on ? 1 : 0.5),
            animate: EASE,
            hover: on ? { lift: 0.8 } : undefined,
            hit: on ? { action: "m" + modes[i][0] } : undefined
        });
        nodes.push({
            id: "chipt" + i, text: modes[i][1],
            at: [cx + CHIP_W / 2, CHIP_Y + CHIP_H / 2 + 4.2],
            size: 12, align: "center",
            fill: active ? "$accent" : (on ? "$text" : "$muted"),
            opacity: on ? 1 : 0.6, animate: EASE
        });
    }

    return { height: CHIP_Y + CHIP_H + 6, nodes: nodes };
}

function summary(st) {
    if (!st) {
        return { state: "paused", label: "代理", summary: "本机桥未连接", tags: [] };
    }
    return {
        state: st.on ? "running" : "paused",
        label: "代理",
        summary: st.on ? "走代理 · " + st.address : "直连",
        tags: st.on ? [modeLabel(st)] : []
    };
}

// 收起后岛上的小地球：走代理时带经纬线，直连时一道斜杠，桥没响应时淡掉。
function pinnedNodes(st, cx, cy) {
    var on = !!(st && st.on);
    var tone = !st ? "$dim" : (on ? "$accent" : "$muted");
    var opacity = st ? 1 : 0.55;
    var r = 8.2;
    function n(v) { return Math.round(v * 10) / 10; }
    var nodes = [];
    nodes.push({ circle: [cx, cy, r], stroke: tone, width: 1.6, opacity: opacity });
    if (on) {
        nodes.push({ line: [n(cx - r), cy, n(cx + r), cy], stroke: tone, width: 1.3, opacity: opacity });
        nodes.push({ path: "M" + cx + " " + n(cy - r) + " Q" + n(cx + r * 0.72) + " " + cy + " " + cx + " " + n(cy + r), stroke: tone, width: 1.3, opacity: opacity });
        nodes.push({ path: "M" + cx + " " + n(cy - r) + " Q" + n(cx - r * 0.72) + " " + cy + " " + cx + " " + n(cy + r), stroke: tone, width: 1.3, opacity: opacity });
    } else if (st) {
        nodes.push({ line: [n(cx - 5.8), n(cy + 5.8), n(cx + 5.8), n(cy - 5.8)], stroke: tone, width: 1.7, opacity: opacity, cap: "round" });
    }
    return nodes;
}

function buildPinned(input, st) {
    var out = { canvas: { width: 24, nodes: pinnedNodes(st, 12, 11) } };
    if (input && input.supports_pinned_side_canvas === true) {
        out.side_canvas = { width: 30, nodes: pinnedNodes(st, 15, 11) };
    }
    return out;
}

function reply(input, st, extra) {
    var old = input.storage || {};
    var storage = {
        meta: (extra && extra.meta) || old.meta || {},
        pending: null
    };
    var out = {
        status: summary(st),
        canvas: buildCanvas(st),
        pinned: buildPinned(input, st),
        storage: storage
    };
    if (extra && extra.request) out.request = extra.request;
    return out;
}

function refresh(input) {
    var st = currentState(input);
    var meta = (input.storage && input.storage.meta) || {};
    var now = Date.now();
    var next = {};
    if (meta.intent && now - meta.intent.t < INTENT_MS) next.intent = meta.intent;
    if (meta.modeIntent && now - meta.modeIntent.t < INTENT_MS) next.modeIntent = meta.modeIntent;
    // 快照追上了就丢掉意图
    if (st && next.intent && !!next.intent.on === !!st.on) delete next.intent;
    if (st && next.modeIntent && st.mode === next.modeIntent.mode) delete next.modeIntent;
    return reply(input, st, { meta: next });
}

function action(input) {
    var act = input.action || {};
    var id = act.id || "";
    var now = Date.now();
    var st = currentState(input);
    var meta = {};
    var old = (input.storage && input.storage.meta) || {};
    if (old.intent) meta.intent = old.intent;
    if (old.modeIntent) meta.modeIntent = old.modeIntent;
    if (!st) return reply(input, st, { meta: meta });
    if (act.lastWrite) return reply(input, st, { meta: meta });

    if (id === "px") {
        var next = !st.on;
        st.on = next;
        meta.intent = { on: next, t: now };
        return reply(input, st, {
            meta: meta,
            request: { key: "toggle", method: "POST", body: { on: next } }
        });
    }
    if (id.indexOf("m") === 0) {
        var mode = id.slice(1);
        if (mode !== "rule" && mode !== "global") return reply(input, st, { meta: meta });
        if (!st.on) return reply(input, st, { meta: meta });
        st.mode = mode;
        meta.modeIntent = { mode: mode, t: now };
        return reply(input, st, {
            meta: meta,
            request: { key: "mode", method: "POST", body: { mode: mode } }
        });
    }
    return reply(input, st, { meta: meta });
}