// 岛仔「米家」插件 · 主入口
// 本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var VIEW = 356;
var PAD = 10;
var INNER = 18;
var CELL = 117;
var GAP = 8;
// 卡片高度按 MiHomeHub 的手感放大：整卡都是按钮，手指落上去就算点中。
var TILE_H = 74;
var LAMP_H = 110;
var GROUP_H = 96;
var EASE = { ms: 200, ease: "spring" };
// 呼吸按钮的填充：250ms 刷新一次，用 240ms 线性插值把两次刷新之间接上，肉眼看到的是连续移动。
var GLIDE = { ms: 240, ease: "linear" };
var SLIDE_MS = 240;
var PENDING_MS = 5000;
var FLASH_MS = 2600;

// 灯带 9 档动态效果（0 为常亮），名称取自官方效果表。
var MODES = ["常亮", "彩虹", "极光", "波浪", "光谱", "篝火", "流星", "循环", "积木块"];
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

function copyHeater(h) {
    if (!h) return null;
    var out = {};
    for (var k in h) {
        if (Object.prototype.hasOwnProperty.call(h, k)) out[k] = h[k];
    }
    return out;
}

function clone(st) {
    if (!st) return null;
    var out = { logged_in: st.logged_in, login: st.login, error: st.error, devices: [], scenes: [],
        audio: st.audio || { on: false, did: "" }, heater: copyHeater(st.heater) };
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

// 桥里「音频呼吸」当前挂在哪个设备上，由 /state 的 audio 字段带过来。
var AUDIO_STATE = { on: false, did: "", level: 0, smooth: 0 };

function audioTargetOf(device) {
    return !!AUDIO_STATE.on && AUDIO_STATE.did === device.did;
}

// 动作每次都是新的求值环境，模块级 AUDIO_STATE 还是初始值，
// 所以点击判定必须从当前 st 里读，不能用全局变量。
function audioOnFor(st, device) {
    var a = (st && st.audio) || { on: false, did: "" };
    return !!a.on && a.did === device.did;
}

// 点击「呼吸」后宿主会立刻用旧快照重绘，桥那边要等下一次 /state 才跟得上。
// 所以把刚点下的状态记在 meta 里顶住，直到快照追平或超时。
var AUDIO_INTENT_MS = 9000;

function applyAudioIntent(st, storage, now) {
    if (!st) return;
    var meta = (storage && storage.meta) || {};
    var src = st.audio || { on: false, did: "" };
    var intent = meta.audio;
    if (!intent) return;
    var same = !!intent.on === !!src.on && (intent.did || "") === (src.did || "");
    if (same || now - intent.t > AUDIO_INTENT_MS) {
        delete meta.audio;
        return;
    }
    st.audio = { on: !!intent.on, did: intent.did || "", level: src.level, smooth: src.smooth };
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
    applyAudioIntent(st, input.storage, Date.now());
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
function buildCanvas(st, meta, now) {
    if (st && st.logged_in === false) {
        var qr = [];
        qrNodes(st.login || {}, qr);
        return { height: VIEW, nodes: qr };
    }
    if (!st) return { height: 48, nodes: [] };

    var nodes = [];
    var y = sceneGrid(st, meta, now, 0, nodes);
    var devices = orderDevices(st.devices);
    var strip = pickStrip(devices);
    AUDIO_STATE = st.audio || { on: false, did: "" };

    var used = {};
    if (strip) used[strip.did] = true;

    // 首屏先给设备和状态（MiHomeHub 的顺序：房间里的设备在最上面），灯带细节卡放最后。
    var heater = st.heater && st.heater.online && st.heater.target_temperature !== null &&
        st.heater.target_temperature !== undefined ? st.heater : null;
    if (heater) y = heaterCard(heater, y, nodes);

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
    // 不再按开关状态重排：卡片位置一变，手指就点到别的设备上，手感是“点错、点不动”。
    y = deviceArea(rest, y, nodes);

    if (strip) y = stripPanel(strip, y, nodes);

    return {
        height: VIEW,
        nodes: [{
            clip: [0, 0, WIDTH, VIEW],
            scroll: { axis: "y", content: Math.max(VIEW, Math.round(y + 8)) },
            group: nodes
        }]
    };
}

function sceneGrid(st, meta, now, y, nodes) {
    var scenes = st.scenes || [];
    if (!scenes.length) return y;
    var w = 86;
    var step = 93;
    var chipH = 30;
    var flash = meta && meta.scene;
    var live = flash && now - flash.t < FLASH_MS;
    for (var i = 0; i < scenes.length && i < 8; i++) {
        var scene = scenes[i];
        var x = PAD + (i % 4) * step;
        var top = y + Math.floor(i / 4) * 35;
        var hitNow = !!live && flash.id === scene.id;
        nodes.push({
            id: "sc" + i, rect: [x, top, w, chipH], r: 15,
            fill: hitNow ? "$accent" : "$card", animate: { ms: 180, ease: "spring" },
            glow: hitNow ? true : undefined, hover: { lift: 1 },
            hit: { action: "s_" + scene.id }
        });
        nodes.push({
            text: scene.name || "场景", at: [x + w / 2, top + 20], size: 11,
            align: "center", weight: hitNow ? 600 : 400,
            color: hitNow ? "$bg" : "$muted", max_width: w - 10
        });
    }
    var rows = Math.ceil(Math.min(scenes.length, 8) / 4);
    return y + rows * chipH + (rows - 1) * 5 + 12;
}

// 灯带：亮度、颜色、9 档效果、声光律动与灵敏度，全部是灯带真实支持的参数。
function stripPanel(device, y, nodes) {
    var h = 214;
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
        color: on ? "$text" : "$muted", max_width: 150 });
    nodes.push({ text: pct + "%", at: [x + w - INNER - 48, y + 24], size: 10,
        align: "right", color: "$dim" });
    powerPill(nodes, "spw", x + w - INNER - 36, y + 12, on, "p1");

    nodes.push({
        id: "sb", rect: [x + INNER, y + 38, w - INNER * 2, 20], r: 10,
        fill: "#00000000", slide: true, value: clamp(pct / 100, 0, 1),
        hit: { action: "b1" }
    });

    nodes.push({ text: "颜色", at: [x + INNER, y + 78], size: 9, color: "$dim" });
    var cy = y + 98;
    for (var s = 0; s < SWATCHES.length; s++) {
        var cx = x + INNER + 15 + s * 40;
        var picked = color >= 0 && colorDistance(color, SWATCHES[s][1]) < 90;
        nodes.push({ id: "cw" + s, circle: [cx, cy, 15], fill: SWATCHES[s][0],
            stroke: picked ? "$text" : "#00000000", width: picked ? 2.5 : 0,
            animate: EASE, hover: { lift: 1.5 }, hit: { action: "c" + s } });
    }

    var rowY = y + 122;
    nodes.push({ id: "srh", rect: [x + INNER, rowY, 104, 28], r: 14,
        fill: rhythm ? "$accent" : "$track", animate: EASE,
        glow: rhythm ? true : undefined, hover: { lift: 1 }, hit: { action: "r1" } });
    nodes.push({ text: "声光律动", at: [x + INNER + 52, rowY + 18], size: 11,
        weight: rhythm ? 600 : 400, align: "center", color: rhythm ? "$bg" : "$muted" });

    var sensLabels = ["低", "中", "高"];
    for (var k = 0; k < 3; k++) {
        var sx = x + INNER + 112 + k * 56;
        var act = rhythm && Math.round(sens) === k;
        nodes.push({ id: "qs" + k, rect: [sx, rowY, 50, 28], r: 14,
            fill: act ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
            hit: { action: "q" + (k + 1) } });
        nodes.push({ text: sensLabels[k], at: [sx + 25, rowY + 18], size: 11,
            align: "center", color: act ? "$bg" : (rhythm ? "$muted" : "$dim") });
    }

    for (var m = 0; m < MODES.length; m++) {
        var col = m % 5;
        var row = Math.floor(m / 5);
        var mx = x + INNER + col * 67;
        var my = y + 158 + row * 30;
        var chosen = Math.round(mode) === m;
        nodes.push({ id: "md" + m, rect: [mx, my, 62, 24], r: 12,
            fill: chosen ? "$accent" : "$track", opacity: on ? 1 : 0.6,
            animate: EASE, hover: { lift: 1 }, hit: { action: "m" + m } });
        nodes.push({ text: MODES[m], at: [mx + 31, my + 16], size: 10,
            weight: chosen ? 600 : 400, align: "center",
            color: chosen ? "$bg" : "$muted", max_width: 58 });
    }
    return y + h + 12;
}

