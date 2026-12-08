// 岛仔「环境音」插件 · 主入口
// 依赖本机服务：http://127.0.0.1:48765（H:\AmbientAudio\ambient_server.py）

var SOURCES = [
    ["rain", "雨"],
    ["stream", "溪流"],
    ["wind", "风"],
    ["waves", "海浪"],
    ["fire", "炉火"],
    ["brown", "布朗噪声"]
];

var TILE_W = 185;
var TILE_H = 64;
var GAP_X = 17;
var GAP_Y = 8;
var WIDTH = 387;

var PAD_TOP = 16;          // 图标区和滑块之间留的空
var SLIDER_H = 26;         // 滑块命中区高度
var BAR_H = 8;
var BASE_Y = 3 * (TILE_H + GAP_Y);            // 216
var BAR_Y = BASE_Y + PAD_TOP + SLIDER_H / 2;  // 轨道中心
var BAR_TOP = BAR_Y - BAR_H / 2;

// 服务端返回的 state；没有时返回 null
function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s || !s.sources || typeof s.sources !== "object") return null;
        return s;
    } catch (e) {
        return null;
    }
}

// 拿不到读取结果时，用上一次动作留下的状态兜底，避免整页退回“全关”。
function currentState(input) {
    var s = parseState(input.source);
    if (s) return s;
    var saved = input.storage && input.storage.state;
    if (saved && saved.sources && typeof saved.sources === "object") return saved;
    return null;
}

function masterOf(st) {
    var m = st ? Number(st.master) : 0.8;
    if (!(m >= 0 && m <= 1)) m = 0.8;
    return m;
}

function entryOf(st, id) {
    if (!st || !st.sources) return null;
    if (st.sources[id]) return st.sources[id];
    // 兼容旧状态里的单数写法：海浪在服务端叫 waves，早期写成 wave。
    var alt = id === "waves" ? "wave" : (id === "wave" ? "waves" : null);
    return alt ? st.sources[alt] || null : null;
}

function sourceOn(st, id) {
    var entry = entryOf(st, id);
    return !!(entry && entry.on);
}

function copyState(st) {
    if (!st) return null;
    var out = {};
    for (var k in st) { if (Object.prototype.hasOwnProperty.call(st, k)) out[k] = st[k]; }
    out.sources = {};
    for (var id in st.sources) {
        if (Object.prototype.hasOwnProperty.call(st.sources, id)) {
            var src = st.sources[id];
            out.sources[id] = { on: !!src.on, gain: src.gain, label: src.label };
        }
    }
    return out;
}

function buildCanvas(st) {
    var nodes = [];
    var master = masterOf(st);

    for (var i = 0; i < SOURCES.length; i++) {
        var id = SOURCES[i][0];
        var label = SOURCES[i][1];
        var col = i % 2;
        var row = Math.floor(i / 2);
        var x = col === 0 ? 0 : TILE_W + GAP_X;
        var y = row * (TILE_H + GAP_Y);
        var on = sourceOn(st, id);

        nodes.push({
            rect: [x, y, TILE_W, TILE_H],
            r: 14,
            fill: on ? "$accent" : "$card",
            hit: { action: "t_" + id },
            hover: { opacity: on ? 1 : 0.9, lift: 1 }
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

    // 轨道
    nodes.push({ rect: [0, BAR_TOP, WIDTH, BAR_H], r: 4, fill: "$track" });
    if (master > 0) {
        nodes.push({
            rect: [0, BAR_TOP, Math.max(BAR_H, WIDTH * master), BAR_H],
            r: 4,
            fill: "$accent"
        });
    }
    // 滑块头
    nodes.push({
        circle: [Math.min(WIDTH - 8, Math.max(8, WIDTH * master)), BAR_Y, 7],
        fill: "$text"
    });
    // 整条轨道是拖动区：按住拖动会按指针位置发出 master@0.42 这样的动作。
    nodes.push({
        rect: [0, BASE_Y + PAD_TOP, WIDTH, SLIDER_H],
        r: 0,
        fill: "$track",
        opacity: 0.01,
        slide: true,
        hit: { action: "master" }
    });

    return { height: BASE_Y + PAD_TOP + SLIDER_H, nodes: nodes };
}

function summaryText(st) {
    var on = 0;
    for (var i = 0; i < SOURCES.length; i++) {
        if (sourceOn(st, SOURCES[i][0])) on++;
    }
    return {
        state: on > 0 ? "running" : "paused",
        label: "环境音",
        summary: on > 0 ? on + " 路声音" : "全部关闭"
    };
}

function refresh(input) {
    var st = currentState(input);
    var status = summaryText(st);
    status.tags = ["本机合成", "6 路混音"];
    return {
        status: status,
        canvas: buildCanvas(st),
        storage: { state: st }
    };
}

function action(input) {
    var act = input.action || {};
    var id = act.id || "";
    var st = currentState(input);

    if (act.lastWrite) {
        // 写入回执：服务端直接返回最新 state
        var lw = act.lastWrite;
        if (lw.body && typeof lw.body === "object" && lw.body.sources) {
            st = lw.body;
        }
        return {
            status: summaryText(st),
            canvas: buildCanvas(st),
            storage: { state: st }
        };
    }

    // 滑块拖动：master@0.42
    var at = id.indexOf("@");
    if (id.slice(0, at === -1 ? id.length : at) === "master" && at > 0) {
        var v = parseFloat(id.slice(at + 1));
        if (!(v >= 0 && v <= 1)) return { canvas: buildCanvas(st), storage: { state: st } };
        v = Math.round(v * 1000) / 1000;
        var next = copyState(st) || { master: v, playing: true, sources: {} };
        next.master = v;
        return {
            status: summaryText(next),
            canvas: buildCanvas(next),
            request: { key: "master", method: "POST", body: { gain: v } },
            storage: { state: next }
        };
    }

    if (id.indexOf("t_") === 0) {
        var sid = id.slice(2);
        var on = !sourceOn(st, sid);
        var after = copyState(st) || { master: 0.8, playing: true, sources: {} };
        if (!after.sources[sid]) after.sources[sid] = { on: on, gain: 0.75 };
        after.sources[sid].on = on;
        if (sid === "waves" && after.sources.wave) delete after.sources.wave;
        return {
            status: summaryText(after),
            canvas: buildCanvas(after),
            request: { key: "set", method: "POST", body: { id: sid, on: on } },
            storage: { state: after }
        };
    }

    return { canvas: buildCanvas(st), storage: { state: st } };
}