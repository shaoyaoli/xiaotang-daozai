// 岛仔「米家」插件 · 主入口
// 本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var VIEW = 356;
var PAD = 10;
var INNER = 18;
var SLIDE_MS = 240;
var PENDING_MS = 5000;
var SCENE_GLOW_MS = 2400;
var EASE = { ms: 220, ease: "spring" };

// ---------------------------------------------------------------- 状态解析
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
    var out = { logged_in: st.logged_in, login: st.login, error: st.error,
                rhythm: (st.rhythm || []).slice(0), devices: [], scenes: [] };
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

function brightnessOf(device) {
    return Math.round(clamp(Number(device.values && device.values.brightness) || 0, 0, 100));
}

function tempOf(device) {
    return Math.round(clamp(Number(device.values && device.values.color_temp) || 4000, 2500, 4800));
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

// 灯带、台灯各自单独一块，其余按开关处理。
function pickPanels(devices) {
    var strip = null;
    var lamp = null;
    for (var i = 0; i < devices.length; i++) {
        var d = devices[i];
        if (!d.online) continue;
        if (!lamp && hasCap(d, "color_temp")) lamp = d;
        if (!strip && d.kind === "light" && hasCap(d, "brightness") && !isGroup(d)
            && String(d.model).indexOf("strip") >= 0) strip = d;
    }
    if (!strip) {
        for (var j = 0; j < devices.length; j++) {
            var s = devices[j];
            if (s.online && s.kind === "light" && hasCap(s, "brightness") && !isGroup(s)
                && String(s.name).indexOf("灯带") >= 0) { strip = s; break; }
        }
    }
    if (lamp && strip && lamp.did === strip.did) lamp = null;
    return { strip: strip, lamp: lamp };
}

function rhythmOf(st, device) {
    if (!st || !device) return false;
    for (var i = 0; i < (st.rhythm || []).length; i++) {
        if (st.rhythm[i] === device.did) return true;
    }
    return false;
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
function buildCanvas(st, storage) {
    if (st && st.logged_in === false) {
        var qr = [];
        qrNodes(st.login || {}, qr);
        return { height: VIEW, nodes: qr };
    }
    if (!st) return { height: 48, nodes: [] };

    var nodes = [];
    var y = 0;
    y = sceneGrid(st, y, nodes, storage);
    var devices = orderDevices(st.devices);
    var panels = pickPanels(devices);

    var used = {};
    if (panels.strip) {
        y = stripPanel(panels.strip, st, y, nodes);
        used[panels.strip.did] = true;
    }
    var ac = null;
    for (var i = 0; i < devices.length; i++) {
        if (devices[i].kind === "ac" && devices[i].online) { ac = devices[i]; break; }
    }
    if (ac) {
        y = acCard(ac, y, nodes);
        used[ac.did] = true;
    }
    if (panels.lamp) {
        y = lampPanel(panels.lamp, y, nodes);
        used[panels.lamp.did] = true;
    }

    var rest = [];
    for (var j = 0; j < devices.length; j++) {
        if (!used[devices[j].did]) rest.push({ device: devices[j], index: j });
    }
    y = tileGrid(rest, y, nodes);

    return {
        height: VIEW,
        nodes: [{
            clip: [0, 0, WIDTH, VIEW],
            scroll: { axis: "y", content: Math.max(VIEW, Math.round(y + 10)) },
            group: nodes
        }]
    };
}

function sceneGrid(st, y, nodes, storage) {
    var scenes = st.scenes || [];
    if (!scenes.length) return y;
    var last = (storage && storage.lastScene) || null;
    var now = Date.now();
    var w = 86;
    var step = 93;
    for (var i = 0; i < scenes.length && i < 8; i++) {
        var scene = scenes[i];
        var x = PAD + (i % 4) * step;
        var top = y + Math.floor(i / 4) * 31;
        var lit = last && last.id === scene.id && (now - last.t < SCENE_GLOW_MS);
        nodes.push({
            id: "sc" + i, rect: [x, top, w, 26], r: 13,
            fill: lit ? "$accent" : "$card", glow: lit ? true : undefined,
            animate: EASE, hover: { lift: 1 },
            hit: { action: "s_" + scene.id }
        });
        nodes.push({
            text: scene.name || "场景", at: [x + w / 2, top + 17], size: 11,
            align: "center", color: lit ? "$bg" : "$muted", max_width: w - 10
        });
    }
    var rows = Math.ceil(Math.min(scenes.length, 8) / 4);
    return y + rows * 26 + (rows - 1) * 5 + 10;
}

// 灯带：一块独立面板，亮度、律动、档位都在这里。
function stripPanel(device, st, y, nodes) {
    var h = 100;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = isOn(device);
    var pct = brightnessOf(device);
    var beat = rhythmOf(st, device);

    nodes.push({ id: "sp", rect: [x, y, w, h], r: 20, fill: "$card", animate: EASE });
    if (on || beat) {
        nodes.push({ id: "spt", rect: [x, y, w, h], r: 20, fill: "$accent",
            opacity: 0.16, animate: EASE, glow: beat ? true : undefined });
    }
    nodes.push({ text: device.name || "灯带", at: [x + INNER, y + 24], size: 12,
        color: on || beat ? "$text" : "$muted", max_width: 150 });
    powerPill(nodes, "spw", x + w - INNER - 34, y + 12, on || beat, "p1");

    nodes.push({
        id: "sb", rect: [x + INNER, y + 34, w - INNER * 2, 14], r: 7,
        fill: "#00000000", slide: true, value: clamp(pct / 100, 0, 1),
        hit: { action: "b1" }
    });

    var chipY = y + 62;
    var chipH = 26;
    nodes.push({
        id: "srhythm", rect: [x + INNER, chipY, 92, chipH], r: 13,
        fill: beat ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
        hit: { action: "r1" }
    });
    nodes.push({ text: "圣光律动", at: [x + INNER + 46, chipY + 17], size: 11,
        align: "center", color: beat ? "$bg" : "$muted" });

    var levels = [["弱", 30], ["中", 60], ["强", 100]];
    for (var i = 0; i < levels.length; i++) {
        var lx = x + INNER + 92 + 8 + i * 62;
        var active = !beat && on && Math.abs(pct - levels[i][1]) < 12;
        nodes.push({
            id: "sl" + i, rect: [lx, chipY, 56, chipH], r: 13,
            fill: active ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
            hit: { action: "a" + (i + 1) }
        });
        nodes.push({ text: levels[i][0], at: [lx + 28, chipY + 17], size: 11,
            align: "center", color: active ? "$bg" : "$muted" });
    }
    return y + h + 8;
}

function acCard(device, y, nodes) {
    var h = 68;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = isOn(device);
    var temp = Number(device.values && device.values.target_temp);
    if (!(temp >= 16)) temp = 26;

    nodes.push({ id: "ac", rect: [x, y, w, h], r: 20, fill: "$card", animate: EASE });
    if (on) {
        nodes.push({ id: "act", rect: [x, y, w, h], r: 20, fill: "$accent", opacity: 0.14, animate: EASE });
    }
    nodes.push({ text: device.name || "空调", at: [x + INNER, y + 22], size: 11, color: "$muted", max_width: 130 });
    nodes.push({ text: Math.round(temp) + "°", at: [x + INNER, y + 52], size: 24, weight: 600,
        color: on ? "$text" : "$dim" });

    // 三颗圆钮：减、加、电源。
    circleButton(nodes, "acdn", x + 268, y + 34, "−", "$track", "$text", { action: "k2" });
    circleButton(nodes, "acup", x + 304, y + 34, "＋", "$track", "$text", { action: "k3" });
    powerCircle(nodes, "acpw", x + 344, y + 34, on, { action: "k1" });
    return y + h + 8;
}

// 台灯：亮度 + 冷暖两条滑块。
function lampPanel(device, y, nodes) {
    var h = 96;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = isOn(device);
    var pct = brightnessOf(device);
    var k = (tempOf(device) - 2500) / 2300;

    nodes.push({ id: "lp", rect: [x, y, w, h], r: 20, fill: "$card", animate: EASE });
    if (on) {
        nodes.push({ id: "lpt", rect: [x, y, w, h], r: 20, fill: "$accent", opacity: 0.16, animate: EASE });
    }
    nodes.push({ text: device.name || "台灯", at: [x + INNER, y + 24], size: 12,
        color: on ? "$text" : "$muted", max_width: 150 });
    powerPill(nodes, "lpw", x + w - INNER - 34, y + 12, on, "p2");

    nodes.push({ text: "亮度", at: [x + INNER, y + 44], size: 10, color: "$dim" });
    nodes.push({
        id: "lb", rect: [x + INNER, y + 47, w - INNER * 2, 12], r: 6,
        fill: "#00000000", slide: true, value: clamp(pct / 100, 0, 1),
        hit: { action: "b2" }
    });
    nodes.push({ text: "冷暖", at: [x + INNER, y + 76], size: 10, color: "$dim" });
    nodes.push({
        id: "lt", rect: [x + INNER, y + 79, w - INNER * 2, 12], r: 6,
        fill: "#00000000", slide: true, value: clamp(k, 0, 1),
        hit: { action: "c2" }
    });
    return y + h + 8;
}

function tileGrid(items, y, nodes) {
    var cols = 3;
    var w = 117;
    var gap = 8;
    var h = 38;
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
    var anyOn = isOn(device);
    for (var g = 0; g < gangs; g++) {
        if (device.values && device.values[g === 0 ? "on" : "on_" + (g + 1)]) anyOn = true;
    }

    if (gangs > 1) {
        nodes.push({ id: "t" + idx, rect: [x, y, w, h], r: 16, fill: "$card", animate: EASE,
            opacity: online ? 1 : 0.55 });
        if (anyOn && online) {
            nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 16, fill: "$accent", opacity: 0.16, animate: EASE });
        }
        nodes.push({ text: device.name || "开关", at: [x + 12, y + 16], size: 11,
            color: anyOn ? "$text" : "$muted", max_width: w - 24 });
        var pw = Math.floor((w - 24 - 6 * (gangs - 1)) / gangs);
        for (var k = 0; k < gangs; k++) {
            var alias = k === 0 ? "on" : "on_" + (k + 1);
            var gOn = !!(device.values && device.values[alias]);
            nodes.push({
                id: "g" + idx + k, rect: [x + 12 + k * (pw + 6), y + 21, pw, 11], r: 5.5,
                fill: gOn && online ? "$accent" : "$track", animate: EASE,
                hit: online ? { action: "g" + idx + (k === 0 ? "a" : "b") } : undefined
            });
        }
        return;
    }

    var hit = online ? { action: "t" + idx } : undefined;
    nodes.push({ id: "t" + idx, rect: [x, y, w, h], r: 16, fill: "$card", animate: EASE,
        opacity: online ? 1 : 0.55, hover: { lift: 1.5 }, hit: hit });
    if (anyOn && online) {
        nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 16, fill: "$accent", opacity: 0.16, animate: EASE });
    }
    nodes.push({ text: device.name || "设备", at: [x + 12, y + 23], size: 11,
        color: anyOn && online ? "$text" : "$muted", max_width: w - 56 });

    var sx = x + w - 44;
    var sy = y + 11;
    nodes.push({ id: "s" + idx, rect: [sx, sy, 30, 16], r: 8,
        fill: anyOn && online ? "$accent" : "$track", animate: EASE });
    nodes.push({ id: "n" + idx, circle: [anyOn && online ? sx + 22 : sx + 8, sy + 8, 6],
        fill: "$bg", animate: EASE });
}

