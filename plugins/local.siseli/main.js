// 岛仔「光伏」插件 · 主入口
// 数据来自本机桥：http://127.0.0.1:48770/state（H:\SiseliBridge\siseli_bridge.py）
// 逆变器：安徽海尚 HE200-6500-T。云端 5 分钟一条记录，桥每分钟拉一次，带当天 00:00 起的 24 小时序列。
//
// 版式照岛仔「系统性能」：上面一排可选页签（发电 / 电池 / 市电 / 负载 / 四路），每个页签带当前读数，
// 点哪张下面详情就换成哪条曲线。配色、字级、玻璃卡的质感都照 performance_ui.rs 抄。

var W = 387;
// 页面右边那道圆形「下一页」箭头压在画布右缘上，页签条要让出这一段，否则最右那个页签点不到
var TAB_W = 377;
var TAB_H = 50;
var TAB_GAP = 5;
var BODY_Y = TAB_H + 7;
var BODY_H = 291;
var VIEW = 350;

// 系统性能页的取色（src/performance_ui.rs 的常量，原样搬过来）
var SURFACE = "#181A1E";
var RAISED = "#24272D";
var INK = "#ECF0F4";
var MUTED = "#969EA8";
var FAINT = "#626872";
var GRID = "#2C3037";   // 系统性能里所有分隔线都用它，比白线淡得多
var HOT = "#FF8066";
var C_PV = "#63DACF";   // 处理器那支青
var C_BATT = "#E9BD75"; // 内存那支琥珀
var C_GRID = "#6EB2FA"; // 网络那支蓝
var C_LOAD = "#AB9CF5"; // 显卡那支紫

var RATED = 6.5; // HE200-6500-T 额定 6.5 kW，环形表按它算占比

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