function colorDistance(a, b) {
    var ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
    var br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
    return Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb);
}

function acCard(device, y, nodes) {
    var h = TILE_H;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = isOn(device);
    var temp = num(device.values && device.values.target_temp, 26);
    if (!(temp >= 16)) temp = 26;

    nodes.push({ id: "ac", rect: [x, y, w, h], r: 22, fill: "$card", animate: EASE });
    if (on) nodes.push({ id: "act", rect: [x, y, w, h], r: 22, fill: "$accent", opacity: 0.14, animate: EASE });
    nodes.push({ text: device.name || "空调", at: [x + INNER, y + 24], size: 12, color: "$muted", max_width: 120 });
    nodes.push({ text: on ? "开着" : "关着", at: [x + INNER + 58, y + 24], size: 10, color: "$dim" });
    nodes.push({ text: Math.round(temp) + "°", at: [x + INNER, y + 58], size: 26, weight: 600,
        color: on ? "$text" : "$dim" });

    wideButton(nodes, "acdn", x + 183, y + 20, "−", { action: "k2" });
    wideButton(nodes, "acup", x + 235, y + 20, "＋", { action: "k3" });
    powerCircle(nodes, "acpw", x + 313, y + 37, on, { action: "k1" });
    return y + h + 12;
}

// 热水器（美的，走局域网 6444）：目标水温可加减，右侧开关机。
function heaterCard(h, y, nodes) {
    var hgt = TILE_H;
    var x = PAD;
    var w = WIDTH - PAD * 2;
    var on = !!h.power;
    var target = num(h.target_temperature, 45);
    var nowTemp = h.current_temperature;

    nodes.push({ id: "ht", rect: [x, y, w, hgt], r: 22, fill: "$card", animate: EASE });
    if (on) nodes.push({ id: "hgl", rect: [x, y, w, hgt], r: 22, fill: "$accent", opacity: 0.14, animate: EASE });
    nodes.push({ text: h.name || "热水器", at: [x + INNER, y + 24], size: 12, color: "$muted", max_width: 120 });
    nodes.push({ text: Math.round(target) + "°", at: [x + INNER, y + 58], size: 26, weight: 600,
        color: on ? "$text" : "$dim" });

    var note = nowTemp === null || nowTemp === undefined ? "" : "现 " + Math.round(nowTemp) + "°";
    if (h.heating) note += (note ? " · " : "") + "加热中";
    else if (h.keep_warm) note += (note ? " · " : "") + "保温";
    if (note) {
        nodes.push({ text: note, at: [x + INNER + 52, y + 58], size: 10,
            color: h.heating ? "$text" : "$muted", max_width: 96 });
    }

    wideButton(nodes, "hdn", x + 183, y + 20, "−", { action: "hdn" });
    wideButton(nodes, "hup", x + 235, y + 20, "＋", { action: "hup" });
    powerCircle(nodes, "hpw", x + 313, y + 37, on, { action: "hp" });
    return y + hgt + 12;
}

