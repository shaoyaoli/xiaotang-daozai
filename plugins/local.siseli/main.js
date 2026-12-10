// 岛仔「光伏」插件 · 主入口
// 数据来自本机桥：http://127.0.0.1:48770/state（H:\SiseliBridge\siseli_bridge.py）
// 逆变器：安徽海尚 HE200-6500-T。云端 5 分钟一条记录，桥每分钟拉一次，附带近 4 小时曲线。
//
// 版式与配色完全照岛仔「系统性能」页：同一套玻璃卡（暗底 + 主色 3.5% 渐隐 + 主色细描边）、
// 同一套字（标签 10 Regular / 大读数 26 Bold / 副行 9.5 / 脚注 8.5），块状排布照 CPU、显卡、
// 内存、磁盘、网络那样一格一格来。五个板块：发电、电池、市电、负载、四路合集。

var W = 387;
var GAP = 7;
var CARD_H = 134;
var STRIP_Y = CARD_H + GAP;
var STRIP_H = 58;
var BIG_Y = STRIP_Y + STRIP_H + GAP;
var BIG_H = 146;
var VIEW = 356;

// 系统性能页的取色（src/performance_ui.rs 里的常量，原样搬过来）
var SURFACE = "#181A1E";
var INK = "#ECF0F4";
var MUTED = "#969EA8";
var FAINT = "#626872";
var HOT = "#FF8066";
var C_PV = "#63DACF";   // 处理器那支青
var C_BATT = "#E9BD75"; // 内存那支琥珀
var C_GRID = "#6EB2FA"; // 网络那支蓝
var C_LOAD = "#AB9CF5"; // 显卡那支紫

function parseState(source) {
    if (!source || source.status !== "ready" || !source.text) return null;
    try {
        var s = JSON.parse(source.text);
        if (!s || typeof s !== "object") return null;
        if (!s.energy && !s.battery) return null;
        return s;
    } catch (e) {
        return null;
    }
}

