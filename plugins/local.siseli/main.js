// 岛仔「光伏」插件 · 主入口
// 数据来自本机桥：http://127.0.0.1:48770/state（H:\SiseliBridge\siseli_bridge.py）
// 逆变器：安徽海尚 HE200-6500-T。云端 5 分钟一条记录，桥每分钟拉一次，附带近 4 小时曲线。
// 版式参考岛仔「系统性能」页：一个大读数 + 一条带渐隐面积的霓虹曲线，下面是紧凑的三列读数。

var W = 387;
var VIEW = 356;
var M = 16;

// 系统性能页的取色：主色沿用插件的琥珀，取电（从电网买电）用冷蓝区分
var ACCENT = "#E8A33D";
var IMPORT = "#6BD5FF";
var LOW = "#FF6B6B";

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

function fmtW(w) {
    var a = Math.abs(w);
    if (a >= 1000) return (w / 1000).toFixed(2) + " kW";
    return Math.round(w) + " W";
}

function fmtKw(kw) {
    var a = Math.abs(kw);
    if (a >= 10) return kw.toFixed(1);
    return kw.toFixed(2);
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

// ---------------------------------------------------------------- 画布
function buildCanvas(st) {
    var nodes = [];
    if (!st) {
        nodes.push({ rect: [0, 0, W, 96], r: 16, fill: "$card" });
        nodes.push({ text: "光伏", at: [M, 30], size: 13, color: "$text" });
        nodes.push({ text: "本机桥未连接", at: [M, 56], size: 12, color: "$muted" });
        nodes.push({
            text: "启动 H:\\SiseliBridge\\siseli_bridge.py 后再刷新",
            at: [M, 76], size: 11, color: "$dim", max_width: W - M * 2
        });
        return { height: 96, nodes: nodes };
    }

    var soc = n(st.battery && st.battery.soc, 0);
    var battV = n(st.battery && st.battery.voltage, 0);
    var pvW = n(st.pv && st.pv.power, 0);
    var loadW = n(st.load && st.load.power, 0);
    var gridW = n(st.grid && st.grid.power, 0);
    var gridKw = gridW / 1000;
    var invT = n(st.temperature && st.temperature.inverter, 0);
    var fan = n(st.temperature && st.temperature.fan, 0);
    var hz = n(st.load && st.load.frequency, 0);
    var day = n(st.energy && st.energy.day, 0);
    var month = n(st.energy && st.energy.month, 0);
    var total = n(st.energy && st.energy.total, 0);
    var stale = !!st.stale;
    var lowBatt = soc > 0 && soc < 25;
    var exporting = gridKw < -0.001;
    var heroColor = stale ? LOW : (Math.abs(gridKw) < 0.001 ? "$muted" : (exporting ? ACCENT : IMPORT));

    // ---- 主卡：市电功率曲线
    var cardTop = 0;
    var cardH = 196;
    nodes.push({ rect: [0, cardTop, W, cardH], r: 18, fill: "$card" });
    nodes.push({ text: "市电功率", at: [M, cardTop + 24], size: 12, color: "$muted" });
    nodes.push({
        text: (stale ? "数据中断 · " : "近 4 小时 · ") + clockOf(st.updatedAt),
        at: [W - M, cardTop + 24], size: 10, align: "right",
        color: stale ? LOW : "$dim"
    });

    var heroText = (exporting ? "−" : (gridKw > 0.001 ? "+" : "")) + fmtKw(Math.abs(gridKw));
    nodes.push({ text: heroText, at: [M, cardTop + 70], size: 30, weight: 600, color: heroColor });
    nodes.push({
        text: "kW", at: [M + heroText.length * 15.5, cardTop + 66], size: 12, color: "$dim"
    });
    nodes.push({
        text: Math.abs(gridKw) < 0.001 ? "待机" : (exporting ? "往电网送电" : "从电网取电"),
        at: [M + heroText.length * 15.5 + 26, cardTop + 66], size: 10, color: "$dim"
    });

    var px0 = M;
    var px1 = W - M;
    var py0 = cardTop + 92;
    var py1 = cardTop + 164;
    gridCurve(nodes, (st.spark && st.spark.grid) || [], px0, py0, px1, py1);

    nodes.push({
        text: exporting ? "曲线在零线以下 = 送电上网" : "曲线在零线以上 = 从电网取电",
        at: [M, cardTop + 184], size: 9, color: "$dim", max_width: W - M * 2
    });

    // ---- 三列：PV / 负载 / 电池
    var y = cardH + 10;
    nodes.push({ rect: [0, y, W, 80], r: 16, fill: "$card" });
    var cells = [
        { x: M, label: "PV 输入", text: pvW > 20 ? fmtW(pvW) : "—", color: pvW > 20 ? "$text" : "$dim" },
        { x: 152, label: "负载", text: fmtW(loadW), color: "$text" },
        { x: 268, label: "电池", text: Math.round(soc) + "%", color: lowBatt ? LOW : "$text" }
    ];
    for (var k = 0; k < cells.length; k++) {
        nodes.push({ text: cells[k].label, at: [cells[k].x, y + 26], size: 9, color: "$dim" });
        nodes.push({ text: cells[k].text, at: [cells[k].x, y + 56], size: 17, weight: 600, color: cells[k].color });
    }

    // ---- 三列：今日 / 本月 / 累计
    y = cardH + 100;
    nodes.push({ rect: [0, y, W, 80], r: 16, fill: "$card" });
    nodes.push({ text: "发电量 kWh", at: [M, y + 22], size: 9, color: "$dim" });
    var energy = [
        { x: M, label: "今日", v: day },
        { x: 152, label: "本月", v: month },
        { x: 268, label: "累计", v: total }
    ];
    for (var e = 0; e < energy.length; e++) {
        nodes.push({ text: energy[e].label, at: [energy[e].x, y + 44], size: 9, color: "$dim" });
        nodes.push({
            text: fmtKwh(energy[e].v), at: [energy[e].x, y + 68], size: 18, weight: 600,
            color: e === 0 ? "$text" : "$muted"
        });
    }

    // ---- 页脚小字
    y = cardH + 190;
    nodes.push({
        text: "电池 " + battV.toFixed(1) + " V · 机温 " + Math.round(invT) + "℃ · 风扇 " +
            Math.round(fan) + "% · " + hz.toFixed(2) + " Hz",
        at: [M, y + 8], size: 9, color: "$dim", max_width: W - M * 2
    });

    var content = y + 20;
    return {
        height: VIEW,
        nodes: [{
            clip: [0, 0, W, VIEW],
            scroll: { axis: "y", content: Math.max(VIEW, Math.round(content)) },
            group: nodes
        }]
    };
}

// 市电功率曲线：零点在中线，上半是取电、下半是送电，各自填一层向零线渐隐的面积。
function gridCurve(nodes, values, x0, y0, x1, y1) {
    var midY = (y0 + y1) / 2;
    nodes.push({ line: [x0, midY, x1, midY], stroke: "$track", width: 1, dash: [4, 4] });

    if (!values.length) {
        nodes.push({ text: "还没有曲线数据", at: [(x0 + x1) / 2, midY + 4], size: 10, align: "center", color: "$dim" });
        return;
    }

    // 刻度取 70 分位再放大，个别大功率尖峰让它顶到边，不要把整条曲线压成一条直线
    var abs = [];
    for (var s = 0; s < values.length; s++) abs.push(Math.abs(n(values[s], 0)));
    abs.sort(function (a, b) { return a - b; });
    var p70 = abs[Math.min(abs.length - 1, Math.floor(abs.length * 0.7))];
    var maxAbs = Math.max(0.4, p70 * 2);
    maxAbs = Math.ceil(maxAbs * 10) / 10;
    var step = (x1 - x0) / Math.max(1, values.length - 1);
    var half = (y1 - y0) / 2 - 2;

    var pts = [];
    for (var j = 0; j < values.length; j++) {
        var v = n(values[j], 0);
        var yy = midY - half * Math.max(-1, Math.min(1, v / maxAbs));
        pts.push([x0 + j * step, yy]);
    }

    // 按零点切段，避免面积填充跨过零线画成怪形状
    var runs = [];
    var cur = [pts[0]];
    for (var p = 1; p < pts.length; p++) {
        var prev = pts[p - 1];
        var now = pts[p];
        if ((prev[1] - midY) * (now[1] - midY) < 0) {
            var t = (midY - prev[1]) / (now[1] - prev[1]);
            var cross = [prev[0] + (now[0] - prev[0]) * t, midY];
            cur.push(cross);
            runs.push(cur);
            cur = [cross];
        }
        cur.push(now);
    }
    runs.push(cur);

    for (var r = 0; r < runs.length; r++) {
        var run = runs[r];
        if (run.length < 2) continue;
        var below = run[0][1] >= midY;
        var color = below ? ACCENT : IMPORT;
        nodes.push({
            points: run, area: midY,
            fill: below ? "#E8A33D1F" : "#6BD5FF1F"
        });
        nodes.push({
            points: run, stroke: color, width: 2, glow: true, cap: "round"
        });
    }

    // 现在那一点：一个实心点，系统性能页的收尾方式
    var last = pts[pts.length - 1];
    nodes.push({ circle: [last[0], last[1], 2.6], fill: last[1] >= midY ? ACCENT : IMPORT });

    nodes.push({ text: "+" + maxAbs.toFixed(1), at: [x1, y0 + 8], size: 8, align: "right", color: "$dim" });
    nodes.push({ text: "−" + maxAbs.toFixed(1), at: [x1, y1], size: 8, align: "right", color: "$dim" });
}

// ---------------------------------------------------------------- 摘要
function summaryText(st) {
    if (!st) return { state: "offline", label: "光伏", summary: "本机桥未连接", tags: ["未连接"] };
    var soc = Math.round(n(st.battery && st.battery.soc, 0));
    var pv = n(st.pv && st.pv.power, 0);
    var grid = n(st.grid && st.grid.power, 0) / 1000;
    var day = n(st.energy && st.energy.day, 0);
    var bits = [];
    if (Math.abs(grid) < 0.02) bits.push("并网待机");
    else if (grid < 0) bits.push("送电 " + fmtKw(-grid) + " kW");
    else bits.push("取电 " + fmtKw(grid) + " kW");
    bits.push("电池 " + soc + "%");
    if (pv > 20) bits.push("PV " + fmtW(pv));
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