// 设备区：MiHomeHub 那样的固定栅格——位置只由设备本身决定，开关状态变化不挪位。
function deviceArea(items, y, nodes) {
    var lamp = null;
    var gang = null;
    var group = null;
    var singles = [];
    for (var i = 0; i < items.length; i++) {
        var d = items[i].device;
        if (!lamp && hasCap(d, "color_temp")) { lamp = items[i]; continue; }
        if (!gang && gangCount(d) > 1) { gang = items[i]; continue; }
        if (!group && isGroup(d)) { group = items[i]; continue; }
        singles.push(items[i]);
    }

    var rowWidth = WIDTH - PAD * 2;

    // 先排好这一屏有哪些卡、各占几格，再按行切分：同一行的卡统一取该行最高的高度，
    // 这样台灯/双控、灯组/氛围灯 四张卡的上下边是齐的，不会一眼看上去是错位的。
    var cells = [];
    if (lamp) cells.push({ cells: 2, h: LAMP_H, kind: "lamp", item: lamp });
    if (gang) cells.push({ cells: 1, h: TILE_H, kind: "gang", item: gang });
    if (group) cells.push({ cells: 2, h: GROUP_H, kind: "group", item: group });
    for (var s = 0; s < singles.length; s++) {
        cells.push({ cells: 1, h: TILE_H, kind: "tile", item: singles[s] });
    }

    var rows = [];
    var row = [];
    var used = 0;
    for (var c0 = 0; c0 < cells.length; c0++) {
        var cw0 = cells[c0].cells === 2 ? CELL * 2 + GAP : CELL;
        if (used > 0 && used + cw0 > rowWidth + 0.5) { rows.push(row); row = []; used = 0; }
        row.push(cells[c0]);
        used += cw0 + GAP;
    }
    if (row.length) rows.push(row);

    for (var r = 0; r < rows.length; r++) {
        var line = rows[r];
        var hh = 0;
        for (var k = 0; k < line.length; k++) if (line[k].h > hh) hh = line[k].h;
        var cx = PAD;
        for (var k2 = 0; k2 < line.length; k2++) {
            var c = line[k2];
            var cw = c.cells === 2 ? CELL * 2 + GAP : CELL;
            if (c.kind === "lamp") lampCard(c.item.device, c.item.index, cx, y, cw, hh, nodes);
            else if (c.kind === "gang") gangCard(c.item.device, c.item.index, cx, y, cw, hh, nodes);
            else if (c.kind === "group") groupCard(c.item.device, c.item.index, cx, y, cw, hh, nodes);
            else tile(c.item.device, c.item.index, cx, y, cw, hh, nodes);
            cx += cw + GAP;
        }
        y += hh + GAP;
    }
    return y;
}