function powerPill(nodes, id, x, y, on, action) {
    nodes.push({ id: id, rect: [x, y, 34, 20], r: 10,
        fill: on ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
        hit: { action: action } });
    nodes.push({ id: id + "n", circle: [on ? x + 24 : x + 10, y + 10, 7], fill: "$bg", animate: EASE });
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
        pending: (input.storage && input.storage.pending) || {},
        lastScene: input.storage && input.storage.lastScene
    };
    if (extra) {
        if (extra.pending !== undefined) storage.pending = extra.pending;
        if (extra.lastScene !== undefined) storage.lastScene = extra.lastScene;
    }
    var out = { status: summary(st), canvas: buildCanvas(st, storage), storage: storage };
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
    var panels = pickPanels(devices);
    var ac = null;
    for (var a = 0; a < devices.length; a++) {
        if (devices[a].kind === "ac" && devices[a].online) { ac = devices[a]; break; }
    }

    function send(device, set, key) {
        return reply(input, st, {
            pending: pending,
            request: { key: key, method: "POST", body: { did: device.did, model: device.model, set: set } }
        });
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
            lastScene: { id: sid, t: now },
            request: { key: "scene", method: "POST", body: { id: sid } }
        });
    }

    // 灯带 / 台灯
    if (id === "p1" && panels.strip) {
        var sOn = !isOn(panels.strip);
        setValue(st, panels.strip.did, "on", sOn);
        markPending(pending, panels.strip.did, { on: sOn }, now);
        return send(panels.strip, { on: sOn }, "control");
    }
    if (id === "p2" && panels.lamp) {
        var lOn = !isOn(panels.lamp);
        setValue(st, panels.lamp.did, "on", lOn);
        markPending(pending, panels.lamp.did, { on: lOn }, now);
        return send(panels.lamp, { on: lOn }, "control");
    }
    if (id === "r1" && panels.strip) {
        var beat = !rhythmOf(st, panels.strip);
        var arr = [];
        for (var ri = 0; ri < (st.rhythm || []).length; ri++) {
            if (st.rhythm[ri] !== panels.strip.did) arr.push(st.rhythm[ri]);
        }
        if (beat) arr.push(panels.strip.did);
        st.rhythm = arr;
        if (beat) {
            setValue(st, panels.strip.did, "on", true);
            markPending(pending, panels.strip.did, { on: true }, now);
        }
        var out = reply(input, st, { pending: pending });
        out.request = { key: "rhythm", method: "POST", body: {
            did: panels.strip.did, model: panels.strip.model,
            on: beat, base: brightnessOf(panels.strip)
        } };
        return out;
    }
    if (id === "a1" || id === "a2" || id === "a3") {
        var lv = id === "a1" ? 30 : (id === "a2" ? 60 : 100);
        if (!panels.strip) return reply(input, st);
        setValue(st, panels.strip.did, "brightness", lv);
        setValue(st, panels.strip.did, "on", true);
        markPending(pending, panels.strip.did, { brightness: lv, on: true }, now);
        return send(panels.strip, { on: true, brightness: lv }, "control");
    }

    // 空调
    if (id === "k1" && ac) {
        var acOn = !isOn(ac);
        setValue(st, ac.did, "on", acOn);
        markPending(pending, ac.did, { on: acOn }, now);
        return send(ac, { on: acOn }, "control");
    }
    if ((id === "k2" || id === "k3") && ac) {
        var t = Number(ac.values && ac.values.target_temp);
        if (!(t >= 16)) t = 26;
        t = Math.round(t) + (id === "k3" ? 1 : -1);
        t = Math.round(clamp(t, 16, 30));
        setValue(st, ac.did, "target_temp", t);
        markPending(pending, ac.did, { target_temp: t }, now);
        return send(ac, { target_temp: t }, "control");
    }

    // 滑块：b1 灯带亮度、b2 台灯亮度、c2 台灯冷暖
    if (id.charAt(0) === "b" || id.charAt(0) === "c") {
        var at = id.indexOf("@");
        if (at < 0) return reply(input, st);
        var t0 = parseFloat(id.slice(at + 1));
        if (!(t0 >= 0 && t0 <= 1)) return reply(input, st);
        var device = null;
        var change = {};
        if (id.charAt(0) === "b" && id.charAt(1) === "1" && panels.strip) {
            device = panels.strip;
            change = { brightness: Math.max(1, Math.round(t0 * 100)), on: t0 > 0.02 };
        } else if (id.charAt(0) === "b" && id.charAt(1) === "2" && panels.lamp) {
            device = panels.lamp;
            change = { brightness: Math.max(1, Math.round(t0 * 100)), on: t0 > 0.02 };
        } else if (id.charAt(0) === "c" && id.charAt(1) === "2" && panels.lamp) {
            device = panels.lamp;
            change = { color_temp: Math.round(2500 + t0 * 2300) };
        }
        if (!device) return reply(input, st);
        for (var key in change) {
            if (Object.prototype.hasOwnProperty.call(change, key)) setValue(st, device.did, key, change[key]);
        }
        markPending(pending, device.did, change, now);
        var meta = (input.storage && input.storage.meta) || {};
        var slot = id.split("@")[0];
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
    var i = parseInt(id.slice(1), 10);
    if (id.charAt(0) === "g") {
        var lane = id.slice(-1);
        var gi = parseInt(id.slice(1, -1), 10);
        var gdev = devices[gi];
        if (!gdev) return reply(input, st);
        var gAlias = lane === "a" ? "on" : "on_2";
        var gNext = !(gdev.values && gdev.values[gAlias]);
        var gSet = {};
        gSet[gAlias] = gNext;
        setValue(st, gdev.did, gAlias, gNext);
        markPending(pending, gdev.did, gSet, now);
        return send(gdev, gSet, "control");
    }
    if (id.charAt(0) === "t") {
        var dev = devices[i];
        if (!dev) return reply(input, st);
        var next = !isOn(dev);
        setValue(st, dev.did, "on", next);
        markPending(pending, dev.did, { on: next }, now);
        return send(dev, { on: next }, "control");
    }

    return reply(input, st);
}