// 岛仔「米家」插件 · 主入口
// 本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var VIEW = 356;
var PAD = 10;
var INNER = 18;
var EASE = { ms: 200, ease: "spring" };
var SLIDE_MS = 240;
var PENDING_MS = 5000;
var SCENE_GLOW_MS = 2200;

// 灯带 9 档动态效果，顺序按米家灯带的出厂效果表（0 为常亮）。
var MODES = ["常亮", "彩虹", "极光", "波浪", "光谱", "火焰", "彗星", "循环", "块状"];
var SWATCHES = [
    ["#FF7A45", 0xFF7A45], ["#FFC239", 0xFFC239], ["#FFE9C0", 0xFFE9C0], ["#FFFFFF", 0xFFFFFF],
    ["#6BD5FF", 0x6BD5FF], ["#57D6A0", 0x57D6A0], ["#A97BFF", 0xA97BFF], ["#FF6FA5", 0xFF6FA5]
];
var TEMP_MIN = 2500;
var TEMP_MAX = 4800;

// ---------------------------------------------------------------- 状态
function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s) return null;
        if (s.logged_in === false) return s;
        if (s.devices && s.devices.length) return s;
        return null;
    } catch (e) {
        return null;
    }
}

function clone(st) {
    if (!st) return null;
    var out = { logged_in: st.logged_in, login: st.login, error: st.error, devices: [], scenes: [] };
    for (var si = 0; si < (st.scenes || []).length; si++) out.scenes.push(st.scenes[si]);
    for (var i = 0; i < (st.devices || []).length; i++) {
        var d = st.devices[i];
        var values = {};
        for (var k in d.values) {
            if (Object.prototype.hasOwnProperty.call(d.values, k)) values[k] = d.values[k];
        }
        out.devices.push({
            did: d.did, name: d.name, model: d.model, room: d.room,
            kind: d.kind, online: d.online, can: d.can, values: values
        });
    }
    return out;
}

function hasCap(device, name) {
    if (!device.can) return false;
    for (var i = 0; i < device.can.length; i++) {
        if (device.can[i] === name) return true;
    }
    return false;
}

function gangCount(device) {
    if (!device.can) return 1;
    var n = 1;
    for (var i = 0; i < device.can.length; i++) {
        if (device.can[i].indexOf("on_") === 0) n++;
    }
    return n;
}

function isOn(device) {
    return !!(device.values && device.values.on);
}

function clamp(v, lo, hi) {
    if (!(v >= lo)) return lo;
    if (v > hi) return hi;
    return v;
}

function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
}

function brightnessOf(device) {
    return Math.round(clamp(num(device.values && device.values.brightness, 0), 0, 100));
}

function tempOf(device) {
    return Math.round(clamp(num(device.values && device.values.color_temp, 4000), TEMP_MIN, TEMP_MAX));
}

function isGroup(device) {
    return String(device.did).indexOf("group.") === 0;
}

// ---------------------------------------------------------------- 乐观值
function applyPending(st, pending, now) {
    if (!st || !pending) return;
    for (var did in pending) {
        if (!Object.prototype.hasOwnProperty.call(pending, did)) continue;
        var device = null;
        for (var i = 0; i < st.devices.length; i++) {
            if (st.devices[i].did === did) { device = st.devices[i]; break; }
        }
        var entry = pending[did];
        for (var alias in entry) {
            if (!Object.prototype.hasOwnProperty.call(entry, alias)) continue;
            var item = entry[alias];
            if (!device || now - item.t > PENDING_MS) { delete entry[alias]; continue; }
            device.values = device.values || {};
            if (device.values[alias] !== item.v) device.values[alias] = item.v;
            else delete entry[alias];
        }
        if (!Object.keys(entry).length) delete pending[did];
    }
}

function markPending(pending, did, changes, now) {
    var entry = pending[did] || (pending[did] = {});
    for (var alias in changes) {
        if (Object.prototype.hasOwnProperty.call(changes, alias)) entry[alias] = { v: changes[alias], t: now };
    }
}

function currentState(input) {
    var st = clone(parseState(input.source));
    if (!st) {
        var saved = input.storage && input.storage.state;
        st = saved ? clone(saved) : null;
    }
    applyPending(st, (input.storage && input.storage.pending) || {}, Date.now());
    return st;
}

