// 岛仔「米家」插件 · 主入口
// 本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var COLS = 3;
var TILE_W = 122;
var COL_STEP = 132.5;
var TILE_H = 56;
var GAP_Y = 6;
var AC_H = 70;
var SCENE_H = 30;
var SCENE_GAP = 8;
var SLIDE_MS = 260;      // 亮度写入的最小间隔
var PENDING_MS = 9000;   // 本地乐观值最多领先云端这么久
var SCENE_GLOW_MS = 1800;

function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s) return null;
        if (s.devices && s.devices.length) return s;
        if (s.logged_in === false) return s;
        return null;
    } catch (e) {
        return null;
    }
}

function clone(st) {
    if (!st) return null;
    var out = { logged_in: st.logged_in, login: st.login, error: st.error, devices: [], scenes: st.scenes || [] };
    var list = st.devices || [];
    for (var i = 0; i < list.length; i++) {
        var d = list[i];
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

function brightnessOf(device) {
    var b = Number(device.values && device.values.brightness);
    if (!(b >= 0)) b = 0;
    if (b > 100) b = 100;
    return Math.round(b);
}

// 本地乐观值：写下去到云端回读之间，画面先用这个，别闪回旧值。
function applyPending(st, pending, now) {
    if (!st || !pending) return pending;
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
    return pending;
}

function markPending(pending, did, changes, now) {
    var entry = pending[did] || (pending[did] = {});
    for (var alias in changes) {
        if (Object.prototype.hasOwnProperty.call(changes, alias)) {
            entry[alias] = { v: changes[alias], t: now };
        }
    }
}

function currentState(input) {
    var st = clone(parseState(input.source));
    if (!st) {
        var saved = input.storage && input.storage.state;
        st = saved ? clone(saved) : null;
    }
    var pending = (input.storage && input.storage.pending) || {};
    applyPending(st, pending, Date.now());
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

// ---------------------------------------------------------------- 扫码登录
function qrNodes(login, nodes) {
    var rows = login.rows || [];
    var n = login.modules || rows.length;
    if (!n || !rows.length) {
        nodes.push({ text: "正在生成二维码…", at: [WIDTH / 2, 160], size: 13, align: "center", color: "$muted" });
        nodes.push({ text: "米家 → 右上角 扫一扫", at: [WIDTH / 2, 300], size: 12, align: "center", color: "$dim" });
        return;
    }
    var cell = Math.max(3, Math.floor(300 / n));
    var side = cell * n;
    var x0 = Math.round((WIDTH - side) / 2);
    var y0 = 10;
    // 白色底衬，保证浅色皮肤下也能扫
    nodes.push({ rect: [x0 - 6, y0 - 6, side + 12, side + 12], r: 12, fill: "#FFFFFF" });
    for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        var run = 0;
        for (var c = 0; c <= n; c++) {
            var bit = c < n && row.charAt(c) === "1";
            if (bit) { run++; continue; }
            if (run) {
                nodes.push({ rect: [x0 + (c - run) * cell, y0 + r * cell, run * cell, cell], fill: "#121417" });
                run = 0;
            }
        }
    }
    var label = "用米家 App 扫码登录";
    if (login.state === "scanned") label = "已扫码，请在手机上确认";
    else if (login.state === "error") label = login.note || "二维码失效，正在重试";
    nodes.push({ text: label, at: [WIDTH / 2, y0 + side + 28], size: 12, align: "center", color: "$text", max_width: WIDTH - 40 });
    nodes.push({ text: "米家 → 右上角 扫一扫", at: [WIDTH / 2, y0 + side + 48], size: 11, align: "center", color: "$dim" });
}

function buildCanvas(st, storage) {
    var nodes = [];
    if (st && st.logged_in === false) {
        qrNodes(st.login || {}, nodes);
        return { height: 358, nodes: nodes };
    }
    if (!st) return { height: 48, nodes: nodes };

    var y = sceneRow(st, 0, nodes, storage);
    var devices = orderDevices(st.devices);
    var col = 0;
    var rowTop = y;

    for (var i = 0; i < devices.length; i++) {
        var device = devices[i];
        if (device.kind === "ac") {
            if (col !== 0) { y = rowTop + TILE_H + GAP_Y; col = 0; }
            y = acCard(device, i, y, nodes);
            rowTop = y;
            continue;
        }
        tile(device, i, col * COL_STEP, y, nodes);
        col++;
        if (col === COLS) {
            col = 0;
            y = rowTop + TILE_H + GAP_Y;
            rowTop = y;
        }
    }
    if (col !== 0) y = rowTop + TILE_H;

    return { height: Math.max(48, Math.min(360, Math.round(y))), nodes: nodes };
}

function sceneRow(st, y, nodes, storage) {
    if (!st || !st.scenes || !st.scenes.length) return y;
    var last = (storage && storage.lastScene) || null;
    var now = Date.now();
    var x = 0;
    for (var i = 0; i < st.scenes.length; i++) {
        var scene = st.scenes[i];
        var label = scene.name || "场景";
        var w = 30 + label.length * 13;
        if (x + w > WIDTH) break;
        var lit = last && last.id === scene.id && now - last.t < SCENE_GLOW_MS;
        nodes.push({
            rect: [x, y, w, SCENE_H], r: 15, fill: lit ? "$accent" : "$card",
            hit: { action: "s_" + scene.id }
        });
        nodes.push({ text: label, at: [x + w / 2, y + 20], size: 12, align: "center", color: lit ? "$bg" : "$text" });
        x += w + SCENE_GAP;
    }
    return y + SCENE_H + 8;
}

function acCard(device, idx, y, nodes) {
    var on = isOn(device);
    var temp = Number(device.values && device.values.target_temp);
    if (!(temp >= 16)) temp = 26;
    nodes.push({ rect: [0, y, WIDTH, AC_H], r: 16, fill: on ? "$accent" : "$card" });
    nodes.push({
        text: (device.name || "空调") + (on ? " · 运行中" : " · 已关闭"),
        at: [16, y + 26], size: 14, weight: 600,
        color: on ? "$bg" : "$text", max_width: 200
    });
    nodes.push({
        text: Math.round(temp) + "°", at: [16, y + 58], size: 20, weight: 600,
        color: on ? "$bg" : "$text"
    });

    var btn = on ? "$bg" : "$track";
    var ink = on ? "$accent" : "$text";
    nodes.push({ rect: [232, y + 20, 32, 30], r: 10, fill: btn, hit: { action: "t" + idx + "d" } });
    nodes.push({ text: "−", at: [248, y + 41], size: 16, weight: 600, align: "center", color: ink });
    nodes.push({ rect: [270, y + 20, 32, 30], r: 10, fill: btn, hit: { action: "t" + idx + "u" } });
    nodes.push({ text: "＋", at: [286, y + 41], size: 16, weight: 600, align: "center", color: ink });
    nodes.push({ rect: [312, y + 18, 60, 34], r: 10, fill: btn, hit: { action: "d" + idx } });
    nodes.push({ text: on ? "关" : "开", at: [342, y + 41], size: 13, weight: 600, align: "center", color: ink });
    return y + AC_H + GAP_Y;
}

function tile(device, idx, x, y, nodes) {
    var on = isOn(device);
    var light = device.kind === "light" || hasCap(device, "brightness");
    var gangs = light ? 1 : gangCount(device);
    var pct = brightnessOf(device);

    var anyOn = on;
    if (gangs > 1) {
        for (var g = 0; g < gangs; g++) {
            if (device.values && device.values[g === 0 ? "on" : "on_" + (g + 1)]) anyOn = true;
        }
    }
    var cardNode = { rect: [x, y, TILE_W, TILE_H], r: 13, fill: anyOn ? "$accent" : "$card" };
    if (gangs === 1) cardNode.hit = { action: "d" + idx };
    nodes.push(cardNode);
    var fg = anyOn ? "$bg" : "$text";
    nodes.push({
        text: device.name || "设备", at: [x + 12, y + 22], size: 12, weight: 600,
        color: fg, max_width: TILE_W - 24
    });

    if (light) {
        nodes.push({
            text: pct + "%", at: [x + TILE_W - 10, y + 22], size: 10, align: "right",
            color: on ? "$bg" : "$muted"
        });
        nodes.push({
            rect: [x + 10, y + 32, TILE_W - 20, 16], r: 0, fill: "$bg", opacity: 0.01,
            slide: true, value: pct / 100,
            hit: { action: "b" + idx }
        });
        return;
    }

    if (gangs > 1) {
        // 双控/多控：每一路单独一个胶囊，点哪个开哪个。
        var gap = 6;
        var w = Math.floor((TILE_W - 20 - gap * (gangs - 1)) / gangs);
        for (var g = 0; g < gangs; g++) {
            var alias = g === 0 ? "on" : "on_" + (g + 1);
            var gOn = !!(device.values && device.values[alias]);
            var gx = x + 10 + g * (w + gap);
            nodes.push({ rect: [gx, y + 30, w, 20], r: 10, fill: gOn ? "$bg" : "$track",
                hit: { action: "g" + idx + (g === 0 ? "a" : "b") } });
            nodes.push({ text: String(g + 1), at: [gx + w / 2, y + 44], size: 11, weight: 600,
                align: "center", color: gOn ? "$accent" : "$text" });
        }
        return;
    }

    nodes.push({
        text: on ? "开着" : "关着", at: [x + 12, y + 44], size: 11,
        color: on ? "$bg" : "$muted"
    });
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
    if (st && st.devices) {
        total = st.devices.length;
        for (var i = 0; i < st.devices.length; i++) {
            if (isOn(st.devices[i])) on++;
        }
    }
    if (st && st.logged_in === false) {
        return { state: "paused", label: "米家", summary: "等待扫码登录", tags: [] };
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

    if (act.lastWrite) {
        // 写入回执：保持乐观画面，交给下一次 refresh 校正。
        return reply(input, st);
    }

    var kind = id.charAt(0);
    var rest = id.slice(1);

    if (kind === "s") {
        var sceneStore = { id: rest, t: now };
        var sout = reply(input, st, { request: { key: "scene", method: "POST", body: { id: rest } }, lastScene: sceneStore });
        return sout;
    }

    var up = false;
    var index = rest;
    if (kind === "t") {
        up = rest.slice(-1) === "u";
        index = rest.slice(0, -1);
    }
    if (kind === "b") {
        var mark = id.indexOf("@");
        if (mark === -1) return reply(input, st);
        index = id.slice(1, mark);
    }
    var i = parseInt(index, 10);
    var devices = orderDevices(st.devices);
    if (!(i >= 0 && i < devices.length)) return reply(input, st);
    var device = devices[i];

    if (kind === "t") {
        var temp = Number(device.values && device.values.target_temp);
        if (!(temp >= 16)) temp = 26;
        temp = Math.round(temp) + (up ? 1 : -1);
        if (temp < 16) temp = 16;
        if (temp > 30) temp = 30;
        setValue(st, device.did, "target_temp", temp);
        markPending(pending, device.did, { target_temp: temp }, now);
        return reply(input, st, {
            pending: pending,
            request: { key: "control", method: "POST", body: { did: device.did, model: device.model, set: { target_temp: temp } } }
        });
    }

    if (kind === "g") {
        var lane = rest.slice(-1);
        var gi = parseInt(rest.slice(0, -1), 10);
        var gangDevice = devices[gi];
        if (!gangDevice) return reply(input, st);
        var alias = lane === "a" ? "on" : "on_2";
        var nextGang = !(gangDevice.values && gangDevice.values[alias]);
        var change = {};
        change[alias] = nextGang;
        setValue(st, gangDevice.did, alias, nextGang);
        if (alias === "on") setValue(st, gangDevice.did, "on", nextGang);
        markPending(pending, gangDevice.did, change, now);
        return reply(input, st, {
            pending: pending,
            request: { key: "control", method: "POST", body: { did: gangDevice.did, model: gangDevice.model, set: change } }
        });
    }

    if (kind === "d") {
        var next = !isOn(device);
        setValue(st, device.did, "on", next);
        markPending(pending, device.did, { on: next }, now);
        return reply(input, st, {
            pending: pending,
            request: { key: "control", method: "POST", body: { did: device.did, model: device.model, set: { on: next } } }
        });
    }

    if (kind === "b") {
        var at = id.indexOf("@");
        if (at === -1) return reply(input, st);
        var v = parseFloat(id.slice(at + 1));
        if (!(v >= 0 && v <= 1)) return reply(input, st);
        var pct = Math.round(v * 100);
        setValue(st, device.did, "brightness", pct);
        if (pct > 0) setValue(st, device.did, "on", true);
        markPending(pending, device.did, pct > 0 ? { brightness: pct, on: true } : { brightness: pct }, now);
        var meta = (input.storage && input.storage.meta) || {};
        var key = "b" + i;
        var out = reply(input, st, { pending: pending });
        out.storage.meta = meta;
        if (!(meta[key] && now - meta[key] < SLIDE_MS)) {
            meta[key] = now;
            out.request = { key: "control", method: "POST", body: { did: device.did, model: device.model, set: pct > 0 ? { brightness: pct } : { brightness: 0 } } };
        }
        return out;
    }

    return reply(input, st);
}
