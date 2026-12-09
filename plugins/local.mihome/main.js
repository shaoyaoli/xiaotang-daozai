// 岛仔「米家」插件 · 主入口
// 本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var PAD = 6;
var COLS = 3;
var GAP = 6;
var TILE_W = 121;
var COL_STEP = 127;
var TILE_H = 48;
var GAP_Y = 4;
var AC_H = 72;
var SCENE_W = 89;
var SCENE_H = 28;
var SCENE_STEP = 95;
var SLIDE_MS = 260;
var PENDING_MS = 9000;
var SCENE_GLOW_MS = 2600;
var EASE = { ms: 240, ease: "spring" };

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
    var list = st.devices || [];
    var out = { logged_in: st.logged_in, login: st.login, error: st.error, devices: [], scenes: [] };
    for (var si = 0; si < (st.scenes || []).length; si++) out.scenes.push(st.scenes[si]);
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
    var nodes = [];
    if (st && st.logged_in === false) {
        qrNodes(st.login || {}, nodes);
        return { height: 356, nodes: nodes };
    }
    if (!st) return { height: 48, nodes: nodes };

    var y = sceneGrid(st, nodes, storage);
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
        tile(device, i, PAD + col * COL_STEP, y, nodes);
        col++;
        if (col === COLS) {
            col = 0;
            y = rowTop + TILE_H + GAP_Y;
            rowTop = y;
        }
    }
    if (col !== 0) y = rowTop + TILE_H;

    return { height: Math.max(48, Math.min(360, Math.round(y + 2))), nodes: nodes };
}

function sceneGrid(st, nodes, storage) {
    var scenes = st.scenes || [];
    if (!scenes.length) return 0;
    var last = (storage && storage.lastScene) || null;
    var now = Date.now();
    for (var i = 0; i < scenes.length && i < 8; i++) {
        var scene = scenes[i];
        var x = PAD + (i % 4) * SCENE_STEP;
        var y = Math.floor(i / 4) * (SCENE_H + 4);
        var lit = last && last.id === scene.id && (now - last.t < SCENE_GLOW_MS);
        nodes.push({
            id: "sc_" + i,
            rect: [x, y, SCENE_W, SCENE_H], r: 14,
            fill: lit ? "$accent" : "$card",
            glow: lit ? true : undefined,
            animate: EASE,
            hit: { action: "s_" + scene.id },
            hover: { lift: 1 }
        });
        nodes.push({
            text: scene.name || "场景", at: [x + SCENE_W / 2, y + 18], size: 11,
            align: "center", color: lit ? "$bg" : "$muted", max_width: SCENE_W - 12
        });
    }
    var rows = Math.ceil(Math.min(scenes.length, 8) / 4);
    return rows * SCENE_H + (rows - 1) * 4 + 8;
}

function acCard(device, idx, y, nodes) {
    var on = isOn(device);
    var temp = Number(device.values && device.values.target_temp);
    if (!(temp >= 16)) temp = 26;
    y = y + 2;

    nodes.push({ id: "ac_bg", rect: [PAD, y, WIDTH - PAD * 2, AC_H], r: 20, fill: "$card", animate: EASE });
    if (on) {
        nodes.push({
            id: "ac_tint", rect: [PAD, y, WIDTH - PAD * 2, AC_H], r: 20,
            fill: "$accent", opacity: 0.13, animate: EASE
        });
    }

    nodes.push({
        text: device.name || "空调", at: [PAD + 18, y + 22], size: 11,
        color: "$muted", max_width: 150
    });
    nodes.push({
        text: Math.round(temp) + "°", at: [PAD + 18, y + 54], size: 27, weight: 600,
        color: on ? "$text" : "$dim"
    });
    nodes.push({
        text: on ? "运行中" : "已关闭", at: [PAD + 78, y + 54], size: 11,
        color: on ? "$accent" : "$dim"
    });

    circleButton(nodes, "ac_dn", PAD + 218, y + 36, "−", "$track", "$text", { action: "t" + idx + "d" });
    circleButton(nodes, "ac_up", PAD + 264, y + 36, "＋", "$track", "$text", { action: "t" + idx + "u" });
    powerButton(nodes, "ac_pw", PAD + 322, y + 36, on ? "$accent" : "$track", on ? "$bg" : "$muted",
        { action: "d" + idx }, on);

    return y + AC_H + 8;
}

function circleButton(nodes, id, cx, cy, glyph, fill, color, hit, glow) {
    var node = { id: id, circle: [cx, cy, 16], fill: fill, animate: EASE, hit: hit, hover: { lift: 1 } };
    if (glow) node.glow = true;
    nodes.push(node);
    nodes.push({ text: glyph, at: [cx, cy + 6], size: 15, weight: 500, align: "center", color: color });
}

function powerButton(nodes, id, cx, cy, fill, color, hit, glow) {
    var node = { id: id, circle: [cx, cy, 16], fill: fill, animate: EASE, hit: hit, hover: { lift: 1 } };
    if (glow) node.glow = true;
    nodes.push(node);
    nodes.push({ circle: [cx, cy + 1, 5.6], fill: "#00000000", stroke: color, width: 1.6 });
    nodes.push({ line: [cx, cy - 6.5, cx, cy - 0.5], stroke: color, width: 1.6, cap: "round" });
}