function orderDevices(devices) {
    var ac = [];
    var rest = [];
    for (var i = 0; i < devices.length; i++) {
        var d = devices[i];
        if (!d.can || !d.can.length) continue;
        if (d.kind === "unknown") continue;
        if (d.kind === "ac") ac.push(d);
        else rest.push(d);
    }
    return ac.concat(rest);
}

function tileRank(device) {
    if (hasCap(device, "color_temp")) return 0;
    if (gangCount(device) > 1) return 1;
    if (isGroup(device)) return 2;
    return 3;
}

function pickStrip(devices) {
    for (var i = 0; i < devices.length; i++) {
        var d = devices[i];
        if (!d.online || d.kind !== "light" || isGroup(d)) continue;
        if (hasCap(d, "mode") && hasCap(d, "color")) return d;
    }
    return null;
}

// ---------------------------------------------------------------- 扫码登录
function qrNodes(login, nodes) {
    var rows = login.rows || [];
    var n = login.modules || rows.length;
    if (!n || !rows.length) {
        nodes.push({ text: "正在生成二维码…", at: [WIDTH / 2, 150], size: 13, align: "center", color: "$muted" });
        return;
    }
    var cell = Math.max(3, Math.floor(296 / n));
    var side = cell * n;
    var x0 = Math.round((WIDTH - side) / 2);
    var y0 = 8;
    nodes.push({ rect: [x0 - 7, y0 - 7, side + 14, side + 14], r: 16, fill: "#FFFFFF", shadow: "md" });
    for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        var run = 0;
        for (var c = 0; c <= n; c++) {
            var bit = c < n && row.charAt(c) === "1";
            if (bit) { run++; continue; }
            if (run) {
                nodes.push({ rect: [x0 + (c - run) * cell, y0 + r * cell, run * cell, cell], fill: "#131518" });
                run = 0;
            }
        }
    }
    var label = "用米家 App 扫码登录";
    if (login.state === "scanned") label = "已扫码，请在手机上确认";
    else if (login.state === "error") label = login.note || "二维码已失效";
    nodes.push({ text: label, at: [WIDTH / 2, y0 + side + 28], size: 12, align: "center", color: "$text", max_width: WIDTH - 40 });
    nodes.push({ text: "米家 → 扫一扫", at: [WIDTH / 2, y0 + side + 48], size: 11, align: "center", color: "$dim" });
}

// ---------------------------------------------------------------- 画布
function buildCanvas(st) {
    if (st && st.logged_in === false) {
        var qr = [];
        qrNodes(st.login || {}, qr);
        return { height: VIEW, nodes: qr };
    }
    if (!st) return { height: 48, nodes: [] };

    var nodes = [];
    var y = sceneGrid(st, 0, nodes);
    var devices = orderDevices(st.devices);
    var strip = pickStrip(devices);

    var used = {};
    if (strip) {
        y = stripPanel(strip, y, nodes);
        used[strip.did] = true;
    }
    var ac = null;
    for (var i = 0; i < devices.length; i++) {
        if (devices[i].kind === "ac" && devices[i].online) { ac = devices[i]; break; }
    }
    if (ac) {
        y = acCard(ac, y, nodes);
        used[ac.did] = true;
    }

    var rest = [];
    for (var j = 0; j < devices.length; j++) {
        if (!used[devices[j].did]) rest.push({ device: devices[j], index: j });
    }
    // 台灯排第一位、双控排第二位，两个并排；灯组紧跟其后。
    rest.sort(function (a, b) {
        var ra = tileRank(a.device);
        var rb = tileRank(b.device);
        if (ra !== rb) return ra - rb;
        return a.index - b.index;
    });
    y = tileGrid(rest, y, nodes);

    return {
        height: VIEW,
        nodes: [{
            clip: [0, 0, WIDTH, VIEW],
            scroll: { axis: "y", content: Math.max(VIEW, Math.round(y + 8)) },
            group: nodes
        }]
    };
}

