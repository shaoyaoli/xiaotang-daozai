// 岛仔「米家」插件 · 主入口
// 依赖本机桥：http://127.0.0.1:48766（H:\MiHomeBridge\mihome_bridge.py）

var WIDTH = 387;
var GAP_X = 17;
var GAP_Y = 8;
var TILE_W = 185;
var TILE_H = 68;
var AC_H = 76;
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

function findDevice(st, did) {
    if (!st) return null;
    for (var i = 0; i < st.devices.length; i++) {
        if (st.devices[i].did === did) return st.devices[i];
    }
    return null;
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

function clampPct(v) {
    var n = Number(v);
    if (!(n >= 0)) n = 0;
    if (n > 100) n = 100;
    return Math.round(n);
}

function brightnessOf(device) {
    var b = Number(device.values && device.values.brightness);
    if (!(b >= 0)) b = 0;
    return clampPct(b);
}

function orderDevices(devices) {
    // 空调单独整行放最前，其余保持接口顺序，避免开关时卡片跳动。
    var ac = [];
    var rest = [];
    for (var i = 0; i < devices.length; i++) {
        if (!devices[i].can || !devices[i].can.length) continue;
        if (devices[i].kind === "unknown") continue;
        if (devices[i].kind === "ac") ac.push(devices[i]);
        else rest.push(devices[i]);
    }
    return ac.concat(rest);
}

function sceneRow(st, y, nodes) {
    if (!st || !st.scenes || !st.scenes.length) return y;
    var x = 0;
    for (var i = 0; i < st.scenes.length; i++) {
        var scene = st.scenes[i];
        var label = scene.name || "场景";
        var w = 34 + label.length * 14;
        if (x + w > WIDTH) break;
        nodes.push({
            rect: [x, y, w, SCENE_H], r: 15, fill: "$card",
            hit: { action: "s_" + scene.id },
            hover: { opacity: 1, lift: 1, fill: "$accent" }
        });
        nodes.push({
            text: label, at: [x + 17, y + 20], size: 13, weight: 600, color: "$text"
        });
        x += w + SCENE_GAP;
    }
    return y + SCENE_H + 10;
}

function acCard(device, y, nodes) {
    var on = isOn(device);
    var temp = Number(device.values && device.values.target_temp);
    if (!(temp >= 16)) temp = 26;
    nodes.push({
        rect: [0, y, WIDTH, AC_H], r: 16, fill: on ? "$accent" : "$card",
        hover: { opacity: on ? 1 : 0.94 }
    });
    nodes.push({
        text: device.name || "空调", at: [18, y + 30], size: 15, weight: 600,
        color: on ? "$bg" : "$text", max_width: 150
    });
    nodes.push({
        text: Math.round(temp) + "°", at: [18, y + 62], size: 20, weight: 600,
        color: on ? "$bg" : "$text"
    });
    nodes.push({
        text: on ? "运行中" : "已关闭", at: [86, y + 60], size: 12,
        color: on ? "$bg" : "$muted"
    });

    var btn = on ? "$bg" : "$track";
    var ink = on ? "$accent" : "$text";
    nodes.push({ rect: [238, y + 22, 34, 32], r: 10, fill: btn, hit: { action: "t_" + device.did + "_dn" }, hover: { lift: 1 } });
    nodes.push({ text: "−", at: [255, y + 44], size: 16, weight: 600, align: "center", color: ink });
    nodes.push({ rect: [278, y + 22, 34, 32], r: 10, fill: btn, hit: { action: "t_" + device.did + "_up" }, hover: { lift: 1 } });
    nodes.push({ text: "＋", at: [295, y + 44], size: 16, weight: 600, align: "center", color: ink });
    nodes.push({ rect: [322, y + 22, 50, 32], r: 10, fill: btn, hit: { action: "d_" + device.did }, hover: { lift: 1 } });
    nodes.push({ text: on ? "关" : "开", at: [347, y + 44], size: 13, weight: 600, align: "center", color: ink });
    return y + AC_H + GAP_Y;
}

function tile(device, x, y, nodes) {
    var on = isOn(device);
    var light = device.kind === "light" || hasCap(device, "brightness");
    var pct = brightnessOf(device);
    var fg = on ? "$bg" : "$text";

    nodes.push({
        rect: [x, y, TILE_W, TILE_H], r: 14, fill: on ? "$accent" : "$card",
        hit: { action: "d_" + device.did },
        hover: { opacity: on ? 1 : 0.94, lift: 1 }
    });
    nodes.push({
        text: device.name || "设备", at: [x + 15, y + 27], size: 14, weight: 600,
        color: fg, max_width: TILE_W - 46
    });

    if (light) {
        nodes.push({
            text: pct + "%", at: [x + TILE_W - 14, y + 27], size: 12, align: "right",
            color: on ? "$bg" : "$muted"
        });
        // 轨道与滑块头由宿主绘制，这里只给命中区和当前值，保证拖动跟手。
        nodes.push({
            rect: [x + 14, y + 42, TILE_W - 28, 18], r: 0, fill: "$bg", opacity: 0.01,
            slide: true, value: pct / 100,
            hit: { action: "b_" + device.did }
        });
    } else {
        nodes.push({
            text: on ? "开着" : "关着", at: [x + 15, y + 52], size: 12,
            color: on ? "$bg" : "$muted"
        });
    }
    return light;
}

function buildCanvas(st) {
    var nodes = [];
    if (!st) return { height: 48, nodes: nodes };

    var y = sceneRow(st, 0, nodes);
    var devices = orderDevices(st.devices);
    var col = 0;
    var rowTop = y;
    var maxH = TILE_H;

    for (var i = 0; i < devices.length; i++) {
        var device = devices[i];
        if (device.kind === "ac") {
            if (col === 1) { y = rowTop + TILE_H + GAP_Y; col = 0; }
            y = acCard(device, y, nodes);
            rowTop = y;
            maxH = 0;
            continue;
        }
        var x = col === 0 ? 0 : TILE_W + GAP_X;
        tile(device, x, y, nodes);
        if (col === 1) {
            y = rowTop + TILE_H + GAP_Y;
            rowTop = y;
            col = 0;
        } else {
            col = 1;
        }
    }
    if (col === 1) y = rowTop + TILE_H;

    var content = Math.max(48, Math.round(y));
    if (content <= 360) {
        return { height: content, nodes: nodes };
    }
    // 超过画布上限时固定高度并让内容上下滚动，滚轮移动，点击区随之移动。
    return {
        height: 360,
        nodes: [{
            clip: [0, 0, WIDTH, 360],
            scroll: { axis: "y", content: content },
            group: nodes
        }]
    };
}

function setValue(st, did, key, value) {
    var device = findDevice(st, did);
    if (!device) return;
    device.values = device.values || {};
    device.values[key] = value;
}

function summary(st) {
    var on = 0;
    var lights = 0;
    var total = 0;
    if (st) {
        total = st.devices.length;
        for (var i = 0; i < st.devices.length; i++) {
            if (isOn(st.devices[i])) on++;
            if (hasCap(st.devices[i], "brightness")) lights++;
        }
    }
    return {
        state: on > 0 ? "running" : "paused",
        label: "米家",
        summary: total ? (on + " / " + total + " 台开着") : "等待连接",
        tags: lights ? [total + " 台设备", lights + " 盏可调光"] : [total + " 台设备"]
    };
}

function render(input, st) {
    return {
        status: summary(st),
        canvas: buildCanvas(st),
        storage: { state: st, meta: input.storage && input.storage.meta }
    };
}

function refresh(input) {
    return render(input, currentState(input));
}

function action(input) {
    var act = input.action || {};
    var id = act.id || "";
    var st = clone(currentState(input));

    if (act.lastWrite && st) {
        // 写入成功：保持乐观更新后的画面，等下一次 refresh 校正。
        return render(input, st);
    }
    if (!st) return render(input, st);

    if (id.indexOf("s_") === 0) {
        return {
            status: summary(st),
            canvas: buildCanvas(st),
            request: { key: "scene", method: "POST", body: { id: id.slice(2) } },
            storage: { state: st, meta: input.storage && input.storage.meta }
        };
    }

    if (id.indexOf("t_") === 0) {
        var rest = id.slice(2);
        var up = rest.slice(-3) === "_up";
        var did = rest.slice(0, -3);
        var device = findDevice(st, did);
        if (!device) return render(input, st);
        var temp = Number(device.values && device.values.target_temp);
        if (!(temp >= 16)) temp = 26;
        temp = Math.round(temp) + (up ? 1 : -1);
        if (temp < 16) temp = 16;
        if (temp > 30) temp = 30;
        setValue(st, did, "target_temp", temp);
        return {
            status: summary(st),
            canvas: buildCanvas(st),
            request: { key: "control", method: "POST", body: { did: did, model: device.model, set: { target_temp: temp } } },
            storage: { state: st, meta: input.storage && input.storage.meta }
        };
    }

    if (id.indexOf("d_") === 0) {
        var ddid = id.slice(2);
        var target = findDevice(st, ddid);
        if (!target) return render(input, st);
        var next = !isOn(target);
        setValue(st, ddid, "on", next);
        return {
            status: summary(st),
            canvas: buildCanvas(st),
            request: { key: "control", method: "POST", body: { did: ddid, model: target.model, set: { on: next } } },
            storage: { state: st, meta: input.storage && input.storage.meta }
        };
    }

    if (id.indexOf("b_") === 0) {
        var at = id.indexOf("@");
        if (at === -1) return render(input, st);
        var bdid = id.slice(2, at);
        var v = parseFloat(id.slice(at + 1));
        if (!(v >= 0 && v <= 1)) return render(input, st);
        var pct = clampPct(v * 100);
        setValue(st, bdid, "brightness", pct);
        if (pct > 0) setValue(st, bdid, "on", true);
        var meta = (input.storage && input.storage.meta) || {};
        var now = Date.now();
        var key = "b_" + bdid;
        var out = { status: summary(st), canvas: buildCanvas(st), storage: { state: st, meta: meta } };
        if (!(meta[key] && now - meta[key] < SLIDE_MS)) {
            meta[key] = now;
            var dev = findDevice(st, bdid);
            out.request = { key: "control", method: "POST", body: { did: bdid, model: dev && dev.model, set: { brightness: pct } } };
        }
        return out;
    }

    return render(input, st);
}