// 灯组：整组开关、整组亮度，再加一个「呼吸」——电脑正在放的音乐有多响，亮度就跟着起伏。
function groupCard(device, idx, x, y, w, h, nodes) {
    var online = device.online !== false;
    var on = isOn(device);
    var pct = brightnessOf(device);
    var audio = audioTargetOf(device);

    nodes.push({ id: "t" + idx, rect: [x, y, w, h], r: 18, fill: "$card", animate: EASE,
        opacity: online ? 1 : 0.55, hover: { lift: 1.5 }, hit: { action: "gp" + idx } });
    if (on && online) nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 18, fill: "$accent", opacity: 0.14, animate: EASE });
    nodes.push({ text: device.name || "灯组", at: [x + 16, y + 25], size: 12, weight: 500,
        color: on && online ? "$text" : "$muted", max_width: w - 100 });
    nodes.push({ text: pct + "%", at: [x + w - 68, y + 25], size: 10, align: "right", color: "$dim" });

    nodes.push({ id: "gpw" + idx, rect: [x + w - 60, y + 12, 44, 22], r: 11,
        fill: on && online ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
        hit: { action: "gp" + idx } });
    nodes.push({ id: "gpn" + idx, circle: [on && online ? x + w - 27 : x + w - 49, y + 23, 8],
        fill: "$bg", animate: EASE });

    var railX = x + 16;
    var railW = w - 32;
    nodes.push({
        id: "lb" + idx, rect: [railX, y + 38, railW, 22], r: 11,
        fill: "#00000000", slide: true, value: clamp(pct / 100, 0, 1),
        hit: { action: "lb" + idx }
    });

    // 「呼吸」按条：底色当轨道，上面一层（abf）从左往右长，长度就是灯此刻的亮度。
    // 呼吸开着时按桥的同一套算法（灵敏度、噪声门、最暗）把平滑电平换算成亮度百分比，
    // 关着时直接用设备亮度；1 秒采一次，中间由 GLIDE 线性插值，看到的是连续移动。
    var level;
    if (audio) {
        var a = AUDIO_STATE;
        var shape = Math.min(1, clamp(num(a.smooth, 0), 0, 1) * num(a.sens, 2));
        var gate = Math.max(0, (shape - 0.15) / 0.85);
        var floorPct = clamp(num(a.min, 5), 0, 100);
        level = clamp((floorPct + (100 - floorPct) * gate) / 100, 0, 1);
    } else {
        level = clamp(pct / 100, 0, 1);
    }
    // 「呼吸」：文字做成滑条前面的按钮，后面一条拉通到底；开着的时候整条变黄，关掉回原样。
    var abrY = y + 64;
    var abrH = 17;
    var tagW = 52;
    nodes.push({ id: "aut" + idx, rect: [railX, abrY, tagW, abrH], r: abrH / 2,
        fill: audio ? "#FFC239" : "$track", animate: EASE,
        hit: { action: "au" + idx } });
    nodes.push({ text: "呼吸", at: [railX + tagW / 2, abrY + 12], size: 9, weight: audio ? 600 : 500,
        align: "center", color: audio ? "$bg" : "$muted", animate: EASE });

    var abrX = railX + tagW + 6;
    var abrW = railW - tagW - 6;
    var fillW = Math.max(abrW * level, 0.01);
    nodes.push({ id: "abr" + idx, rect: [abrX, abrY, abrW, abrH], r: abrH / 2,
        fill: "$track", animate: EASE,
        hit: { action: "au" + idx } });
    nodes.push({ id: "abf" + idx, rect: [abrX, abrY, fillW, abrH],
        r: Math.min(abrH / 2, fillW / 2), fill: audio ? "#FFC239" : "$accent",
        animate: audio ? GLIDE : EASE,
        glow: audio ? true : undefined,
        hit: { action: "au" + idx } });
}