function sceneGrid(st, y, nodes) {
    var scenes = st.scenes || [];
    if (!scenes.length) return y;
    var w = 86;
    var step = 93;
    for (var i = 0; i < scenes.length && i < 8; i++) {
        var scene = scenes[i];
        var x = PAD + (i % 4) * step;
        var top = y + Math.floor(i / 4) * 31;
        nodes.push({
            id: "sc" + i, rect: [x, top, w, 26], r: 13,
            fill: "$card", animate: EASE, hover: { lift: 1 },
            hit: { action: "s_" + scene.id }
        });
        nodes.push({
            text: scene.name || "场景", at: [x + w / 2, top + 17], size: 11,
            align: "center", color: "$muted", max_width: w - 10
        });
    }
    var rows = Math.ceil(Math.min(scenes.length, 8) / 4);
    return y + rows * 26 + (rows - 1) * 5 + 12;
}

// 灯带：亮度、颜色、9 档效果、声光律动与灵敏度，都是灯带真实支持的参数。
function stripPanel(device, y, nodes) {
    var h = 212;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = isOn(device);
    var pct = brightnessOf(device);
    var mode = num(device.values && device.values.mode, -1);
    var rhythm = !!(device.values && device.values.rhythm);
    var sens = num(device.values && device.values.rhythm_sens, 1);
    var color = num(device.values && device.values.color, -1);

    nodes.push({ id: "sp", rect: [x, y, w, h], r: 22, fill: "$card", animate: EASE });
    nodes.push({ text: device.name || "灯带", at: [x + INNER, y + 24], size: 12,
        color: on ? "$text" : "$muted", max_width: 160 });
    powerPill(nodes, "spw", x + w - INNER - 36, y + 12, on, "p1");

    nodes.push({ text: "亮度", at: [x + INNER, y + 44], size: 9, color: "$dim" });
    nodes.push({
        id: "sb", rect: [x + INNER, y + 47, w - INNER * 2, 12], r: 6,
        fill: "#00000000", slide: true, value: clamp(pct / 100, 0, 1),
        hit: { action: "b1" }
    });

    nodes.push({ text: "颜色", at: [x + INNER, y + 76], size: 9, color: "$dim" });
    var cy = y + 95;
    for (var s = 0; s < SWATCHES.length; s++) {
        var cx = x + INNER + 15 + s * 40;
        var picked = color >= 0 && colorDistance(color, SWATCHES[s][1]) < 90;
        nodes.push({ id: "cw" + s, circle: [cx, cy, 15], fill: SWATCHES[s][0],
            stroke: picked ? "$text" : "#00000000", width: picked ? 2 : 0,
            animate: EASE, hover: { lift: 1.5 }, hit: { action: "c" + s } });
    }

    var rowY = y + 120;
    nodes.push({ id: "srh", rect: [x + INNER, rowY, 104, 26], r: 13,
        fill: rhythm ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
        hit: { action: "r1" } });
    nodes.push({ text: "声光律动", at: [x + INNER + 52, rowY + 17], size: 11,
        align: "center", color: rhythm ? "$bg" : "$muted" });

    var sensLabels = ["低", "中", "高"];
    for (var k = 0; k < 3; k++) {
        var sx = x + INNER + 112 + k * 56;
        var act = rhythm && Math.round(sens) === k;
        nodes.push({ id: "qs" + k, rect: [sx, rowY, 50, 26], r: 13,
            fill: act ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
            hit: { action: "q" + (k + 1) } });
        nodes.push({ text: sensLabels[k], at: [sx + 25, rowY + 17], size: 11,
            align: "center", color: act ? "$bg" : (rhythm ? "$muted" : "$dim") });
    }

    for (var m = 0; m < MODES.length; m++) {
        var col = m % 5;
        var row = Math.floor(m / 5);
        var mx = x + INNER + col * 67;
        var my = y + 154 + row * 30;
        var chosen = Math.round(mode) === m;
        nodes.push({ id: "md" + m, rect: [mx, my, 62, 24], r: 12,
            fill: chosen ? "$accent" : "$track", opacity: on ? 1 : 0.6,
            animate: EASE, hover: { lift: 1 }, hit: { action: "m" + m } });
        nodes.push({ text: MODES[m], at: [mx + 31, my + 16], size: 10,
            align: "center", color: chosen ? "$bg" : "$muted", max_width: 58 });
    }
    return y + h + 12;
}

function colorDistance(a, b) {
    var ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
    var br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
    return Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb);
}

