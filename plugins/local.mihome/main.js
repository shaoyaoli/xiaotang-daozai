// 岛仔「米家」插件 · 主入口
// 依赖本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var COLS = 3;
var TILE_W = 122;
var COL_STEP = 132.5;
var TILE_H = 56;
var GAP_Y = 6;
var AC_H = 70;
var SCENE_H = 30;
var SCENE_GAP = 8;
var SLIDE_MS = 300;      // 亮度拖动的最小写间隔

function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s || !s.devices || !s.devices.length) return null;
        return s;
    } catch (e) {
        return null;
    }
}

function currentState(input) {
    var s = parseState(input.source);
    if (s) return s;
    var saved = input.storage && input.storage.state;
    if (saved && saved.devices && saved.devices.length) return saved;
    return null;
}

function clone(st) {
    if (!st) return null;
    var out = { devices: [], scenes: st.scenes || [] };
    for (var i = 0; i < st.devices.length; i++) {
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

function isOn(device) {
    return !!(device.values && device.values.on);
}

function brightnessOf(device) {
    var b = Number(device.values && device.values.brightness);
    if (!(b >= 0)) b = 0;
    if (b > 100) b = 100;
    return Math.round(b);
}

function orderDevices(devices) {
    // 空调整行放最前，其余保持接口顺序，避免开关时卡片跳动。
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

function sceneRow(st, y, nodes) {
    if (!st || !st.scenes || !st.scenes.length) return y;
    var x = 0;
    for (var i = 0; i < st.scenes.length; i++) {
        var scene = st.scenes[i];
        var label = scene.name || "场景";
        var w = 30 + label.length * 13;
        if (x + w > WIDTH) break;
        nodes.push({
            rect: [x, y, w, SCENE_H], r: 15, fill: "$card",
            hit: { action: "s_" + scene.id }
        });
        nodes.push({ text: label, at: [x + w / 2, y + 20], size: 12, align: "center", color: "$text" });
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
    var pct = brightnessOf(device);
    var fg = on ? "$bg" : "$text";

    nodes.push({ rect: [x, y, TILE_W, TILE_H], r: 13, fill: on ? "$accent" : "$card",
        hit: { action: "d" + idx } });
    nodes.push({
        text: device.name || "设备", at: [x + 12, y + 22], size: 12, weight: 600,
        color: fg, max_width: TILE_W - (light ? 44 : 24)
    });

    if (light) {
        nodes.push({
            text: pct + "%", at: [x + TILE_W - 10, y + 22], size: 10, align: "right",
            color: on ? "$bg" : "$muted"
        });
        // 轨道和滑块头由宿主绘制，这里只给命中区和当前值，保证拖动跟手。
        nodes.push({
            rect: [x + 10, y + 32, TILE_W - 20, 16], r: 0, fill: "$bg", opacity: 0.01,
            slide: true, value: pct / 100,
            hit: { action: "b" + idx }
        });
    } else {
        nodes.push({
            text: on ? "开着" : "关着", at: [x + 12, y + 44], size: 11,
            color: on ? "$bg" : "$muted"
        });
    }
}

function buildCanvas(st) {
    var nodes = [];
    if (!st) return { height: 48, nodes: nodes };

    var y = sceneRow(st, 0, nodes);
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

function setValue(st, did, key, value) {
    for (var i = 0; i < st.devices.length; i++) {
        if (st.devices[i].did === did) {
            st.devices[i].values = st.devices[i].values || {};
            st.devices[i].values[key] = value;
            return;
        }
    }
}

function summary(st) {
    var on = 0;
    var total = 0;
    if (st) {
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

function reply(input, st) {
    return {
        status: summary(st),
        canvas: buildCanvas(st),
        storage: { state: st, meta: input.storage && input.storage.meta }
    };
}

function refresh(input) {
    return reply(input, currentState(input));
}

function action(input) {
    var act = input.action || {};
    var id = act.id || "";
    var st = clone(currentState(input));
    if (!st) return reply(input, st);

    if (act.lastWrite) {
        // 写入回执：保留乐观更新后的画面，等下一次 refresh 校正。
        return reply(input, st);
    }

    var kind = id.charAt(0);
    var rest = id.slice(1);

    if (kind === "s") {
        var out = reply(input, st);
        out.request = { key: "scene", method: "POST", body: { id: rest } };
        return out;
    }

    var up = false;
    var index = rest;
    if (kind === "t") {
        var suffix = rest.slice(-1);
        up = suffix === "u";
        index = rest.slice(0, -1);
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
        var tout = reply(input, st);
        tout.request = { key: "control", method: "POST", body: { did: device.did, model: device.model, set: { target_temp: temp } } };
        return tout;
    }

    if (kind === "d") {
        var next = !isOn(device);
        setValue(st, device.did, "on", next);
        var dout = reply(input, st);
        dout.request = { key: "control", method: "POST", body: { did: device.did, model: device.model, set: { on: next } } };
        return dout;
    }

    if (kind === "b") {
        // 宿主拖滑块时把命中 id 发成 "b0@0.423"
        var mark = id.indexOf("@");
        if (mark === -1) return reply(input, st);
        var v = parseFloat(id.slice(mark + 1));
        if (!(v >= 0 && v <= 1)) return reply(input, st);
        var pct = Math.round(v * 100);
        setValue(st, device.did, "brightness", pct);
        if (pct > 0) setValue(st, device.did, "on", true);
        var meta = (input.storage && input.storage.meta) || {};
        var now = Date.now();
        var key = "b" + i;
        var bout = reply(input, st);
        bout.storage.meta = meta;
        if (!(meta[key] && now - meta[key] < SLIDE_MS)) {
            meta[key] = now;
            bout.request = { key: "control", method: "POST", body: { did: device.did, model: device.model, set: { brightness: pct } } };
        }
        return bout;
    }

    return reply(input, st);
}