// 台灯：亮度 + 色温两条滑块，值直接写在滑轨上。
function lampCard(device, idx, x, y, w, h, nodes) {
    var online = device.online !== false;
    var on = isOn(device);
    var pct = brightnessOf(device);
    var temp = tempOf(device);
    var ratio = clamp((temp - TEMP_MIN) / (TEMP_MAX - TEMP_MIN), 0, 1);

    nodes.push({ id: "t" + idx, rect: [x, y, w, h], r: 18, fill: "$card",
        animate: EASE, opacity: online ? 1 : 0.55, hover: { lift: 1.5 },
        hit: { action: "t" + idx } });
    if (on && online) nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 18, fill: "$accent", opacity: 0.14, animate: EASE });
    nodes.push({ text: device.name || "台灯", at: [x + 16, y + 25], size: 12, weight: 500,
        color: on && online ? "$text" : "$muted", max_width: w - 100 });

    nodes.push({ id: "sw" + idx, rect: [x + w - 60, y + 12, 44, 22], r: 11,
        fill: on && online ? "$accent" : "$track", animate: EASE, hit: { action: "t" + idx } });
    nodes.push({ id: "kn" + idx, circle: [on && online ? x + w - 27 : x + w - 49, y + 23, 8],
        fill: "$bg", animate: EASE });

    var railW = w - 100;
    nodes.push({ text: "亮度", at: [x + 16, y + 56], size: 10, color: "$dim" });
    nodes.push({ text: pct + "%", at: [x + w - 14, y + 56], size: 10, align: "right", color: "$muted" });
    nodes.push({
        id: "tb" + idx, rect: [x + 50, y + 40, railW, 26], r: 13,
        fill: "#00000000", slide: true, value: clamp(pct / 100, 0, 1),
        hit: { action: "b2" }
    });

    nodes.push({ text: "色温", at: [x + 16, y + 88], size: 10, color: "$dim" });
    nodes.push({ text: temp + "K", at: [x + w - 14, y + 88], size: 10, align: "right", color: "$muted" });
    nodes.push({
        id: "tt" + idx, rect: [x + 50, y + 72, railW, 26], r: 13,
        fill: "#00000000", slide: true, value: ratio,
        hit: { action: "c2" }
    });
}