function acCard(device, y, nodes) {
    var h = 68;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = isOn(device);
    var temp = num(device.values && device.values.target_temp, 26);
    if (!(temp >= 16)) temp = 26;

    nodes.push({ id: "ac", rect: [x, y, w, h], r: 22, fill: "$card", animate: EASE });
    if (on) {
        nodes.push({ id: "act", rect: [x, y, w, h], r: 22, fill: "$accent", opacity: 0.14, animate: EASE });
    }
    nodes.push({ text: device.name || "空调", at: [x + INNER, y + 22], size: 11, color: "$muted", max_width: 130 });
    nodes.push({ text: Math.round(temp) + "°", at: [x + INNER, y + 52], size: 24, weight: 600,
        color: on ? "$text" : "$dim" });

    circleButton(nodes, "acdn", x + 268, y + 34, "−", "$track", "$text", { action: "k2" });
    circleButton(nodes, "acup", x + 304, y + 34, "＋", "$track", "$text", { action: "k3" });
    powerCircle(nodes, "acpw", x + 344, y + 34, on, { action: "k1" });
    return y + h + 12;
}

function tileGrid(items, y, nodes) {
    var cols = 3;
    var w = 117;
    var gap = 8;
    var h = 50;
    for (var i = 0; i < items.length; i++) {
        var x = PAD + (i % cols) * (w + gap);
        var top = y + Math.floor(i / cols) * (h + 6);
        tile(items[i].device, items[i].index, x, top, w, h, nodes);
    }
    var rows = Math.ceil(items.length / cols);
    if (!rows) return y;
    return y + rows * h + (rows - 1) * 6 + 4;
}

function tile(device, idx, x, y, w, h, nodes) {
    var online = device.online !== false;
    var gangs = gangCount(device);
    var lamp = hasCap(device, "color_temp");
    var anyOn = isOn(device);
    for (var g = 0; g < gangs; g++) {
        if (device.values && device.values[g === 0 ? "on" : "on_" + (g + 1)]) anyOn = true;
    }

    var card = { id: "t" + idx, rect: [x, y, w, h], r: 18, fill: "$card", animate: EASE,
        opacity: online ? 1 : 0.55, hover: { lift: 1.5 } };
    if (online && gangs === 1) card.hit = { action: "t" + idx };
    nodes.push(card);
    if (anyOn && online) {
        nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 18, fill: "$accent", opacity: 0.16, animate: EASE });
    }
    nodes.push({ text: device.name || "设备", at: [x + 12, y + 19], size: 11,
        color: anyOn && online ? "$text" : "$muted", max_width: lamp ? w - 24 : w - 52 });

    if (lamp) {
        // 台灯：一条亮度、一条冷暖，就在卡片里，和双控开关并排。
        nodes.push({
            id: "tb" + idx, rect: [x + 12, y + 22, w - 24, 10], r: 5,
            fill: "#00000000", slide: true, value: clamp(brightnessOf(device) / 100, 0, 1),
            hit: online ? { action: "b2" } : undefined
        });
        nodes.push({
            id: "tt" + idx, rect: [x + 12, y + 36, w - 24, 10], r: 5,
            fill: "#00000000", slide: true,
            value: clamp((tempOf(device) - TEMP_MIN) / (TEMP_MAX - TEMP_MIN), 0, 1),
            hit: online ? { action: "c2" } : undefined
        });
        return;
    }

    if (gangs > 1) {
        var pw = Math.floor((w - 24 - 6 * (gangs - 1)) / gangs);
        for (var k = 0; k < gangs; k++) {
            var alias = k === 0 ? "on" : "on_" + (k + 1);
            var gOn = !!(device.values && device.values[alias]);
            nodes.push({
                id: "g" + idx + k, rect: [x + 12 + k * (pw + 6), y + 26, pw, 14], r: 7,
                fill: gOn && online ? "$accent" : "$track", animate: EASE,
                hit: online ? { action: "g" + idx + (k === 0 ? "a" : "b") } : undefined
            });
        }
        return;
    }

    var sx = x + w - 42;
    var sy = y + 26;
    nodes.push({ id: "sw" + idx, rect: [sx, sy, 30, 16], r: 8,
        fill: anyOn && online ? "$accent" : "$track", animate: EASE });
    nodes.push({ id: "kn" + idx, circle: [anyOn && online ? sx + 22 : sx + 8, sy + 8, 6],
        fill: "$bg", animate: EASE });
}