function n(v, d) {
    var x = Number(v);
    return isFinite(x) ? x : (d === undefined ? 0 : d);
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

// #RRGGBB + 0..1 透明度 → #RRGGBBAA
function a(hex, al) {
    var v = Math.round(clamp(al, 0, 1) * 255);
    var t = (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
    return hex + t;
}

// 功率：日常在 0.7~4 kW 之间，两位小数最合适
function fmtKw(kw) {
    var x = Math.abs(kw);
    if (x >= 10) return kw.toFixed(1);
    return kw.toFixed(2);
}

function signed(kw, dash) {
    if (Math.abs(kw) < 0.005) return "0.00";
    return (kw < 0 ? "−" : "+") + Math.abs(kw).toFixed(2);
}

function fmtKwh(v) {
    if (!(v >= 0)) return "--";
    if (v >= 1000) return (v / 1000).toFixed(2) + " MWh";
    if (v >= 100) return v.toFixed(1);
    return v.toFixed(2);
}

function clockOf(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso || "");
    if (!m) return "";
    var utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    var d = new Date(utc + 8 * 3600 * 1000);
    var hh = d.getUTCHours();
    var mm = d.getUTCMinutes();
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
}

function agoOf(sec) {
    var s = n(sec, 0);
    if (s < 90) return "刚刚";
    if (s < 3600) return Math.round(s / 60) + " 分钟前";
    return Math.round(s / 3600) + " 小时前";
}

// ---------------------------------------------------------------- 玻璃卡
// 系统性能的 overview_card_frame：暗底一块、主色从上到下 0→3.5% 的染色、一圈 1 点主色细边。
function card(nodes, x, y, w, h, color, r) {
    var rad = r === undefined ? 11 : r;
    nodes.push({ rect: [x, y, w, h], r: rad, fill: SURFACE });
    nodes.push({
        rect: [x, y, w, h], r: rad,
        fill: { linear: [[x, y], [x, y + h]], stops: [[0, a(color, 0)], [1, a(color, 0.035)]] }
    });
    nodes.push({ rect: [x + 0.5, y + 0.5, w - 1, h - 1], r: rad - 0.5, stroke: a(color, 0.16), width: 1 });
}

// 标签：颜色小圆点 + 10 号常规字，跟系统性能卡头一模一样
function head(nodes, x, y, w, label, color) {
    nodes.push({ circle: [x + 12, y + 15, 2.4], fill: color });
    nodes.push({ text: label, at: [x + 19, y + 18], size: 10, weight: 400, fill: MUTED });
}

function note(nodes, right, y, text, color) {
    nodes.push({ text: text, at: [right, y], size: 8.5, weight: 400, align: "right", fill: color || FAINT });
}

// 大读数：26 号粗体 + 11 号单位
function big(nodes, x, y, text, unit, color) {
    var w = estimate(text, 26, 700);
    nodes.push({ text: text, at: [x, y], size: 26, weight: 700, fill: color || INK });
    if (unit) nodes.push({ text: unit, at: [x + w + 5, y], size: 11, weight: 600, fill: MUTED });
    return w;
}

// 数字按 0.6 个字宽、小数点 0.3 估宽，只用来给单位定位
function estimate(text, size, weight) {
    var w = 0;
    for (var i = 0; i < text.length; i++) {
        var c = text.charCodeAt(i);
        if (c > 127) w += size;
        else if (c === 46) w += size * 0.3;
        else if (c === 45 || c === 43) w += size * 0.58;
        else w += size * 0.6;
    }
    return w * (weight >= 700 ? 1.02 : 1);
}

// 一条曲线：先向基线渐隐的面积，再叠霓虹三层（宽光 / 中光 / 亮芯）
function line(nodes, values, rect, maxAbs, color, width, fillAlpha, symmetric) {
    var nv = values ? values.length : 0;
    if (nv < 2) return null;
    var x0 = rect[0];
    var y0 = rect[1];
    var w = rect[2];
    var h = rect[3];
    var base = symmetric ? y0 + h / 2 : y0 + h;
    var half = symmetric ? h / 2 - 1.5 : h - 1.5;
    var step = w / (nv - 1);
    var pts = [];
    for (var i = 0; i < nv; i++) {
        var f = clamp(n(values[i], 0) / maxAbs, -1, 1);
        pts.push([x0 + i * step, base - half * f]);
    }
    if (fillAlpha > 0) nodes.push({ points: pts, area: base, fill: a(color, fillAlpha) });
    if (width > 0) {
        nodes.push({ points: pts, stroke: a(color, 0.06), width: width * 4.5 });
        nodes.push({ points: pts, stroke: a(color, 0.16), width: width * 2.2 });
        nodes.push({ points: pts, stroke: color, width: width, cap: "round" });
    }
    return pts[pts.length - 1];
}

// 刻度：取 70 分位再放大，个别尖峰顶到边，正常波动铺满画布
function scaleOf(values, floor) {
    var abs = [];
    for (var i = 0; i < values.length; i++) abs.push(Math.abs(n(values[i], 0)));
    if (!abs.length) return floor;
    abs.sort(function (p, q) { return p - q; });
    var p70 = abs[Math.min(abs.length - 1, Math.floor(abs.length * 0.7))];
    return Math.max(floor, p70 * 1.8);
}

function seriesOf(st) {
    var sp = (st && st.spark) || {};
    var pv = [];
    var pvm = sp.pv || [];
    for (var i = 0; i < pvm.length; i++) pv.push(n(pvm[i], 0) / 1000);
    var load = sp.load || [];
    var grid = sp.grid || [];
    // 电池功率 = 负载 − 光伏 + 市电。市电为负（取电）时电池出力更多，为正（送电）时充电更快。
    // 这台机器的 BMS 没接线，逆变器不上报电池电流，只能按功率平衡算。
    var batt = [];
    for (var j = 0; j < load.length && j < grid.length && j < pv.length; j++) {
        batt.push(n(load[j], 0) - pv[j] + n(grid[j], 0));
    }
    return { pv: pv, load: load, grid: grid, batt: batt };
}

// ---------------------------------------------------------------- 画布
function buildCanvas(st) {
    var nodes = [];
    if (!st) {
        card(nodes, 0, 0, W, 96, C_PV, 14);
        nodes.push({ text: "光伏", at: [16, 30], size: 12, weight: 600, fill: INK });
        nodes.push({ text: "本机桥未连接", at: [16, 56], size: 12, fill: MUTED });
        nodes.push({
            text: "启动 H:\\SiseliBridge\\siseli_bridge.py 后再刷新",
            at: [16, 78], size: 10, fill: FAINT, max_width: W - 32
        });
        return { height: 96, nodes: nodes };
    }

    var soc = n(st.battery && st.battery.soc, 0);
    var battV = n(st.battery && st.battery.voltage, 0);
    var pvKw = n(st.pv && st.pv.power, 0) / 1000;
    var pvV = n(st.pv && st.pv.voltage, 0);
    var pvA = n(st.pv && st.pv.current, 0);
    var loadKw = n(st.load && st.load.powerKw, 0);
    var loadV = n(st.load && st.load.voltage, 0);
    var loadA = n(st.load && st.load.current, 0);
    var loadVa = n(st.load && st.load.apparent, 0);
    var loadPct = n(st.load && st.load.percent, 0);
    var gridKw = n(st.grid && st.grid.powerKw, 0);
    var gridV = n(st.grid && st.grid.voltage, 0);
    var gridA = n(st.grid && st.grid.current, 0);
    var hz = n(st.grid && st.grid.frequency, 0);
    var invT = n(st.temperature && st.temperature.inverter, 0);
    var fan = n(st.temperature && st.temperature.fan, 0);
    var day = n(st.energy && st.energy.day, 0);
    var month = n(st.energy && st.energy.month, 0);
    var total = n(st.energy && st.energy.total, 0);
    var stale = !!st.stale;
    var low = soc > 0 && soc < 25;
    // 市电：负 = 从电网取电，正 = 往电网送电（读了几百条记录核对过功率平衡）
    var battKw = loadKw - pvKw + gridKw;
    var spark = seriesOf(st);
    var clock = clockOf(st.updatedAt);
    var colW = (W - GAP * 2) / 3;

    // ---- 1 发电功率
    var x = 0;
    card(nodes, x, 0, colW, CARD_H, C_PV);
    head(nodes, x, 0, colW, "发电功率", C_PV);
    big(nodes, x + 11, 54, pvKw.toFixed(2), "kW", pvKw > 0.01 ? INK : MUTED);
    nodes.push({
        text: pvKw > 0.01 ? pvV.toFixed(0) + " V · " + pvA.toFixed(1) + " A" : "夜间 · 无输入",
        at: [x + 11, 70], size: 9.5, fill: MUTED, max_width: colW - 20
    });
    line(nodes, spark.pv, [x + 10, 78, colW - 20, 30], Math.max(0.5, scaleOf(spark.pv, 0.5)), C_PV, 1.1, 0.18, false);
    nodes.push({ text: "今日发电", at: [x + 11, 122], size: 8.5, fill: MUTED });
    nodes.push({ text: fmtKwh(day) + " kWh", at: [x + colW - 10, 122], size: 8.5, weight: 700, align: "right", fill: INK });

    // ---- 2 电池功率
    x = colW + GAP;
    var battIdle = Math.abs(battKw) < 0.05;
    card(nodes, x, 0, colW, CARD_H, C_BATT);
    head(nodes, x, 0, colW, "电池功率", C_BATT);
    note(nodes, x + colW - 10, 18, "SOC " + Math.round(soc) + "%", low ? HOT : FAINT);
    big(nodes, x + 11, 54, battIdle ? "0.00" : signed(battKw), "kW", INK);
    nodes.push({
        text: battIdle ? "待机" : (battKw > 0 ? "放电中" : "充电中"),
        at: [x + 11, 70], size: 9.5, fill: MUTED, max_width: colW - 20
    });
    // 放电在零线以上，充电在零线以下
    line(nodes, spark.batt, [x + 10, 78, colW - 20, 30], scaleOf(spark.batt, 0.6), C_BATT, 1.1, 0.18, true);
    nodes.push({ text: "电池电压", at: [x + 11, 122], size: 8.5, fill: MUTED });
    nodes.push({ text: battV.toFixed(1) + " V", at: [x + colW - 10, 122], size: 8.5, weight: 700, align: "right", fill: INK });

    // ---- 3 A 相市电功率
    x = (colW + GAP) * 2;
    card(nodes, x, 0, colW, CARD_H, C_GRID);
    head(nodes, x, 0, colW, "A 相市电", C_GRID);
    note(nodes, x + colW - 10, 18, hz.toFixed(2) + " Hz", FAINT);
    big(nodes, x + 11, 54, Math.abs(gridKw) < 0.005 ? "0.00" : signed(gridKw), "kW", INK);
    nodes.push({
        text: gridKw < -0.005 ? "从电网取电" : (gridKw > 0.005 ? "往电网送电" : "不取不送"),
        at: [x + 11, 70], size: 9.5, fill: MUTED, max_width: colW - 20
    });
    line(nodes, spark.grid, [x + 10, 78, colW - 20, 30], scaleOf(spark.grid, 0.6), C_GRID, 1.1, 0.18, true);
    nodes.push({ text: "电网电压", at: [x + 11, 122], size: 8.5, fill: MUTED });
    nodes.push({ text: gridV.toFixed(0) + " V", at: [x + colW - 10, 122], size: 8.5, weight: 700, align: "right", fill: INK });

    // ---- 4 A 相负载功率（窄条，照磁盘、网络那两张卡）
    var sy = STRIP_Y;
    card(nodes, 0, sy, W, STRIP_H, C_LOAD);
    head(nodes, 0, sy, W, "A 相负载功率", C_LOAD);
    note(nodes, W - 10, sy + 18, loadA.toFixed(1) + " A · " + loadV.toFixed(0) + " V", FAINT);
    nodes.push({ text: fmtKw(loadKw), at: [11, sy + 44], size: 18, weight: 700, fill: INK });
    nodes.push({
        text: "kW", at: [11 + estimate(fmtKw(loadKw), 18, 700) + 4, sy + 44],
        size: 9.5, weight: 600, fill: MUTED
    });
    note(nodes, W - 10, sy + 44, "近 4 小时峰值 " + fmtKw(Math.max.apply(null, spark.load.concat([0]))) + " kW", FAINT);
    // 底部一根细玻璃条：负载占额定 6.5 kW 的比例
    var bw = W - 22;
    var lit = clamp(loadKw / 6.5, 0, 1) * bw;
    nodes.push({ rect: [11, sy + 50, bw, 3.5], r: 1.75, fill: a(C_LOAD, 0.1) });
    if (lit > 2) {
        nodes.push({ rect: [11, sy + 50, lit, 3.5], r: 1.75, fill: C_LOAD });
        nodes.push({ rect: [11, sy + 50, lit, 3.5], r: 1.75, fill: { linear: [[11, sy + 50], [11 + lit, sy + 50]], stops: [[0, a(C_LOAD, 0.15)], [1, "#FFFFFF40"]] } });
    }

    // ---- 5 四路功率合集
    var by = BIG_Y;
    var all = spark.load.concat(spark.batt, spark.grid, spark.pv);
    var bigMax = Math.max(0.8, Math.ceil(Math.max.apply(null, all.map(Math.abs)) * 1.06 * 10) / 10);
    card(nodes, 0, by, W, BIG_H, C_PV);
    head(nodes, 0, by, W, "四路功率", C_PV);
    note(nodes, W - 10, by + 18, (clock ? clock + " · " : "") + "近 4 小时 · ±" + bigMax.toFixed(1) + " kW", FAINT);

    var legend = [
        ["发电", C_PV, fmtKw(pvKw)],
        ["电池", C_BATT, battIdle ? "0.00" : signed(battKw)],
        ["市电", C_GRID, signed(gridKw)],
        ["负载", C_LOAD, fmtKw(loadKw)]
    ];
    var spread = (W - 20) / legend.length;
    for (var g = 0; g < legend.length; g++) {
        var lx = 10 + spread * g;
        nodes.push({ circle: [lx + 2.5, by + 34, 2.4], fill: legend[g][1] });
        nodes.push({ text: legend[g][0], at: [lx + 8, by + 37], size: 8.5, fill: MUTED });
        nodes.push({ text: legend[g][2], at: [lx + 30, by + 37], size: 8.5, weight: 700, fill: INK });
    }

    var plot = [10, by + 44, W - 20, 74];
    var midY = plot[1] + plot[3] / 2;
    nodes.push({ line: [plot[0], midY, plot[0] + plot[2], midY], stroke: a(INK, 0.1), width: 1, dash: [3, 4] });

    // 负载和市电互为镜像，负载先画垫底，发电放最后一条压上来
    var palette = [C_LOAD, C_GRID, C_BATT, C_PV];
    var rows = [spark.load, spark.grid, spark.batt, spark.pv];
    var tail = [];
    for (var r = 0; r < rows.length; r++) {
        var end = line(nodes, rows[r], plot, bigMax, palette[r], 1.6, 0, true);
        if (end) tail.push([end, palette[r]]);
    }
    for (var t = 0; t < tail.length; t++) {
        nodes.push({ circle: [tail[t][0][0], tail[t][0][1], 2.4], fill: tail[t][1] });
    }

    nodes.push({
        text: "电池 = 负载 − 发电 + 市电（未接 BMS，按功率平衡推算）· 机温 " +
            Math.round(invT) + "℃ · 风扇 " + Math.round(fan) + "%",
        at: [10, by + 136], size: 8.5, fill: FAINT, max_width: W - 20
    });

    if (stale) {
        nodes.push({
            text: "数据已 " + agoOf(st.ageSeconds) + "未更新", at: [W - 10, STRIP_Y + 30],
            size: 8.5, align: "right", fill: HOT, max_width: W - 30
        });
    }

    return {
        height: VIEW,
        nodes: [{
            clip: [0, 0, W, VIEW],
            scroll: { axis: "y", content: Math.max(VIEW, BIG_Y + BIG_H) },
            group: nodes
        }]
    };
}

// ---------------------------------------------------------------- 摘要
function summaryText(st) {
    if (!st) return { state: "offline", label: "光伏", summary: "本机桥未连接", tags: ["未连接"] };
    var soc = Math.round(n(st.battery && st.battery.soc, 0));
    var pv = n(st.pv && st.pv.power, 0) / 1000;
    var load = n(st.load && st.load.powerKw, 0);
    var grid = n(st.grid && st.grid.powerKw, 0);
    var batt = load - pv + grid;
    var day = n(st.energy && st.energy.day, 0);
    var bits = [];
    if (pv > 0.05) bits.push("发电 " + fmtKw(pv));
    if (batt > 0.05) bits.push("放电 " + fmtKw(batt));
    else if (batt < -0.05) bits.push("充电 " + fmtKw(-batt));
    if (grid < -0.05) bits.push("取电 " + fmtKw(-grid));
    else if (grid > 0.05) bits.push("送电 " + fmtKw(grid));
    bits.push("电池 " + soc + "%");
    return {
        state: st.stale ? "paused" : "running",
        label: "光伏",
        summary: bits.join(" · "),
        tags: ["今日 " + fmtKwh(day), st.stale ? agoOf(st.ageSeconds) : "5 分钟一采"]
    };
}

function refresh(input) {
    var st = parseState(input.source);
    return {
        status: summaryText(st),
        canvas: buildCanvas(st),
        storage: { state: st }
    };
}

function action(input) {
    // 只读页：点击只做一次重绘
    var st = parseState(input.source) || ((input.storage && input.storage.state) || null);
    return { status: summaryText(st), canvas: buildCanvas(st), storage: { state: st } };
}