function tile(device, idx, x, y, nodes) {
    var light = device.kind === "light" || hasCap(device, "brightness");
    var gangs = light ? 1 : gangCount(device);
    var pct = brightnessOf(device);
    var anyOn = isOn(device);
    for (var g = 0; g < gangs; g++) {
        if (device.values && device.values[g === 0 ? "on" : "on_" + (g + 1)]) anyOn = true;
    }
    var online = device.online !== false;

    var card = {
        id: "tc" + idx, rect: [x, y, TILE_W, TILE_H], r: 16,
        fill: "$card", animate: EASE, opacity: online ? 1 : 0.55,
        hover: { lift: 1.5 }
    };
    if (gangs === 1 && online) card.hit = light ? { action: "lt" + idx } : { action: "d" + idx };
    nodes.push(card);

    if (anyOn && online) {
        nodes.push({
            id: "ti" + idx, rect: [x, y, TILE_W, TILE_H], r: 16,
            fill: "$accent", opacity: 0.16, animate: EASE, hover: { lift: 1.5 }
        });
    }

    nodes.push({
        text: device.name || "设备", at: [x + 13, y + 20], size: 12,
        color: anyOn && online ? "$text" : "$muted", max_width: TILE_W - 26
    });

    if (light) {
        var barW = TILE_W - 26;
        nodes.push({ rect: [x + 13, y + 31, barW, 5], r: 2.5, fill: "$track" });
        var fillW = Math.max(anyOn ? 6 : 0, Math.round(barW * pct / 100));
        if (fillW > 0) {
            nodes.push({
                id: "lb" + idx, rect: [x + 13, y + 31, fillW, 5], r: 2.5,
                fill: anyOn ? "$accent" : "$track", animate: { ms: 160, ease: "linear" }
            });
        }
        if (online) {
            nodes.push({
                rect: [x + 8, y + 25, TILE_W - 16, 18], r: 9, fill: "$bg", opacity: 0.01,
                slide: true, value: pct / 100, hit: { action: "b" + idx }
            });
        }
        return;
    }

    if (gangs > 1) {
        var w = Math.floor((TILE_W - 26 - GAP * (gangs - 1)) / gangs);
        for (var k = 0; k < gangs; k++) {
            var alias = k === 0 ? "on" : "on_" + (k + 1);
            var gOn = !!(device.values && device.values[alias]);
            var gx = x + 13 + k * (w + GAP);
            var pill = {
                id: "gp" + idx + k, rect: [gx, y + 29, w, 15], r: 7.5,
                fill: gOn && online ? "$accent" : "$track", animate: EASE
            };
            if (online) pill.hit = { action: "g" + idx + (k === 0 ? "a" : "b") };
            nodes.push(pill);
        }
        return;
    }

    // 单路开关：右下角一枚小开关，点卡片任意处也能切。
    var swX = x + TILE_W - 46;
    var swY = y + 26;
    nodes.push({
        id: "sw" + idx, rect: [swX, swY, 34, 18], r: 9,
        fill: anyOn && online ? "$accent" : "$track", animate: EASE
    });
    nodes.push({
        id: "kn" + idx, circle: [anyOn && online ? swX + 25 : swX + 9, swY + 9, 6.5],
        fill: "$bg", animate: EASE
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

    var kind = id.charAt(0);
    var rest = id.slice(1);
    if (kind === "s") rest = id.slice(2);

    if (kind === "s") {
        // 场景：先按场景自己声明要改哪些设备，把画面立刻铺上，再真正下发。
        var scene = null;
        for (var si = 0; si < (st.scenes || []).length; si++) {
            if (st.scenes[si].id === rest) { scene = st.scenes[si]; break; }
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
            lastScene: { id: rest, t: now },
            request: { key: "scene", method: "POST", body: { id: rest } }
        });
    }

    if (kind === "l") {
        // 灯：卡片上半区点按开关，下半区拖亮度。
        var li = parseInt(rest.slice(1), 10);
        var ldev = orderDevices(st.devices)[li];
        if (!ldev) return reply(input, st);
        var lnext = !isOn(ldev);
        var lset = { on: lnext };
        if (lnext && brightnessOf(ldev) === 0) lset.brightness = 60;
        if (lnext && brightnessOf(ldev) === 0) setValue(st, ldev.did, "brightness", 60);
        setValue(st, ldev.did, "on", lnext);
        markPending(pending, ldev.did, lset, now);
        return reply(input, st, {
            pending: pending,
            request: { key: "control", method: "POST", body: { did: ldev.did, model: ldev.model, set: lset } }
        });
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
        var gAlias = lane === "a" ? "on" : "on_2";
        var gNext = !(gangDevice.values && gangDevice.values[gAlias]);
        var gSet = {};
        gSet[gAlias] = gNext;
        setValue(st, gangDevice.did, gAlias, gNext);
        markPending(pending, gangDevice.did, gSet, now);
        return reply(input, st, {
            pending: pending,
            request: { key: "control", method: "POST", body: { did: gangDevice.did, model: gangDevice.model, set: gSet } }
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
            out.request = { key: "control", method: "POST", body: { did: device.did, model: device.model, set: { brightness: pct } } };
        }
        return out;
    }

    return reply(input, st);
}