function powerPill(nodes, id, x, y, on, action) {
    nodes.push({ id: id, rect: [x, y, 36, 20], r: 10,
        fill: on ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
        hit: { action: action } });
    nodes.push({ id: id + "n", circle: [on ? x + 26 : x + 10, y + 10, 7], fill: "$bg", animate: EASE });
}

function circleButton(nodes, id, cx, cy, glyph, fill, color, hit) {
    nodes.push({ id: id, circle: [cx, cy, 13], fill: fill, animate: EASE, hover: { lift: 1 }, hit: hit });
    nodes.push({ text: glyph, at: [cx, cy + 5], size: 14, weight: 500, align: "center", color: color });
}

function powerCircle(nodes, id, cx, cy, on, hit) {
    nodes.push({ id: id, circle: [cx, cy, 13], fill: on ? "$accent" : "$track",
        animate: EASE, hover: { lift: 1 }, hit: hit, glow: on ? true : undefined });
    var color = on ? "$bg" : "$muted";
    nodes.push({ circle: [cx, cy + 1, 4.6], fill: "#00000000", stroke: color, width: 1.5 });
    nodes.push({ line: [cx, cy - 5.4, cx, cy - 0.4], stroke: color, width: 1.5, cap: "round" });
}

function setValue(st, did, alias, value) {
    for (var i = 0; i < st.devices.length; i++) {
        if (st.devices[i].did === did) {
            st.devices[i].values = st.devices[i].values || {};
            st.devices[i].values[alias] = value;
            return;
        }
    }
}

function summary(st) {
    var on = 0;
    var total = 0;
    if (st && st.logged_in === false) {
        return { state: "paused", label: "米家", summary: "等待扫码登录", tags: [] };
    }
    if (st && st.devices) {
        total = st.devices.length;
        for (var i = 0; i < st.devices.length; i++) {
            if (isOn(st.devices[i])) on++;
        }
    }
    return {
        state: on > 0 ? "running" : "paused",
        label: "米家",
        summary: total ? (on + " / " + total + " 台开着") : "等待连接",
        tags: total ? [total + " 台设备"] : []
    };
}

function reply(input, st, extra) {
    var storage = {
        state: st,
        meta: (input.storage && input.storage.meta) || {},
        pending: (input.storage && input.storage.pending) || {}
    };
    if (extra && extra.pending !== undefined) storage.pending = extra.pending;
    var out = { status: summary(st), canvas: buildCanvas(st), storage: storage };
    if (extra && extra.request) out.request = extra.request;
    return out;
}

function refresh(input) {
    return reply(input, currentState(input));
}

