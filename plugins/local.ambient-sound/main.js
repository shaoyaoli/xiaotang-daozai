// 岛仔「环境音」插件 · 主入口
// 依赖本机服务：http://127.0.0.1:48765（H:\AmbientAudio\ambient_server.py）

var SOURCES = [
    ["rain", "雨"],
    ["stream", "溪流"],
    ["wind", "风"],
    ["wave", "海浪"],
    ["fire", "炉火"],
    ["brown", "布朗噪声"]
];

var TILE_W = 185;
var TILE_H = 64;
var GAP_X = 17;
var GAP_Y = 8;
var WIDTH = 387;

// 主音量滑块：把 387 宽的轨道切成 20 段，点哪段就把音量设到那一段。
var ZONES = 20;
var PAD_TOP = 12;          // 图标区和滑块之间留的空
var SLIDER_H = 28;         // 命中条高度
var BAR_H = 8;
var BAR_Y = PAD_TOP + SLIDER_H / 2;   // 轨道中心（相对 baseY）
var BAR_TOP = BAR_Y - BAR_H / 2;

function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s || !s.sources) return null;
        return s;
    } catch (e) {
        return null;
    }
}

function buildCanvas(st) {
    var nodes = [];
    var connected = !!st;
    var master = st ? Number(st.master) : 0.8;
    if (!(master >= 0 && master <= 1)) master = 0.8;

    for (var i = 0; i < SOURCES.length; i++) {
        var id = SOURCES[i][0];
        var label = SOURCES[i][1];
        var col = i % 2;
        var row = Math.floor(i / 2);
        var x = col === 0 ? 0 : TILE_W + GAP_X;
        var y = row * (TILE_H + GAP_Y);
        var info = st && st.sources[id] ? st.sources[id] : null;
        var on = !!(info && info.on);

        nodes.push({
            rect: [x, y, TILE_W, TILE_H],
            r: 14,
            fill: on ? "$accent" : "$card",
            hit: { action: "t_" + id },
            hover: { opacity: on ? 1 : 0.92, lift: 1, hint: label + (on ? " · 点击关闭" : " · 点击开启") }
        });
        nodes.push({
            text: label,
            at: [x + 16, y + 40],
            size: 15,
            weight: 600,
            color: on ? "$bg" : "$text"
        });
        nodes.push({
            text: on ? "开" : "关",
            at: [x + TILE_W - 16, y + 40],
            size: 13,
            align: "right",
            color: on ? "$bg" : "$muted"
        });
    }

    var baseY = 3 * (TILE_H + GAP_Y); // 216

    // 轨道
    nodes.push({ rect: [0, baseY + BAR_TOP, WIDTH, BAR_H], r: 4, fill: "$track" });
    if (master > 0) {
        nodes.push({
            rect: [0, baseY + BAR_TOP, Math.max(BAR_H, WIDTH * master), BAR_H],
            r: 4,
            fill: "$accent"
        });
    }
    // 滑块头
    nodes.push({
        circle: [Math.min(WIDTH - 8, Math.max(8, WIDTH * master)), baseY + BAR_Y, 7],
        fill: connected ? "$text" : "$muted"
    });

    if (connected) {
        // 透明命中条：点/拖到哪一段就把主音量设到哪一段。
        var zoneW = WIDTH / ZONES;
        for (var z = 0; z < ZONES; z++) {
            nodes.push({
                rect: [z * zoneW, baseY + PAD_TOP, zoneW, SLIDER_H],
                r: 0,
                fill: "$track",
                opacity: 0.01,
                hit: { action: "m" + z }
            });
        }
    } else {
        nodes.push({
            text: "本机服务未连接：双击 H:\\AmbientAudio\\start-ambient.vbs 后再刷新",
            at: [0, baseY + PAD_TOP + SLIDER_H + 16],
            size: 11,
            color: "$dim",
            max_width: WIDTH
        });
    }

    return {
        height: baseY + PAD_TOP + SLIDER_H + (connected ? 0 : 26),
        nodes: nodes
    };
}

function summaryText(st) {
    if (!st) return { state: "offline", label: "环境音", summary: "本机混音服务未连接" };
    var on = 0;
    for (var i = 0; i < SOURCES.length; i++) {
        var id = SOURCES[i][0];
        if (st.sources[id] && st.sources[id].on) on++;
    }
    return {
        state: on > 0 ? "running" : "paused",
        label: "环境音",
        summary: on > 0 ? on + " 路声音" : "全部关闭"
    };
}

function refresh(input) {
    var st = parseState(input.source);
    var status = summaryText(st);
    status.tags = st ? ["本机合成", "6 路混音"] : ["未连接"];
    return {
        status: status,
        canvas: buildCanvas(st),
        storage: { state: st }
    };
}

function action(input) {
    var act = input.action || {};
    var id = act.id || "";
    var lw = act.lastWrite;
    var st = (input.storage && input.storage.state) || null;

    if (lw) {
        // 写入回执：服务端直接返回最新 state
        if (lw.body && typeof lw.body === "object" && lw.body.sources) {
            st = lw.body;
        }
        var status = summaryText(st);
        return { status: status, canvas: buildCanvas(st), storage: { state: st } };
    }

    if (id.charAt(0) === "m" && id.length > 1) {
        var z = parseInt(id.slice(1), 10);
        if (!(z >= 0 && z < ZONES)) return { canvas: buildCanvas(st), storage: { state: st } };
        var gain = z === ZONES - 1 ? 1 : Math.round(((z + 0.5) / ZONES) * 100) / 100;
        return { request: { key: "master", method: "POST", body: { gain: gain } } };
    }
    if (id.indexOf("t_") === 0) {
        var sid = id.slice(2);
        var on = !(st && st.sources && st.sources[sid] && st.sources[sid].on);
        return { request: { key: "set", method: "POST", body: { id: sid, on: on } } };
    }
    return { canvas: buildCanvas(st), storage: { state: st } };
}