function a(hex, al) {
    var v = Math.round(clamp(al, 0, 1) * 255);
    var t = (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
    return hex + t;
}

function fmtKw(kw) {
    var x = Math.abs(kw);
    if (x >= 10) return kw.toFixed(1);
    return kw.toFixed(2);
}

function signed(kw) {
    if (Math.abs(kw) < 0.005) return "0.00";
    return (kw < 0 ? "−" : "+") + Math.abs(kw).toFixed(2);
}

function fmtKwh(v) {
    if (!(v >= 0)) return "--";
    if (v >= 1000) return (v / 1000).toFixed(2) + " MWh";
    if (v >= 100) return v.toFixed(1);
    return v.toFixed(2);
}

function hm(ts) {
    var d = new Date((ts + 8 * 3600) * 1000);
    var hh = d.getUTCHours();
    var mm = d.getUTCMinutes();
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
}

// 当天零点起的秒数 → HH:MM（探针用）
function hmOf(sec) {
    var s = Math.max(0, n(sec, 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
}

function clockOf(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso || "");
    if (!m) return "";
    var utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    return hm(utc / 1000);
}

function agoOf(sec) {
    var s = n(sec, 0);
    if (s < 90) return "刚刚";
    if (s < 3600) return Math.round(s / 60) + " 分钟前";
    return Math.round(s / 3600) + " 小时前";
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

// ---------------------------------------------------------------- 基础件
// 系统性能的玻璃卡：暗底 + 主色自上而下 0→3.5% 的染色 + 一圈 1 点主色细边
function card(nodes, x, y, w, h, color, r, stroke) {
    var rad = r === undefined ? 11 : r;
    nodes.push({ rect: [x, y, w, h], r: rad, fill: SURFACE });
    nodes.push({
        rect: [x, y, w, h], r: rad,
        fill: { linear: [[x, y], [x, y + h]], stops: [[0, a(color, 0)], [1, a(color, 0.035)]] }
    });
    nodes.push({ rect: [x + 0.5, y + 0.5, w - 1, h - 1], r: rad - 0.5, stroke: a(color, stroke === undefined ? 0.16 : stroke), width: 1 });
}

// 坐标保留一位小数：宿主对插件输出有 64 KiB 上限，多点曲线很容易超
function r1(v) {
    return Math.round(v * 10) / 10;
}

// 一条曲线：向基线渐隐的面积（顶部带色、到基线全透明）+ 三层霓虹，线芯按系统性能再加一点白
function line(nodes, pts, areaBase, color, width, grad, glow) {
    if (!pts || pts.length < 2) return null;
    if (areaBase !== null && areaBase !== undefined && grad) {
        nodes.push({ points: pts, area: areaBase, fill: grad });
    }
    if (glow !== false) {
        nodes.push({ points: pts, stroke: a(color, 0.035), width: width * 4.2 });
        nodes.push({ points: pts, stroke: a(color, 0.1), width: width * 2 });
    }
    nodes.push({ points: pts, stroke: mix(color, "#FFFFFF", 0.16), width: width, cap: "round" });
    return pts[pts.length - 1];
}

// 序列 → 点（x 按当天 0~24 时铺满，曲线只画到此刻）
function project(series, ts, rect, maxAbs, symmetric) {
    var x0 = rect[0];
    var y0 = rect[1];
    var w = rect[2];
    var h = rect[3];
    var base = symmetric ? y0 + h / 2 : y0 + h;
    var half = symmetric ? h / 2 - 2 : h - 2;
    var pts = [];
    for (var i = 0; i < series.length && i < ts.length; i++) {
        var f = clamp(n(series[i], 0) / maxAbs, -1, 1);
        pts.push([r1(x0 + w * (ts[i] / 86400)), r1(base - half * f)]);
    }
    return { pts: pts, base: base };
}

function peakOf(series) {
    var m = 0;
    for (var i = 0; i < series.length; i++) m = Math.max(m, Math.abs(n(series[i], 0)));
    return m;
}

function spanOf(series) {
    var lo = 0;
    var hi = 0;
    for (var i = 0; i < series.length; i++) {
        var v = n(series[i], 0);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
    }
    var pad = Math.max(0.3, Math.max(-lo, hi) * 0.12);
    return { lo: lo - pad, hi: hi + pad };
}

// 页签里那条压到 14 点高的小曲线
function sparkPts(ts, series, rect, maxAbs) {
    var m = ts.length;
    var step = Math.max(1, Math.floor(m / 26));
    var out = [];
    for (var i = 0; i < m; i += step) {
        var f = clamp(n(series[i], 0) / maxAbs, -1, 1);
        out.push([r1(rect[0] + rect[2] * (ts[i] / 86400)), r1(rect[1] + rect[3] / 2 - (rect[3] / 2 - 1) * f)]);
    }
    return out;
}

// ---------------------------------------------------------------- 画布
function buildCanvas(st, sel, probe) {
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
    var battKw = n(st.battery && st.battery.powerKw, 0);
    var pvKw = n(st.pv && st.pv.power, 0) / 1000;
    var pvV = n(st.pv && st.pv.voltage, 0);
    var pvA = n(st.pv && st.pv.current, 0);
    var loadKw = n(st.load && st.load.powerKw, 0);
    var loadV = n(st.load && st.load.voltage, 0);
    var loadA = n(st.load && st.load.current, 0);
    var loadVa = n(st.load && st.load.apparent, 0);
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
    var clock = clockOf(st.updatedAt);
    var today = st.today || {};
    // 云端时间戳是 UTC 秒，要换算成「当天 0 点起的秒数」才能落在 0~24 时的横轴上
    var startTs = n(today.startTs, 0);
    var ts = [];
    var raw = today.ts || [];
    for (var i = 0; i < raw.length; i++) {
        var off = n(raw[i], 0) - startTs;
        if (off >= 0 && off <= 86400) ts.push(off);
    }
    var S = {
        pv: today.pv || [],
        batt: today.batt || [],
        grid: today.grid || [],
        load: today.load || [],
        soc: today.soc || []
    };

    // 设备夜间偶发把「当日发电」清零，用曲线积分兜底，避免今日发电突然掉成 0
    var dayCalc = 0;
    var pairs = Math.min(ts.length, (S.pv || []).length);
    for (var k = 1; k < pairs; k++) {
        var dts = ts[k] - ts[k - 1];
        if (dts <= 0 || dts > 900) dts = 300;
        dayCalc += (n(S.pv[k], 0) + n(S.pv[k - 1], 0)) / 2 * dts / 3600;
    }
    if (day < 0.05 && dayCalc > 0.3) day = dayCalc;

    var metrics = [
        {
            key: "pv", name: "发电", color: C_PV, series: S.pv, cur: pvKw, text: fmtKw(pvKw),
            big: pvKw.toFixed(2), unit: "kW", signed: false, symmetric: false,
            sub: pvKw > 0.01 ? pvV.toFixed(0) + " V · " + pvA.toFixed(1) + " A" : "夜间 · 无输入",
            rows: [["今日发电", fmtKwh(day) + " kWh"], ["本月", fmtKwh(month) + " kWh"], ["累计", fmtKwh(total) + " kWh"]],
            pct: pvKw / RATED
        },
        {
            key: "batt", name: "电池", color: C_BATT, series: S.batt, cur: battKw, text: signed(battKw),
            big: Math.abs(battKw) < 0.005 ? "0.00" : signed(battKw), unit: "kW", signed: true, symmetric: true,
            sub: Math.abs(battKw) < 0.05 ? "待机" : (battKw > 0 ? "放电中" : "充电中"),
            rows: [["电池电压", battV.toFixed(1) + " V"], ["SOC", Math.round(soc) + "%"], ["循环功率", fmtKw(Math.abs(battKw)) + " kW"]],
            pct: soc / 100
        },
        {
            key: "grid", name: "市电", color: C_GRID, series: S.grid, cur: gridKw, text: signed(gridKw),
            big: Math.abs(gridKw) < 0.005 ? "0.00" : signed(gridKw), unit: "kW", signed: true, symmetric: true,
            sub: gridKw < -0.005 ? "从电网取电" : (gridKw > 0.005 ? "往电网送电" : "不取不送"),
            rows: [["电网电压", gridV.toFixed(0) + " V"], ["电网电流", gridA.toFixed(2) + " A"], ["频率", hz.toFixed(2) + " Hz"]],
            pct: Math.abs(gridKw) / RATED
        },
        {
            key: "load", name: "负载", color: C_LOAD, series: S.load, cur: loadKw, text: fmtKw(loadKw),
            big: fmtKw(loadKw), unit: "kW", signed: false, symmetric: false,
            sub: loadA.toFixed(1) + " A · " + loadVa.toFixed(0) + " VA",
            rows: [["负载电压", loadV.toFixed(0) + " V"], ["负载电流", loadA.toFixed(2) + " A"], ["视在功率", loadVa.toFixed(0) + " VA"]],
            pct: loadKw / RATED
        },
        {
            key: "all", name: "四路", color: C_PV, series: null, cur: null, text: "四路",
            big: null, unit: "", signed: false, symmetric: true, sub: "", rows: [], pct: 0
        }
    ];

    var index = 0;
    for (var m = 0; m < metrics.length; m++) if (metrics[m].key === sel) index = m;
    var pick = metrics[index];

    // ---- 页签条：选中那块是 RAISED 实底 + 主色细边，没选中的完全透明（照系统性能）
    var tabW = (TAB_W - TAB_GAP * 4) / 5;
    for (var k = 0; k < metrics.length; k++) {
        var mt = metrics[k];
        var tx = k * (tabW + TAB_GAP);
        var on = k === index;
        var tabColor = mt.key === "all" ? C_PV : mt.color;
        if (on) {
            nodes.push({ rect: [tx, 0, tabW, TAB_H], r: 9, fill: RAISED, stroke: a(tabColor, 0.5), width: 1 });
            nodes.push({ line: [tx + 12, TAB_H - 1, tx + tabW - 12, TAB_H - 1], stroke: a(tabColor, 0.7), width: 1.2 });
        }
        nodes.push({ circle: [tx + 9, 12, 2.2], fill: tabColor });
        nodes.push({ text: mt.name, at: [tx + 15, 15], size: 9, fill: mix(MUTED, INK, on) });
        nodes.push({
            text: mt.key === "all" ? "四条曲线" : mt.text,
            at: [tx + 8, 33], size: mt.key === "all" ? 9.5 : 12.5, weight: 700, fill: INK, max_width: tabW - 12
        });
        if (ts.length > 2) {
            // 四路没有自己的序列，用负载的形状占一个位，让五张页签节点数一致
            var sparkSeries = mt.series || S.load;
            var selfMax = Math.max(0.3, peakOf(sparkSeries));
            var sp = sparkPts(ts, sparkSeries, [tx + 7, 37, tabW - 14, 7], selfMax);
            nodes.push({
                points: sp, area: 44,
                fill: { linear: [[0, 37], [0, 44]], stops: [[0, a(tabColor, 0.3 * (on ? 1 : 0))], [1, a(tabColor, 0)]] }
            });
            nodes.push({ points: sp, stroke: a(tabColor, 0.5 + 0.5 * (on ? 1 : 0)), width: 1, cap: "round" });
        }
        nodes.push({ id: "tab-" + mt.key, rect: [tx, 0, tabW, TAB_H], r: 9, fill: "#FFFFFF06", hit: { action: "sel-" + mt.key } });
    }

    // ---- 详情：左右两栏，分隔线不另画，直接借用曲线左边界那根 00 时刻竖线
    var by = BODY_Y;
    var color = pick.key === "all" ? C_PV : pick.color;
    nodes.push({
        text: (clock ? clock + " · " : "") + "今日 24 小时", at: [W - 2, by + 18],
        size: 8.5, align: "right", fill: stale ? HOT : FAINT
    });

    // 探针：拖曲线底部那个滑块能定到任意一个 5 分钟点位，左栏跟着换成那一点的读数
    var probeRatio = (typeof probe === "number" && isFinite(probe) && probe >= 0) ? clamp(probe, 0, 1) : -1;
    var pIdx = (probeRatio >= 0 && ts.length) ? clamp(Math.round(probeRatio * (ts.length - 1)), 0, ts.length - 1) : -1;
    var at = function (key, i) {
        var arr = S[key] || [];
        return n(arr[i], 0);
    };
    var badgeFor = function (key, v) {
        return key === "pv" ? (v > 0.01 ? "发电中" : "夜间")
            : key === "batt" ? (Math.abs(v) < 0.05 ? "待机" : (v > 0 ? "放电中" : "充电中"))
                : key === "grid" ? (v < -0.005 ? "取电中" : (v > 0.005 ? "送电中" : "不取不送"))
                    : "带载";
    };

    // 左列：环形占比在最上，下面是大读数与明细
    if (pick.key === "all") {
        var legend = [
            ["发电", C_PV, pIdx >= 0 ? fmtKw(at("pv", pIdx)) : fmtKw(pvKw)],
            ["电池", C_BATT, pIdx >= 0 ? signed(at("batt", pIdx)) : signed(battKw)],
            ["市电", C_GRID, pIdx >= 0 ? signed(at("grid", pIdx)) : signed(gridKw)],
            ["负载", C_LOAD, pIdx >= 0 ? fmtKw(at("load", pIdx)) : fmtKw(loadKw)]
        ];
        for (var g = 0; g < legend.length; g++) {
            var ry = by + 40 + g * 44;
            nodes.push({ circle: [8, ry - 4, 2.6], fill: legend[g][1] });
            nodes.push({ text: legend[g][0], at: [15, ry], size: 9, fill: MUTED });
            nodes.push({ text: legend[g][2], at: [96, ry], size: 10, weight: 700, align: "right", fill: INK });
        }
        nodes.push({
            text: pIdx >= 0 ? hmOf(ts[pIdx]) + " 点位" : "四条曲线同轴",
            at: [2, by + 268], size: 8, fill: pIdx >= 0 ? MUTED : FAINT
        });
    } else {
        var cx = 52;
        var cy = by + 50;
        var rad = 39;
        var showVal = pIdx >= 0 ? at(pick.key, pIdx) : pick.cur;
        var pv01 = clamp(pick.key === "batt"
            ? (pIdx >= 0 ? at("soc", pIdx) / 100 : soc / 100)
            : Math.abs(showVal) / RATED, 0, 1);
        nodes.push({ arc: { c: [cx, cy], r: rad, start: -90, sweep: 360 }, stroke: a(color, 0.12), width: 7 });
        if (pv01 > 0.01) {
            var sweepDeg = 360 * pv01;
            nodes.push({ arc: { c: [cx, cy], r: rad, start: -90, sweep: sweepDeg }, stroke: color, width: 7, cap: "round" });
            nodes.push({ arc: { c: [cx, cy], r: rad, start: -90, sweep: sweepDeg }, stroke: a(mix(color, "#FFFFFF", 0.45), 0.55), width: 2, cap: "round" });
        }
        nodes.push({ text: Math.round(pv01 * 100) + "%", at: [cx, cy + 5], size: 15, weight: 700, align: "center", fill: INK });
        nodes.push({ text: pick.key === "batt" ? "SOC" : "占额定", at: [cx, cy + rad + 15], size: 7.5, align: "center", fill: FAINT });

        nodes.push({ text: pIdx >= 0 ? hmOf(ts[pIdx]) : "当前", at: [2, by + 118], size: 8, fill: pIdx >= 0 ? MUTED : FAINT });
        var heroText = (pick.key === "batt" || pick.key === "grid")
            ? (Math.abs(showVal) < 0.005 ? "0.00" : signed(showVal))
            : fmtKw(showVal);
        nodes.push({ text: heroText, at: [2, by + 142], size: 19, weight: 700, fill: INK });
        var heroW = estimate(heroText, 19, 700);
        if (pick.unit) nodes.push({ text: pick.unit, at: [2 + heroW + 3, by + 142], size: 9, fill: MUTED });
        var badge = badgeFor(pick.key, showVal);
        nodes.push({ text: badge, at: [2, by + 157], size: 8, fill: pick.key === "batt" && low && pIdx < 0 ? HOT : MUTED });

        var rows = pIdx >= 0 ? [
            ["发电", fmtKw(at("pv", pIdx)) + " kW"],
            ["电池", signed(at("batt", pIdx)) + " kW"],
            ["市电", signed(at("grid", pIdx)) + " kW"],
            ["负载", fmtKw(at("load", pIdx)) + " kW"]
        ] : pick.rows;
        var rowGap = pIdx >= 0 ? 22 : 26;
        for (var r = 0; r < rows.length; r++) {
            var rowY = by + 184 + r * rowGap;
            nodes.push({ text: rows[r][0], at: [2, rowY], size: 8.5, fill: MUTED });
            nodes.push({ text: rows[r][1], at: [96, rowY], size: 9.5, weight: 700, align: "right", fill: INK });
        }
    }

    // 右列：当天 24 小时主曲线，占版面七成多
    var px = 108;
    var plotW = W - px - 4;
    var plot = [px, by + 30, plotW, 236];
    var mid = plot[1] + plot[3] / 2;

    // 竖向时刻线 0/6/12/18/24：用系统性能的分隔色，不用白线；00 那根兼作左右栏分隔
    for (var h = 0; h <= 24; h += 6) {
        var gx = plot[0] + plot[2] * (h / 24);
        nodes.push({ line: [gx, plot[1], gx, plot[1] + plot[3]], stroke: GRID, width: h === 0 ? 1 : 0.8 });
        nodes.push({ text: (h < 10 ? "0" : "") + h, at: [gx, plot[1] + plot[3] + 13], size: 8, align: h === 0 ? "left" : (h === 24 ? "right" : "center"), fill: FAINT });
    }

    var seriesList = pick.key === "all"
        ? [[S.load, C_LOAD], [S.grid, C_GRID], [S.batt, C_BATT], [S.pv, C_PV]]
        : [[pick.series, color]];
    var maxAbs = 0.5;
    for (var q = 0; q < seriesList.length; q++) maxAbs = Math.max(maxAbs, peakOf(seriesList[q][0]));
    maxAbs = Math.ceil(maxAbs * 1.1 * 10) / 10;

    if (pick.symmetric) {
        nodes.push({ line: [plot[0], mid, plot[0] + plot[2], mid], stroke: GRID, width: 0.8, dash: [3, 4] });
    }
    var lastDot = null;
    for (var s = 0; s < seriesList.length; s++) {
        var sc = seriesList[s][1];
        var pr = project(seriesList[s][0], ts, plot, maxAbs, pick.symmetric);
        var grad = pick.symmetric
            ? { linear: [[0, plot[1]], [0, plot[1] + plot[3]]], stops: [[0, a(sc, 0.20)], [0.5, a(sc, 0.015)], [1, a(sc, 0.20)]] }
            : { linear: [[0, plot[1]], [0, plot[1] + plot[3]]], stops: [[0, a(sc, 0.30)], [0.55, a(sc, 0.10)], [1, a(sc, 0)]] };
        var end = line(nodes, pr.pts, pr.base, sc, pick.key === "all" ? 0.75 : 0.65, grad, pick.key !== "all");
        if (end && s === seriesList.length - 1) lastDot = [end, sc];
    }
    if (lastDot) nodes.push({ circle: [lastDot[0][0], lastDot[0][1], 2.2], fill: lastDot[1] });

    // 探针竖线与亮点
    if (pIdx >= 0) {
        var mx = r1(plot[0] + plot[2] * (ts[pIdx] / 86400));
        nodes.push({ line: [mx, plot[1], mx, plot[1] + plot[3]], stroke: a(color, 0.45), width: 1 });
        if (pick.key !== "all") {
            var pf = clamp(at(pick.key, pIdx) / maxAbs, -1, 1);
            var pbase = pick.symmetric ? mid : plot[1] + plot[3];
            var phalf = pick.symmetric ? plot[3] / 2 - 2 : plot[3] - 2;
            var my = r1(pbase - phalf * pf);
            nodes.push({ circle: [mx, my, 4.4], fill: a(color, 0.22) });
            nodes.push({ circle: [mx, my, 2.8], fill: INK });
            nodes.push({ circle: [mx, my, 1.5], fill: color });
        }
    }

    // 曲线底部的时间滑块：按住横向拖动，按指针位置定位到当天的某个 5 分钟点位
    nodes.push({
        id: "scrub",
        rect: [r1(plot[0]), r1(plot[1] + plot[3] - 10), r1(plot[2]), 20],
        fill: "#FFFFFF06",
        slide: true,
        value: probeRatio >= 0 ? Math.round(probeRatio * 1000) / 1000 : 1,
        hit: { action: "probe" }
    });

    nodes.push({ text: (pick.symmetric ? "±" : "") + maxAbs.toFixed(1) + " kW", at: [px, by + 24], size: 8, fill: FAINT });

    // 临时探针：左上统计区一块透明热区，用来分辨"第 5 个热区不注册"还是"右侧区域点不到"
    return {
        height: VIEW,
        nodes: [{
            clip: [0, 0, W, VIEW],
            group: nodes
        }]
    };
}

function avgOf(series) {
    if (!series.length) return 0;
    var sum = 0;
    for (var i = 0; i < series.length; i++) sum += n(series[i], 0);
    return sum / series.length;
}

function rangeOf(series) {
    var lo = null;
    var hi = null;
    for (var i = 0; i < series.length; i++) {
        var v = n(series[i], 0);
        if (lo === null || v < lo) lo = v;
        if (hi === null || v > hi) hi = v;
    }
    if (lo === null) return "--";
    return fmtKw(lo) + " ~ " + fmtKw(hi);
}

// 两个颜色按比例混（系统性能的 mix 简化版）
function mix(c1, c2, k) {
    var p = function (h) {
        return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    };
    var a1 = p(c1);
    var a2 = p(c2);
    var out = "#";
    for (var i = 0; i < 3; i++) {
        var v = Math.round(a1[i] + (a2[i] - a1[i]) * k);
        out += (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
    }
    return out;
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

// 上一次取到的 state。点页签时宿主不一定把 source 一起传回来，留一份在模块里兜底，
// 免得切换时画面掉成“未连接”。
var LAST_STATE = null;

function refresh(input) {
    var st = parseState(input.source);
    if (st) LAST_STATE = st;
    var sel = (input.storage && input.storage.sel) || "pv";
    var probe = (input.storage && typeof input.storage.probe === "number") ? input.storage.probe : -1;
    return {
        status: summaryText(st || LAST_STATE),
        canvas: buildCanvas(st || LAST_STATE, sel, probe),
        storage: { sel: sel, probe: probe }
    };
}

function action(input) {
    var st = parseState(input.source) || LAST_STATE || null;
    if (st) LAST_STATE = st;
    var sel = (input.storage && input.storage.sel) || "pv";
    var probe = (input.storage && typeof input.storage.probe === "number") ? input.storage.probe : -1;
    var id = (input.action && input.action.id) || "";
    if (id.indexOf("sel-") === 0) sel = id.slice(4);
    else if (id.indexOf("probe@") === 0) {
        var v = parseFloat(id.slice(6));
        if (isFinite(v)) probe = clamp(v, 0, 1);
    }
    return { status: summaryText(st), canvas: buildCanvas(st, sel, probe), storage: { sel: sel, probe: probe } };
}