function action(input) {
    var act = input.action || {};
    var id = act.id || "";
    var now = Date.now();
    var st = currentState(input);
    var pending = (input.storage && input.storage.pending) || {};
    if (!st) return reply(input, st);
    if (act.lastWrite) return reply(input, st);

    var devices = orderDevices(st.devices);
    var strip = pickStrip(devices);
    var ac = null;
    for (var a = 0; a < devices.length; a++) {
        if (devices[a].kind === "ac" && devices[a].online) { ac = devices[a]; break; }
    }

    function send(device, set, key) {
        return reply(input, st, {
            pending: pending,
            request: { key: key || "control", method: "POST", body: { did: device.did, model: device.model, set: set } }
        });
    }
    function commit(device, changes) {
        for (var key in changes) {
            if (Object.prototype.hasOwnProperty.call(changes, key)) setValue(st, device.did, key, changes[key]);
        }
        markPending(pending, device.did, changes, now);
        return send(device, changes);
    }

    // 场景
    if (id.indexOf("s_") === 0) {
        var sid = id.slice(2);
        var scene = null;
        for (var si = 0; si < (st.scenes || []).length; si++) {
            if (st.scenes[si].id === sid) { scene = st.scenes[si]; break; }
        }
        var changes = (scene && scene.changes) || {};
        for (var did in changes) {
            if (!Object.prototype.hasOwnProperty.call(changes, did)) continue;
            var set = changes[did];
            for (var alias in set) {
                if (!Object.prototype.hasOwnProperty.call(set, alias)) continue;
                setValue(st, did, alias, set[alias]);
            }
            markPending(pending, did, set, now);
        }
        return reply(input, st, {
            pending: pending,
            request: { key: "scene", method: "POST", body: { id: sid } }
        });
    }

    // 灯带
    if (id === "p1" && strip) return commit(strip, { on: !isOn(strip) });
    if (id === "r1" && strip) {
        var beat = !(strip.values && strip.values.rhythm);
        var next = { rhythm: beat };
        if (beat) next.on = true;
        return commit(strip, next);
    }
    if (id.charAt(0) === "q" && id.length === 2 && strip) {
        return commit(strip, { rhythm_sens: parseInt(id.charAt(1), 10) - 1 });
    }
    if (id.charAt(0) === "m" && strip) {
        var mode = parseInt(id.slice(1), 10);
        if (!(mode >= 0 && mode < MODES.length)) return reply(input, st);
        return commit(strip, { mode: mode, on: true });
    }
    if (id.charAt(0) === "c" && id.length === 2 && strip) {
        var sw = parseInt(id.charAt(1), 10);
        if (!(sw >= 0 && sw < SWATCHES.length)) return reply(input, st);
        return commit(strip, { color: SWATCHES[sw][1], on: true });
    }

    // 空调
    if (id === "k1" && ac) return commit(ac, { on: !isOn(ac) });
    if ((id === "k2" || id === "k3") && ac) {
        var t = num(ac.values && ac.values.target_temp, 26);
        if (!(t >= 16)) t = 26;
        t = Math.round(clamp(Math.round(t) + (id === "k3" ? 1 : -1), 16, 30));
        return commit(ac, { target_temp: t });
    }

    // 滑块：b1 灯带亮度、b2 台灯亮度、c2 台灯冷暖
    if (id.charAt(0) === "b" || (id.charAt(0) === "c" && id.indexOf("@") > 0)) {
        var at = id.indexOf("@");
        if (at < 0) return reply(input, st);
        var tv = parseFloat(id.slice(at + 1));
        if (!(tv >= 0 && tv <= 1)) return reply(input, st);
        var slot = id.slice(0, at);
        var device = null;
        var change = {};
        if (slot === "b1" && strip) {
            device = strip;
            change = { brightness: Math.max(1, Math.round(tv * 100)), on: tv > 0.02 };
        } else if (slot === "b2") {
            for (var bi = 0; bi < devices.length; bi++) {
                if (hasCap(devices[bi], "color_temp")) { device = devices[bi]; break; }
            }
            change = { brightness: Math.max(1, Math.round(tv * 100)), on: tv > 0.02 };
        } else if (slot === "c2") {
            for (var ci = 0; ci < devices.length; ci++) {
                if (hasCap(devices[ci], "color_temp")) { device = devices[ci]; break; }
            }
            change = { color_temp: Math.round(TEMP_MIN + tv * (TEMP_MAX - TEMP_MIN)) };
        }
        if (!device) return reply(input, st);
        for (var key2 in change) {
            if (Object.prototype.hasOwnProperty.call(change, key2)) setValue(st, device.did, key2, change[key2]);
        }
        markPending(pending, device.did, change, now);
        var meta = (input.storage && input.storage.meta) || {};
        var res = reply(input, st, { pending: pending });
        res.storage.meta = meta;
        if (!(meta[slot] && now - meta[slot] < SLIDE_MS)) {
            meta[slot] = now;
            res.request = { key: "control", method: "POST",
                body: { did: device.did, model: device.model, set: change } };
        }
        return res;
    }

    // 通用开关 / 双控
    if (id.charAt(0) === "g") {
        var lane = id.slice(-1);
        var gi = parseInt(id.slice(1, -1), 10);
        var gdev = devices[gi];
        if (!gdev) return reply(input, st);
        var gAlias = lane === "a" ? "on" : "on_2";
        var gSet = {};
        gSet[gAlias] = !(gdev.values && gdev.values[gAlias]);
        return commit(gdev, gSet);
    }
    if (id.charAt(0) === "t") {
        var dev = devices[parseInt(id.slice(1), 10)];
        if (!dev) return reply(input, st);
        return commit(dev, { on: !isOn(dev) });
    }

    return reply(input, st);
}