// 双控开关：两条独立分路，点卡片空白处就是两路一起开关。
function gangCard(device, idx, x, y, w, h, nodes) {
    var online = device.online !== false;
    var gangs = gangCount(device);
    var anyOn = false;
    for (var g = 0; g < gangs; g++) {
        if (device.values && device.values[g === 0 ? "on" : "on_" + (g + 1)]) anyOn = true;
    }
    nodes.push({ id: "t" + idx, rect: [x, y, w, h], r: 18, fill: "$card", animate: EASE,
        opacity: online ? 1 : 0.55, hover: { lift: 1.5 }, hit: { action: "ga" + idx } });
    if (anyOn && online) nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 18, fill: "$accent", opacity: 0.14, animate: EASE });
    nodes.push({ text: device.name || "开关", at: [x + 14, y + 25], size: 12, weight: 500,
        color: anyOn && online ? "$text" : "$muted", max_width: w - 28 });

    var pw = Math.floor((w - 28 - 8 * (gangs - 1)) / gangs);
    for (var k = 0; k < gangs; k++) {
        var alias = k === 0 ? "on" : "on_" + (k + 1);
        var gOn = !!(device.values && device.values[alias]);
        var bx = x + 14 + k * (pw + 8);
        nodes.push({
            id: "g" + idx + k, rect: [bx, y + h - 36, pw, 26], r: 13,
            fill: gOn && online ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
            hit: { action: "g" + idx + (k === 0 ? "a" : "b") }
        });
        nodes.push({ text: k === 0 ? "主灯" : "射灯", at: [bx + pw / 2, y + h - 18], size: 10,
            align: "center", color: gOn && online ? "$bg" : "$dim" });
    }
}

function tile(device, idx, x, y, w, h, nodes) {
    var online = device.online !== false;
    var anyOn = isOn(device);
    var pct = brightnessOf(device);

    // 整卡就是按钮：点卡片任何位置都算点中，离线也照样有按下反馈。
    nodes.push({ id: "t" + idx, rect: [x, y, w, h], r: 18, fill: "$card", animate: EASE,
        opacity: online ? 1 : 0.55, hover: { lift: 1.5, hint: online ? undefined : "设备离线" },
        hit: { action: "t" + idx } });
    if (anyOn && online) nodes.push({ id: "u" + idx, rect: [x, y, w, h], r: 18, fill: "$accent", opacity: 0.16, animate: EASE });
    nodes.push({ text: device.name || "设备", at: [x + 14, y + 25], size: 12, weight: 500,
        color: anyOn && online ? "$text" : "$muted", max_width: w - 28 });

    var note = "关";
    if (!online) note = "离线";
    else if (anyOn) note = hasCap(device, "brightness") ? "开 " + pct + "%" : "开着";
    nodes.push({ text: note, at: [x + 14, y + 46], size: 10,
        color: online && anyOn ? "$muted" : "$dim", max_width: w - 28 });

    // 开关只是画出来的状态，点它和点整卡是同一个动作。
    var sx = x + w - 58;
    var sy = y + h - 32;
    nodes.push({ id: "sw" + idx, rect: [sx, sy, 44, 22], r: 11,
        fill: anyOn && online ? "$accent" : "$track", animate: EASE,
        hit: { action: "t" + idx } });
    nodes.push({ id: "kn" + idx, circle: [anyOn && online ? sx + 33 : sx + 11, sy + 11, 8],
        fill: "$bg", animate: EASE });
}

function powerPill(nodes, id, x, y, on, action) {
    nodes.push({ id: id, rect: [x, y, 44, 24], r: 12,
        fill: on ? "$accent" : "$track", animate: EASE, hover: { lift: 1 },
        hit: { action: action } });
    nodes.push({ id: id + "n", circle: [on ? x + 32 : x + 12, y + 12, 8], fill: "$bg", animate: EASE });
}

function circleButton(nodes, id, cx, cy, glyph, fill, color, hit) {
    nodes.push({ id: id, circle: [cx, cy, 16], fill: fill, animate: EASE, hover: { lift: 1 }, hit: hit });
    nodes.push({ text: glyph, at: [cx, cy + 6], size: 16, weight: 500, align: "center", color: color });
}

