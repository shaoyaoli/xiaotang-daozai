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
    var playing = st ? !!st.playing : false;
    var onCount = 0;

    for (var i = 0; i < SOURCES.length; i++) {
        var id = SOURCES[i][0];
        var label = SOURCES[i][1];
        var col = i % 2;
        var row = Math.floor(i / 2);
        var x = col === 0 ? 0 : TILE_W + GAP_X;
        var y = row * (TILE_H + GAP_Y);
        var info = st && st.sources[id] ? st.sources[id] : null;
        var on = !!(info && info.on);
        if (on) onCount++;
        var gain = info ? Number(info.gain) : 0.7;

        nodes.push({
            rect: [x, y, TILE_W, TILE_H],
            r: 14,
            fill: on ? "$accent" : "$card",
            hit: { action: "t_" + id },
            hover: { opacity: on ? 1 : 0.92, lift: 1, hint: label + (on ? " · 点击关闭" : " · 点击开启") }
        });
        nodes.push({
            text: connected ? label : label,
            at: [x + 16, y + 27],
            size: 15,
            weight: 600,
            color: on ? "$bg" : "$text"
        });
        nodes.push({
            text: connected ? (on ? "开" : "关") : "—",
            at: [x + TILE_W - 16, y + 27],
            size: 13,
            align: "right",
            color: on ? "$bg" : "$muted"
        });
        nodes.push({
            text: connected ? Math.round(gain * 100) + "%" : "未连接",
            at: [x + 16, y + 48],
            size: 11,
            color: on ? "$bg" : "$dim"
        });
    }

    var baseY = 3 * (TILE_H + GAP_Y) + 12; // 228

    nodes.push({
        text: "主音量 " + (connected ? Math.round(master * 100) + "%" : "--"),
        at: [0, baseY + 12],
        size: 13,
        color: "$muted"
    });
    if (connected) {
        nodes.push({
            text: playing ? "播放中" : "已暂停",
            at: [387, baseY + 12],
            size: 12,
            align: "right",
            color: playing ? "$accent" : "$dim"
        });
    }
    nodes.push({ rect: [0, baseY + 20, 387, 10], r: 5, fill: "$track" });
    nodes.push({
        rect: [0, baseY + 20, Math.max(connected ? 6 : 6, 387 * master), 10],
        r: 5,
        fill: "$accent"
    });

    var by = baseY + 44; // 272
    var buttons = [
        { x: 0, w: 86, label: "音量 -10%", action: "vol_down" },
        { x: 96, w: 186, label: playing ? "暂停" : "播放", action: "play_pause" },
        { x: 293, w: 94, label: "音量 +10%", action: "vol_up" }
    ];
    for (var b = 0; b < buttons.length; b++) {
        var btn = buttons[b];
        nodes.push({
            rect: [btn.x, by, btn.w, 34],
            r: 12,
            fill: "$card",
            hit: { action: btn.action },
            hover: { opacity: 0.86, hint: btn.label }
        });
        nodes.push({
            text: btn.label,
            at: [btn.x + btn.w / 2, by + 22],
            size: 12,
            align: "center",
            color: "$text"
        });
    }

    var height = by + 34;

    if (!connected) {
        nodes.push({
            text: "本机服务未连接：双击 H:\\AmbientAudio\\start-ambient.vbs 后再刷新",
            at: [0, height + 20],
            size: 11,
            color: "$dim",
            max_width: 387
        });
        height += 26;
    }

    return { height: Math.min(360, height), nodes: nodes };
}

function summaryText(st) {
    if (!st) return { state: "offline", label: "环境音", summary: "本机混音服务未连接" };
    var on = 0;
    for (var i = 0; i < SOURCES.length; i++) {
        var id = SOURCES[i][0];
        if (st.sources[id] && st.sources[id].on) on++;
    }
    return {
        state: st.playing ? "running" : "paused",
        label: "环境音",
        summary: on + " 路声音 · 主音量 " + Math.round(Number(st.master) * 100) + "%"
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

    if (id === "play_pause") {
        return { request: { key: "play", method: "POST", body: { playing: !(st && st.playing) } } };
    }
    if (id === "vol_up" || id === "vol_down") {
        var m = st ? Number(st.master) : 0.8;
        m = m + (id === "vol_up" ? 0.1 : -0.1);
        m = Math.min(1, Math.max(0, m));
        return { request: { key: "master", method: "POST", body: { gain: Math.round(m * 100) / 100 } } };
    }
    if (id.indexOf("t_") === 0) {
        var sid = id.slice(2);
        var on = !(st && st.sources && st.sources[sid] && st.sources[sid].on);
        return { request: { key: "set", method: "POST", body: { id: sid, on: on } } };
    }
    return { canvas: buildCanvas(st), storage: { state: st } };
}