// 加减用 46×34 的圆角块，比 26px 的小圆好点得多。
function wideButton(nodes, id, x, y, glyph, hit) {
    nodes.push({ id: id, rect: [x, y, 46, 34], r: 17, fill: "$track",
        animate: EASE, hover: { lift: 1 }, hit: hit });
    nodes.push({ text: glyph, at: [x + 23, y + 24], size: 17, weight: 500, align: "center", color: "$text" });
}

function powerCircle(nodes, id, cx, cy, on, hit) {
    nodes.push({ id: id, circle: [cx, cy, 16], fill: on ? "$accent" : "$track",
        animate: EASE, hover: { lift: 1 }, hit: hit, glow: on ? true : undefined });
    var color = on ? "$bg" : "$muted";
    nodes.push({ circle: [cx, cy + 1, 5.4], fill: "#00000000", stroke: color, width: 1.6 });
    nodes.push({ line: [cx, cy - 6.4, cx, cy - 0.4], stroke: color, width: 1.6, cap: "round" });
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

// 设置页里的数字项都是字符串，读不到或越界时退回默认值。
function numSetting(input, key, fallback, lo, hi) {
    var raw = input && input.settings ? input.settings[key] : null;
    var v = parseFloat(raw);
    if (!isFinite(v)) v = fallback;
    if (v < lo) v = lo;
    if (v > hi) v = hi;
    return v;
}

function reply(input, st, extra) {
    var old = input.storage || {};
    var meta = old.meta || {};
    var storage = {
        state: st,
        meta: meta,
        pending: (extra && extra.pending !== undefined) ? extra.pending : (old.pending || {})
    };
    var out = {
        status: summary(st),
        canvas: buildCanvas(st, meta, Date.now()),
        storage: storage
    };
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
    var meta = (input.storage && input.storage.meta) || {};
    if (!st) return reply(input, st);
    if (act.lastWrite) return reply(input, st);

    var devices = orderDevices(st.devices);
    var strip = pickStrip(devices);
    var ac = null;
    for (var a = 0; a < devices.length; a++) {
        if (devices[a].kind === "ac" && devices[a].online) { ac = devices[a]; break; }
    }

    function commit(device, changes, key) {
        // 离线的设备点了不发请求，也不改本地状态：只是让这一下不至于白点。
        if (device.online === false) return reply(input, st);
        for (var ck in changes) {
            if (Object.prototype.hasOwnProperty.call(changes, ck)) setValue(st, device.did, ck, changes[ck]);
        }
        markPending(pending, device.did, changes, now);
        return reply(input, st, {
            pending: pending,
            request: { key: key || "control", method: "POST", body: { did: device.did, model: device.model, set: changes } }
        });
    }

    // 场景
    if (id.indexOf("s_") === 0) {
        var sid = id.slice(2);
        meta.scene = { id: sid, t: now };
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

    // 热水器：加/减目标水温、开关机
    if ((id === "hp" || id === "hdn" || id === "hup") && st.heater) {
        var hdev = st.heater;
        var hset = {};
        if (id === "hp") {
            hset = { power: !hdev.power };
        } else {
            var hcur = num(hdev.target_temperature, 45);
            var hlo = num(hdev.temperature_min, 30);
            var hhi = num(hdev.temperature_max, 75);
            hset = { target_temperature: Math.round(clamp(hcur + (id === "hup" ? 1 : -1), hlo, hhi)) };
        }
        if ("power" in hset) hdev.power = hset.power;
        if ("target_temperature" in hset) hdev.target_temperature = hset.target_temperature;
        return reply(input, st, { request: { key: "control", method: "POST", body: { heater: { set: hset } } } });
    }

    // 空调
    if (id === "k1" && ac) return commit(ac, { on: !isOn(ac) });
    if ((id === "k2" || id === "k3") && ac) {
        var t = num(ac.values && ac.values.target_temp, 26);
        if (!(t >= 16)) t = 26;
        t = Math.round(clamp(Math.round(t) + (id === "k3" ? 1 : -1), 16, 30));
        return commit(ac, { target_temp: t });
    }

    // 滑块：b1 灯带亮度、b2 台灯亮度、c2 台灯色温、lb<idx> 灯组亮度
    if (id.indexOf("@") > 0) {
        var at = id.indexOf("@");
        var slot = id.slice(0, at);
        var tv = parseFloat(id.slice(at + 1));
        if (!(tv >= 0 && tv <= 1)) return reply(input, st);
        var device = null;
        var change = {};
        if (slot === "b1" && strip) {
            device = strip;
            change = { brightness: Math.max(1, Math.round(tv * 100)), on: tv > 0.02 };
        } else if (slot === "b2" || slot === "c2") {
            for (var bi = 0; bi < devices.length; bi++) {
                if (hasCap(devices[bi], "color_temp")) { device = devices[bi]; break; }
            }
            if (!device) return reply(input, st);
            change = slot === "b2"
                ? { brightness: Math.max(1, Math.round(tv * 100)), on: tv > 0.02 }
                : { color_temp: Math.round(TEMP_MIN + tv * (TEMP_MAX - TEMP_MIN)) };
        } else if (slot.indexOf("lb") === 0) {
            device = devices[parseInt(slot.slice(2), 10)];
            if (!device) return reply(input, st);
            // 拖亮度就是在接管这盏灯，桥那边会停掉呼吸，这里同步熄掉按钮。
            if (audioOnFor(st, device)) {
                st.audio = { on: false, did: "" };
                meta.audio = { on: false, did: "", t: now };
            }
            change = { brightness: Math.max(1, Math.round(tv * 100)), on: tv > 0.02 };
        }
        if (!device) return reply(input, st);
        for (var ck2 in change) {
            if (Object.prototype.hasOwnProperty.call(change, ck2)) setValue(st, device.did, ck2, change[ck2]);
        }
        markPending(pending, device.did, change, now);
        var res = reply(input, st, { pending: pending });
        if (!(meta[slot] && now - meta[slot] < SLIDE_MS)) {
            meta[slot] = now;
            res.request = { key: "control", method: "POST",
                body: { did: device.did, model: device.model, set: change } };
        }
        return res;
    }

    // 灯组的开关与音频呼吸
    if (id.indexOf("gp") === 0) {
        var gpidx = parseInt(id.slice(2), 10);
        var gpdev = devices[gpidx];
        if (!gpdev) return reply(input, st);
        if (audioOnFor(st, gpdev)) {
            st.audio = { on: false, did: "" };
            meta.audio = { on: false, did: "", t: now };
        }
        return commit(gpdev, { on: !isOn(gpdev) });
    }
    if (id.indexOf("au") === 0) {
        var auidx = parseInt(id.slice(2), 10);
        var aud = devices[auidx];
        if (!aud) return reply(input, st);
        var turnOn = !audioOnFor(st, aud);
        st.audio = { on: turnOn, did: turnOn ? aud.did : "" };
        meta.audio = { on: turnOn, did: st.audio.did, t: now };
        if (turnOn) setValue(st, aud.did, "on", true);
        return reply(input, st, {
            pending: pending,
            request: { key: "audio", method: "POST",
                body: { on: turnOn, did: aud.did, model: aud.model,
                    min: numSetting(input, "floor", 5, 1, 60),
                    max: 100,
                    sens: numSetting(input, "sens", 2.0, 0.5, 4),
                    quiet: numSetting(input, "quiet", 3, 1, 60) } }
        });
    }

    // 通用开关 / 双控
    // 点「一路/二路」以外的卡片空白处：两路一起开或一起关。
    if (id.indexOf("ga") === 0) {
        var gai = parseInt(id.slice(2), 10);
        var gadev = devices[gai];
        if (!gadev) return reply(input, st);
        var gcount = gangCount(gadev);
        var gany = false;
        for (var gk = 0; gk < gcount; gk++) {
            if (gadev.values && gadev.values[gk === 0 ? "on" : "on_" + (gk + 1)]) gany = true;
        }
        var gall = {};
        for (var gk2 = 0; gk2 < gcount; gk2++) {
            gall[gk2 === 0 ? "on" : "on_" + (gk2 + 1)] = !gany;
        }
        return commit(gadev, gall);
    }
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