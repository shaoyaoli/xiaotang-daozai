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
var VIEW = 710;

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

// 待机时三路功率各自四舍五入，加减出来会剩 ±0.02 kW 的残差；APP 上这时候是 0，
// 面板也别显示 −0.02：这台机静置时还挂着 80~90 W 自耗，100 W 以内一律当 0。
function deadband(v) {
    var x = n(v, 0);
    return Math.abs(x) < 0.10 ? 0 : x;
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
// 一条曲线：面积渐变 + 两层霓虹光晕 + 一根细线芯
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

// 探针竖线和高亮点：跟手不插值（要立刻到位），只有消失时做 160ms 淡出
var PROBE_FADE = 160;

// 离指针最近的采样点下标（ratio 是 0~1 的当天比例）
function nearestIdx(ts, ratio) {
    var best = -1;
    var bestD = 1e9;
    for (var i = 0; i < ts.length; i++) {
        var d = Math.abs(ts[i] / 86400 - ratio);
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}

// ---------------------------------------------------------------- 画布
var TOPO = {
    pv: [161, 0, 64, 42],
    inv: [146, 62, 96, 44],
    batt: [161, 128, 64, 42],
    grid: [18, 62, 72, 44],
    load: [297, 62, 72, 44]
};

// 24×24 的线性图标，靠 group 的 scale/translate 缩到卡片里
var ICON = {
    pv: "M3 6H21L19 14H5ZM3 6L5 14M8.2 6L9.2 14M12.6 6L12.6 14M17 6L16 14M12 14V20M8.5 20H15.5",
    grid: "M12 3L6.5 21M12 3L17.5 21M8.2 14H15.8M9.4 9H14.6M12 3V21",
    battery: "M3 7.5H18V16.5H3ZM18.8 10.5H21.5V13.5H18.8Z",
    load: "M4 11L12 4L20 11M6.5 10V19.5H17.5V10M10 19.5V14H14V19.5",
    inv: "M5 5H19V19H5ZM7.5 15Q10 9.6 12 12.5Q14 15.4 16.5 10.5"
};

function drawIcon(nodes, d, x, y, size, color, w) {
    nodes.push({
        group: [{ path: d, stroke: color, width: w || 1.6, cap: "round", fill: "#00000000" }],
        translate: [x, y], scale: size / 24
    });
}

// 卡片：上面图标，下面读数，中间一行小字说明是谁
function hCard(nodes, rc, title, value, color, on, key) {
    nodes.push({ rect: rc, r: 11, fill: on ? RAISED : "#191C22", stroke: a(color, on ? 0.42 : 0.15), width: 1 });
    drawIcon(nodes, ICON[key], rc[0] + rc[2] / 2 - 9, rc[1] + 5, 18, on ? color : a(color, 0.42), 1.7);
    nodes.push({ text: title, at: [rc[0] + rc[2] / 2, rc[1] + 32], size: 6.5, align: "center", fill: FAINT });
    nodes.push({
        text: value, at: [rc[0] + rc[2] / 2, rc[1] + 40], size: 9.5, weight: 700,
        align: "center", fill: INK, max_width: rc[2] - 6
    });
}

// 电池卡片单独做：电量直接画在电池壳里，绿→黄→橙→红
function battCard(nodes, rc, soc, on) {
    var col = soc >= 50 ? "#45D35F" : (soc >= 30 ? "#E8C23D" : (soc >= 15 ? "#E8913D" : "#E8564C"));
    nodes.push({ rect: rc, r: 11, fill: on ? RAISED : "#191C22", stroke: a(col, on ? 0.45 : 0.16), width: 1 });
    var bw = 30, bh = 15;
    var bx = rc[0] + rc[2] / 2 - bw / 2 - 1, by = rc[1] + 7;
    nodes.push({ rect: [bx, by, bw, bh], r: 4, stroke: a(col, 0.8), width: 1.4, fill: "#00000000" });
    nodes.push({ rect: [bx + bw + 1.6, by + 4.5, 3, bh - 9], r: 1.2, fill: a(col, 0.8) });
    var fw = (bw - 4.4) * clamp(soc / 100, 0, 1);
    if (fw > 0.4) nodes.push({ rect: [bx + 2.2, by + 2.2, fw, bh - 4.4], r: 1.8, fill: col });
    nodes.push({ text: "电池", at: [rc[0] + rc[2] / 2, rc[1] + 32], size: 6.5, align: "center", fill: FAINT });
    nodes.push({ text: socText(soc), at: [rc[0] + rc[2] / 2, rc[1] + 40], size: 9.5, weight: 700, align: "center", fill: INK });
}

// 连线：一根暗线打底，上面叠一条会往前跑的亮带，末端一个箭头
function hSlot(nodes, ax, ay, bx, by) {
    nodes.push({ line: [ax, ay, bx, by], stroke: "#FFFFFF1A", width: 2.4, cap: "round" });
}

function hBar(nodes, ax, ay, bx, by, frac, color) {
    var dx = bx - ax, dy = by - ay;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var L = Math.max(14, len * clamp(frac, 0.72, 1));
    var ux = dx / len, uy = dy / len;
    var ex = ax + ux * L, ey = ay + uy * L;
    var t = 1.9;
    if (Math.abs(dy) > Math.abs(dx)) {
        nodes.push({
            rect: [ax - t / 2, Math.min(ay, ey), t, Math.abs(ey - ay)], r: 0.95,
            fill: color, loop: { kind: "flow", period_ms: 1200 }
        });
    } else {
        nodes.push({
            rect: [Math.min(ax, ex), ay - t / 2, Math.abs(ex - ax), t], r: 0.95,
            fill: color, loop: { kind: "flow", period_ms: 1200 }
        });
    }
    // 电子跑到头：一个小圆点带散射光晕
    nodes.push({ circle: [ex, ey, 1.5], fill: a(mix(color, "#FFFFFF", 0.4), 0.9), glow: true });
    var dir = Math.abs(dy) > Math.abs(dx) ? (uy > 0 ? "d" : "u") : (ux > 0 ? "r" : "l");
    var s = 2.8, back = 4.6;
    var p1, p2;
    if (dir === "r") { p1 = [ex - back, ey - s]; p2 = [ex - back, ey + s]; }
    else if (dir === "l") { p1 = [ex + back, ey - s]; p2 = [ex + back, ey + s]; }
    else if (dir === "d") { p1 = [ex - s, ey - back]; p2 = [ex + s, ey - back]; }
    else { p1 = [ex - s, ey + back]; p2 = [ex + s, ey + back]; }
    nodes.push({ points: [[p1[0], p1[1]], [ex, ey], [p2[0], p2[1]]], stroke: color, width: 1.4, cap: "round" });
}

function money(v) { return "¥" + (v < 0 ? 0 : v).toFixed(2); }

// SOC 一律保留一位小数：模型给的是 24.7，四舍五入成 25 会被当成另一个数。
function socText(v) { return (Math.round(n(v, 0) * 10) / 10).toFixed(1) + "%"; }

function hNode(nodes, cx, cy, key, label, value, color, on, size) {
    drawIcon(nodes, ICON[key], cx - size / 2, cy - size / 2, size, on ? color : a(color, 0.32), 1.35);
    nodes.push({ text: label, at: [cx, cy + size / 2 + 11], size: 7, align: "center", fill: MUTED });
    nodes.push({ text: value, at: [cx, cy + size / 2 + 24], size: 11.5, weight: 700, align: "center", fill: on ? INK : "#7C838D" });
}

// 电池不做卡片：壳子直接画出来，电量按 SOC 在里面涨
function battNode(nodes, cx, cy, soc, on) {
    var col = soc >= 50 ? "#45D35F" : (soc >= 30 ? "#E8C23D" : (soc >= 12 ? "#E8913D" : "#E8564C"));
    var c = on ? col : a(col, 0.42);
    var shell = on ? "#9AA3AD" : "#4A4F57";
    var w = 34, h = 18, x = cx - w / 2 - 2, y = cy - h / 2;
    nodes.push({ rect: [x, y, w, h], r: 3.8, stroke: shell, width: 1.3, fill: "#00000000" });
    nodes.push({ rect: [x + w + 1.6, y + 5, 2.8, h - 10], r: 1.2, fill: shell });
    var fw = (w - 6) * clamp(soc / 100, 0, 1);
    if (fw > 0.6) nodes.push({ rect: [x + 3, y + 3, fw, h - 6], r: 1.8, fill: c });
    nodes.push({ text: "电池", at: [cx, cy + 20], size: 7, align: "center", fill: MUTED });
    nodes.push({ text: socText(soc), at: [cx, cy + 33], size: 11.5, weight: 700, align: "center", fill: on ? INK : "#7C838D" });
}

// 一条连线：底下淡线，上面跑一道流光，末端一个亮点和箭头
function hLink(nodes, ax, ay, bx, by, frac, color, on) {
    nodes.push({ line: [ax, ay, bx, by], stroke: on ? a(color, 0.42) : "#FFFFFF2E", width: 2, cap: "round" });
    if (!on) return;
    hBar(nodes, ax, ay, bx, by, frac, color);
}

// ================== 主页：房屋能量流场景 ==================
// 底图 387×300（和画布 1:1，100% 缩放下不糊），下面叠四条矢量线路 + 天气特效，
// 电池用抠好的 20 档玻璃罐贴图，液面 = SOC。
var SCENE_Y = BODY_Y;      // 57
var SCENE_H = 300;
var JAR = [94.5, 77, 43, 59];   // 罐体贴图在场景里的矩形（从底图上裁下来的同一块）

// 四条线：d 是画出来的路径，pts 是跑光包用的折线（grid 那段圆弧用手工采样）
var WIRES = [
    // 光伏：从光伏板底下出来，贴着檐口顺着屋面走到机箱上方，再往下引进机箱（光包方向 = 板 → 机箱）
    { k: "pv", d: "M235 93 L260 108 L260 137",
      pts: [[235, 93], [260, 108], [260, 137]], dash: null, w: 1.3, c: C_PV },
    {
        k: "grid", d: "M338 49 Q332 86 322 104 L276 104 L276 137",
        pts: [[338, 49], [334.7, 66], [331, 81], [326.7, 94], [322, 104],
            [305, 104], [290, 104], [276, 104], [276, 137]],
        dash: null, w: 1.3, c: C_GRID
    },
    { k: "batt", d: "M116 137 L116 142 L246 142 L246 155 L250 155",
      pts: [[116, 137], [116, 142], [246, 142], [246, 155], [250, 155]], dash: null, w: 1.3, c: C_BATT },
    { k: "load", d: "M261 163 L261 168 L245 168 L245 172", pts: [[261, 163], [261, 168], [245, 168], [245, 172]], dash: null, w: 1.3, c: C_LOAD },
    { k: "load", d: "M238 190 L214 190", pts: [[238, 190], [214, 190]], dash: null, w: 1.3, c: C_LOAD }
];

function cumOf(pts) {
    var cum = [0];
    for (var i = 1; i < pts.length; i++) {
        var dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
        cum.push(cum[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    return cum;
}

// 折线上按弧长取点（超出范围就夹在两端）
function ptAt(pts, cum, s) {
    var L = cum[cum.length - 1];
    if (s <= 0) return [pts[0][0], pts[0][1]];
    if (s >= L) { var e = pts[pts.length - 1]; return [e[0], e[1]]; }
    var i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    var seg = cum[i] - cum[i - 1] || 1, f = (s - cum[i - 1]) / seg;
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
}

// 相对坐标的小三角：先按角度旋转再平移，画布没有 transform，只能自己算
function triNode(nodes, id, x, y, ang, pts, fill) {
    var cs = Math.cos(ang), sn = Math.sin(ang);
    var d = "M";
    for (var i = 0; i < pts.length; i++) {
        var px = pts[i][0], py = pts[i][1];
        d += (i ? " L" : " ") + r1(x + px * cs - py * sn) + " " + r1(y + px * sn + py * cs);
    }
    var node = { path: d + " Z", fill: fill };
    if (id) {
        node.id = id;
        node.animate = FLOW_ANIM;
    }
    nodes.push(node);
}

// 流光每 100ms 才重算一次位置，单靠这个频率看着就是一跳一跳的。
// 给每个光包一个稳定 id + animate：宿主拿上一帧的位置线性插到这一帧，
// 按屏幕刷新率补中间帧，看起来就是连续流动，不用把插件刷新率堆到 60fps。
// 宿主画布过渡时长下限是 120ms：低于它整张画布会被判非法（提示「插件画面有误」，
// 并且这次动作连同 storage 一起被丢掉，表现就是点页签完全没反应）。所以这里不能写 100。
var FLOW_ANIM = { ms: 120, ease: "linear" };

// 每条线这一帧的流向：不向电网送电，市电只取不送
function wireFlowOf(o) {
    var g = Math.max(0, -o.grid);   // 逆变器口径：grid 负 = 从电网买电
    return {
        pv: { mag: Math.max(0, o.pv), rev: false },
        grid: { mag: g, rev: false },
        batt: { mag: Math.abs(o.batt), rev: o.batt < -0.0001 },
        load: { mag: Math.max(0, o.load), rev: false }
    };
}

function wireNodes(nodes, o, t) {
    var fl = wireFlowOf(o), w, i;
    // 线位是场景坐标（0..300），整组下移一个页签行再画
    var base = [];
    for (w = 0; w < WIRES.length; w++) {
        var p = WIRES[w], mag = fl[p.k].mag, active = mag > 0.05;
        var line = { path: p.d, stroke: p.c, width: p.w, cap: "round", opacity: active ? 1 : 0.42 };
        if (p.dash) line.dash = p.dash;
        base.push({ path: p.d, stroke: "#060809", width: 3.1, cap: "round", opacity: 0.46 });
        base.push(line);
    }
    nodes.push({ group: base, translate: [0, SCENE_Y], scale: 1 });

    for (w = 0; w < WIRES.length; w++) {
        var pw = WIRES[w], f = fl[pw.k], mag2 = f.mag;
        if (mag2 <= 0.05) continue;
        var cum = cumOf(pw.pts), L = cum[cum.length - 1];
        // 流速全系统统一（像素/秒），不跟功率走。位置 = 固定速度 × 绝对时间，
        // 功率一变速度就变的话，相位会整段重算 —— 读数每 100ms 抖一下，光包就跟着乱跳。
        var v = 46;
        var br = 0.62 + 0.38 * clamp(mag2 / 3, 0, 1);   // 功率越大越亮
        var head = mix(pw.c, "#FFFFFF", 0.55);

        if (L < 20 || pw.pulse) {                        // 太短的一段：原地呼吸
            var mid = ptAt(pw.pts, cum, L * 0.5);
            var pulse = 0.34 + 0.34 * Math.sin(t * 2 * Math.PI / 1.6);
            nodes.push({ id: "fp-" + pw.k + "-" + w, circle: [mid[0], SCENE_Y + mid[1], 1.9], fill: a(head, clamp(pulse * 1.7 * br, 0, 1)) });
            continue;
        }

        var npk = Math.round(clamp(L / 50, 1, 4));
        var blen = clamp(L * 0.25, 5, 10);
        // 光包是「取模」循环跑的：跑到底会瞬间回到起点。宿主会把前后两帧按 id 线性插值，
        // 于是每到接缝就会看见一个亮包从终点倒着窜回起点。这里在两端做平滑淡出，
        // 让回窜发生在几乎看不见的时候。淡出宽度不能超过半条线长，短线的两端才真的能淡到 0。
        var travel = Math.max(2, v * 0.14);
        var edge = Math.min(L * 0.5, Math.max(blen * 1.3, travel * 1.35));
        for (var j = 0; j < npk; j++) {
            // 每绕一整圈就换一个新 id：宿主是按 id 把前后两帧插值的，
            // id 不变的话「跑到终点」和「回到起点」会被它连成一条倒着窜回来的动画。
            // 换 id = 旧包直接消失、新包从头出现，两端本来就是淡到看不见的，接缝就看不出来了。
            var ph = v * t + w * 23 + j * L / npk;
            var cyc = Math.floor(ph / L);
            var tag = "fl-" + pw.k + "-" + w + "-" + j + "-" + cyc;
            var sh = ph - cyc * L;
            if (f.rev) sh = L - sh;
            var env = clamp(Math.min(sh, L - sh) / edge, 0, 1);
            env = env * env * (3 - 2 * env);          // smoothstep，进出都柔和
            env = Math.pow(env, 1.7);                 // 再压一档：两端要暗到看不见，回绕才不露馅
            if (env < 0.05) continue;
            var body = [], qs = [0, 0.21, 0.47, 0.74, 1.0], q;
            for (q = 0; q < qs.length; q++) {
                var off = f.rev ? blen * qs[q] : -blen * qs[q];
                body.push(ptAt(pw.pts, cum, sh + off));
            }
            var d = "M";
            for (i = 0; i < body.length; i++) d += (i ? " L" : " ") + r1(body[i][0]) + " " + r1(SCENE_Y + body[i][1]);
            nodes.push({ id: tag + "-g", path: d, stroke: head, width: 3.4, cap: "round", opacity: 0.22 * br * env, animate: FLOW_ANIM });
            nodes.push({ id: tag + "-c", path: d, stroke: head, width: 1.9, cap: "round", opacity: 0.95 * br * env, animate: FLOW_ANIM });
            for (i = 2; i < body.length; i++) {
                nodes.push({
                    id: tag + "-t" + i,
                    circle: [body[i][0], SCENE_Y + body[i][1], 1.0],
                    fill: a(head, [0, 0, 0.55, 0.32, 0.15][i] * br * env),
                    animate: FLOW_ANIM
                });
            }
            var hp = ptAt(pw.pts, cum, sh);
            var tp = f.rev ? ptAt(pw.pts, cum, sh + 1.5) : ptAt(pw.pts, cum, sh - 1.5);
            var ang = Math.atan2(hp[1] - tp[1], hp[0] - tp[0]);
            nodes.push({ id: tag + "-h", circle: [hp[0], SCENE_Y + hp[1], 3.0], fill: "#060809", opacity: 0.34 * env, animate: FLOW_ANIM });
            triNode(nodes, tag + "-a0", hp[0], SCENE_Y + hp[1], ang, [[-1.7, -1.9], [-1.7, 1.9], [2.3, 0]], a("#060809", 0.45 * env));
            triNode(nodes, tag + "-a1", hp[0], SCENE_Y + hp[1], ang, [[-1.1, -1.5], [-1.1, 1.5], [1.8, 0]], head);
            triNode(nodes, tag + "-a2", hp[0], SCENE_Y + hp[1], ang, [[-0.9, -1.1], [-0.9, 1.1], [1.3, 0]], "#FFFFFFEB");
        }
    }
}

// ---- 天气：底图 + 雨雪雾叠层
function wxOf(st) {
    var w = (st && st.weather) || null;
    var code = w ? n(w.code, -1) : -1;
    var temp = w ? n(w.temp, 99) : 99;
    var night = w ? !w.day : false;
    var bg = "cloudy", fx = null, label = "多云";
    if (code < 0) {
        var h = new Date().getHours();
        night = h < 7 || h >= 19;
    } else if (code <= 1) { bg = "sunny"; label = "晴"; }
    else if (code === 2) { bg = "cloudy"; label = "多云"; }
    else if (code === 3) { bg = "overcast"; label = "阴"; }
    else if (code === 45 || code === 48) { bg = "overcast"; label = "阴"; }   // 雾按阴天画，不做任何叠加特效
    else if (code === 68 || code === 69) { bg = "snow"; fx = "sleet"; label = "雨夹雪"; }
    else if (code >= 71 && code <= 77) { bg = "snow"; fx = "snow"; label = "雪"; }
    else if (code === 85 || code === 86) { bg = "snow"; fx = "snow"; label = "阵雪"; }
    else if (code >= 95) { bg = "rain"; fx = "rain"; label = "雷雨"; }
    else if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
        bg = "rain";
        fx = temp <= 2.5 ? "sleet" : "rain";
        label = fx === "sleet" ? "雨夹雪" : "雨";
    }
    return { file: "art/wx_" + bg + (night ? "_night" : "") + ".png", fx: fx, night: night, label: label, bg: bg };
}

// ---- 天气特效：参数照早先那版预览（gen_wx3.py 的 v3b）原样搬，不再自己改数值
// 雨：四层视差 —— 远/中/近 + 极近虚焦长丝，只靠线长、粗细、透明度区分景深；
//     单滴就是一条"曝光条纹"，不画圆头水珠；整片雨同时受 2.6s 阵风、3.1s 倾角两条周期调制。
// 雪：三层同心圆（外圈只有核心的 16% 透明度）+ 4 颗散景大团，横向用正弦摆动。
// 宿主会按 node id 在前后两帧之间插值，所以每颗雨雪都沿自己的轨迹连续走；绕完一圈换新 id，
// 不然回卷那一帧会被连成"往回飞"的动画。
function mkRnd(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

// 每层：条数、线长区间、线宽区间、透明度区间、颜色、是否带头部水珠、速度基准、远近层级(0=最远)
// 五层由远到近：远的短细淡慢，近的长粗亮快，形成明显纵深
var WX_RAIN_L = [
    [112, [7, 14], [0.26, 0.40], [0.072, 0.112], "#9DB0C0", 0, 32, 0],
    [84, [14, 26], [0.34, 0.50], [0.115, 0.190], "#B2C5D3", 0, 44, 1],
    [52, [26, 44], [0.44, 0.62], [0.155, 0.245], "#C6D8E3", 1, 58, 2],
    [24, [44, 70], [0.58, 0.82], [0.195, 0.300], "#D8E7F0", 1, 74, 3],
    [8, [74, 108], [0.72, 1.02], [0.150, 0.240], "#E8F2F9", 1, 92, 4]
];
var WX_RAIN = [], WX_SNOW = [];
var GY0 = 286;                                  // 湿地面线：雨丝到这里就算落地
// 屋面轮廓（场景局部坐标）：屋顶上方的雨落在屋面并溅起，不再直接穿到地面
var ROOF_PTS = [[58, 152], [88, 137], [118, 126], [150, 119], [188, 113], [226, 108],
    [262, 111], [292, 120], [322, 132], [340, 140]];
function roofAt(x) {
    var n = ROOF_PTS.length;
    if (x < ROOF_PTS[0][0] || x > ROOF_PTS[n - 1][0]) return -1;
    for (var q = 1; q < n; q++) {
        if (x <= ROOF_PTS[q][0]) {
            var a1 = ROOF_PTS[q - 1], a2 = ROOF_PTS[q];
            var f = (x - a1[0]) / (a2[0] - a1[0]);
            return a1[1] + (a2[1] - a1[1]) * f;
        }
    }
    return -1;
}
(function () {
    var r = mkRnd(7), li, i, j, arr, len, L;
    for (li = 0; li < WX_RAIN_L.length; li++) {
        L = WX_RAIN_L[li];
        arr = [];
        var spd = L[6], dep = L[7];
        for (i = 0; i < L[0]; i++) {
            len = L[1][0] + (L[1][1] - L[1][0]) * Math.pow(r(), 0.7);
            var dx0 = r() * (W + 120) - 60;
            var ry0 = roofAt(dx0);
            var onRoof = ry0 > 0 && r() < 0.55;          // 屋顶上方那部分雨，落在屋面上
            arr.push({
                x: dx0,
                y: r() * (GY0 + 70),
                len: len,
                w: L[2][0] + (L[2][1] - L[2][0]) * r(),
                a: L[3][0] + (L[3][1] - L[3][0]) * r(),
                v: len * (spd / 10) * (0.85 + 0.30 * r()),
                gy: GY0 + (r() - 0.5) * 10 + dep * 1.2,   // 各自的落地面，近的略低
                onRoof: onRoof,
                roofY: onRoof ? ry0 + 1.5 : 0,
                sl: 0.55 + 0.95 * r(),                      // 每颗雨自己的倾角系数
                jp: r()                                      // 亮度抖动
            });
        }
        WX_RAIN.push(arr);
    }
    // 雪：细碎 / 中 / 大 / 散景
    var SN = [
        [64, [0.5, 0.9], [15, 24], [0.30, 0.50], [2, 6], 0],
        [42, [1.1, 1.7], [24, 36], [0.50, 0.72], [4, 10], 0],
        [15, [1.8, 2.6], [36, 50], [0.70, 0.90], [6, 14], 0],
        [4, [5.0, 8.0], [10, 18], [0.05, 0.10], [3, 9], 1]
    ];
    var rs = mkRnd(23);
    for (j = 0; j < SN.length; j++) {
        var S = SN[j], out = [];
        for (i = 0; i < S[0]; i++) {
            out.push({
                x: rs() * W,
                y: rs() * (SCENE_H + 40),
                r: S[1][0] + (S[1][1] - S[1][0]) * rs(),
                v: S[2][0] + (S[2][1] - S[2][0]) * rs(),
                a: S[3][0] + (S[3][1] - S[3][0]) * rs(),
                amp: S[4][0] + (S[4][1] - S[4][0]) * rs(),
                w: 0.25 + 0.37 * rs(),
                p: rs() * 6.2832,
                bokeh: S[5]
            });
        }
        WX_SNOW.push(out);
    }
}());

// 雨天的落点：积水里溅起的水花、屋面上弹起的水花（都是场景局部坐标，画布 y 要 +SCENE_Y）
var WX_RIPPLES = [[62, 287], [108, 292], [156, 289], [206, 293], [258, 291], [308, 289], [348, 286]];
var WX_GROUND = [[70, 286], [118, 290], [166, 288], [214, 292], [262, 290], [310, 288], [346, 285]];
var WX_ROOF = [[152, 120], [198, 112], [242, 106], [282, 118], [108, 127], [316, 130]];

// 湿地面与屋面上一排会自己闪的小亮点：雨落上去就只是这里亮一下，不做涟漪
var WX_SPARK = (function () {
    var arr = [], k, xx, yy;
    for (k = 0; k < 23; k++) {
        xx = 26 + k * 14.6;
        arr.push({
            x: xx, y: 287.2 + 2.0 * Math.sin(xx / 57) + (k % 2) * 1.4,
            ph: (k * 0.37) % 1, per: 0.50 + (k % 5) * 0.14,
            r: 0.95 + (k % 3) * 0.22, roof: 0
        });
    }
    for (k = 0; k < 13; k++) {
        xx = 78 + k * 21;
        yy = roofAt(xx);
        if (yy > 0) arr.push({
            x: xx, y: yy + 1.3,
            ph: (k * 0.29 + 0.42) % 1, per: 0.58 + (k % 4) * 0.16,
            r: 0.95 + (k % 2) * 0.25, roof: 1
        });
    }
    return arr;
})();

// 画布只有圆和折线、没有 ellipse：椭圆环用 14 段折线拼，视觉上看不出棱角
function ringPts(cx, cy, rx, ry) {
    var pts = [], k, an;
    for (k = 0; k < 14; k++) {
        an = k / 14 * 6.283185;
        pts.push([cx + rx * Math.cos(an), cy + ry * Math.sin(an)]);
    }
    return pts;
}

function fxNodes(nodes, fx, t, night) {
    if (fx !== "rain" && fx !== "snow" && fx !== "sleet") return;
    var y0 = SCENE_Y, i, li, j, k, p, cyc, o, u, rx, ry, ax, ay, al;

    // ---------------- 雨
    if (fx === "rain" || fx === "sleet") {
        var wet = fx === "sleet" ? 0.55 : 1;
        // 面板实测画布就是 387×300（1:1，和预览同尺寸），不再做任何强度折算
        var panK = 1;
        var gust = 0.88 + 0.12 * Math.sin(2 * Math.PI * t / 2.6);      // 阵风：整片雨忽密忽疏
        var slant = 0.15 + 0.06 * Math.sin(2 * Math.PI * t / 3.1);     // 倾角：另一条周期，和阵风错开

        for (li = 0; li < WX_RAIN_L.length; li++) {
            var lay = WX_RAIN[li], cfg = WX_RAIN_L[li], dep = cfg[7];
            var gustL = gust * (1 + 0.05 * (dep - 2));
            for (i = 0; i < lay.length; i++) {
                if (fx === "sleet" && dep > 1 && (i % 2)) continue;
                p = lay[i];
                var gy = p.onRoof ? p.roofY : p.gy;   // 屋顶上方的雨落在屋面，其余落地
                var span = gy + 70;
                var ty = p.y + p.v * t;
                cyc = Math.floor(ty / span);
                var head = ty - cyc * span - 70;      // 雨头（下端）
                var bx = p.x;
                if (head < -2) continue;              // 还没进场
                var tailp = head - p.len;
                if (tailp > gy + 2) continue;         // 整条已经落地
                var hy = Math.min(head, gy);          // 落地即停，不再穿到地面以下
                var tyy = Math.max(tailp, -10);
                if (hy - tyy < 1.0) continue;
                var dx = slant * p.sl * (hy - tyy);
                var txx = p.x - dx;
                // 四个角是 15px 圆角，圆角外是透明底，压到角上的雨丝要丢掉
                if ((Math.min(bx, txx) < 15 || Math.max(bx, txx) > W - 15) && (hy > SCENE_H - 15 || tyy < 15)) continue;
                // 每颗雨自己微微闪一下，别像静止的线
                var af = p.a * gustL * wet * panK * (0.86 + 0.28 * Math.sin(p.jp * 6.2832 + t * 2.4));
                if (dep >= 2) {
                    // 上端 45% 更淡更细，做出上淡下浓的拖尾，不是一根棍
                    var midY = hy - (hy - tyy) * 0.45, midX = bx - dx * 0.45;
                    nodes.push({
                        id: "rn" + dep + "-" + i + "-" + cyc,
                        line: [bx, y0 + hy, midX, y0 + midY],
                        stroke: a(cfg[4], af), width: p.w, cap: "round"
                    });
                    nodes.push({
                        id: "rt" + dep + "-" + i + "-" + cyc,
                        line: [midX, y0 + midY, txx, y0 + tyy],
                        stroke: a(cfg[4], af * 0.42), width: p.w * 0.7, cap: "round"
                    });
                } else {
                    nodes.push({
                        id: "rn" + dep + "-" + i + "-" + cyc,
                        line: [bx, y0 + hy, txx, y0 + tyy],
                        stroke: a(cfg[4], af), width: p.w, cap: "round"
                    });
                }
                if (cfg[5]) nodes.push({
                    id: "rh" + dep + "-" + i + "-" + cyc,
                    circle: [bx, y0 + hy, p.w * 0.5], fill: a("#FFFFFF", af * 0.7)
                });
            }
        }

        // 湿地面/屋面上的细小亮点：雨打上去只是一闪而过的白点，不画涟漪也不画水柱
        for (j = 0; j < WX_SPARK.length; j++) {
            var sk = WX_SPARK[j];
            var life = sk.per, uu = (t / life + sk.ph) % 1;
            if (uu > 0.26) continue;
            var eu = uu / 0.26, av = Math.sin(Math.PI * eu);
            var sid = Math.floor(t / life + sk.ph);
            nodes.push({
                id: "sq" + j + "-" + sid,
                circle: [sk.x, y0 + sk.y - 0.9 * eu, sk.r * (1.0 + 0.35 * eu)],
                fill: a("#F7FCFF", 0.88 * av * panK)
            });
            if (sk.roof) nodes.push({
                id: "sqv" + j + "-" + sid,
                line: [sk.x, y0 + sk.y, sk.x, y0 + sk.y - 1.9 * av],
                stroke: a("#F0F8FF", 0.42 * av * panK), width: 0.55, cap: "round"
            });
        }

        // 极近处虚焦光斑：面板上会被放大成白团，去掉
    }

    // ---------------- 雪
    if (fx === "snow" || fx === "sleet") {
        var wind = fx === "sleet" ? 1.2 : 3.0;
        var alK = (fx === "sleet" ? 0.8 : 1) * (night ? 0.55 : 1);   // 夜里的雪片压一压，别太扎眼
        // 夜里的雪景底图本身偏亮，压一层深蓝把整体亮度收下来，不然夜里白得发假
        // 雪景底图本身很亮（均值 154），白天也压一层，别白得发飘；夜里压得更重
        nodes.push({ rect: [0, y0, W, SCENE_H], fill: a("#0A1622", night ? 0.17 : 0.34) });
        var RS = SCENE_H + 80;
        for (li = 0; li < WX_SNOW.length; li++) {
            var fl = WX_SNOW[li];
            var step = (fx === "sleet" && li > 0) ? 2 : 1;
            for (i = 0; i < fl.length; i += step) {
                p = fl[i];
                var tyS = p.y + p.v * t;
                cyc = Math.floor(tyS / RS);
                var py = tyS - cyc * RS - 40;
                var pxr = p.x + p.amp * Math.sin(p.w * 6.2832 * t / 1.6 + p.p) + wind * t * (1 + li * 0.4);
                var pxw = Math.floor(pxr / (W + 24));
                var px = pxr - pxw * (W + 24) - 12;
                if (py < -2 || py > SCENE_H + 2) continue;
                if ((px < 15 || px > W - 15) && (py < 15 || py > SCENE_H - 15)) continue;
                o = a("#F4FAFF", p.a * 0.16 * alK);
                if (p.bokeh) {
                    nodes.push({ id: "sw" + li + "-" + i + "-" + cyc + "-" + pxw, circle: [px, y0 + py, p.r], fill: a("#F2F8FF", p.a) });
                    continue;
                }
                // 三层同心圆：外圈 16%、中圈 45%、核心满透明度，边缘才不硬
                nodes.push({ id: "s" + li + "-" + i + "a-" + cyc + "-" + pxw, circle: [px, y0 + py, p.r * 1.9], fill: o });
                nodes.push({ id: "s" + li + "-" + i + "b-" + cyc + "-" + pxw, circle: [px, y0 + py, p.r * 1.25], fill: a("#F8FCFF", p.a * 0.45 * alK) });
                nodes.push({ id: "s" + li + "-" + i + "c-" + cyc + "-" + pxw, circle: [px, y0 + py, p.r * 0.72], fill: a("#FFFFFF", p.a * alK) });
            }
        }
        nodes.push({ rect: [0, y0, W, SCENE_H], fill: a("#AFC8DE", 0.0) });
    }
}

function hash2(i) {
    var x = Math.sin(i * 12.9898) * 43758.5453;
    return x - Math.floor(x);
}

// 场景右上角：天气小图标 + 温度。图标用基本图元画，不额外加贴图
function wxBadge(nodes, st, sc) {
    var w = st && st.weather;
    if (!w || !isFinite(Number(w.temp))) return;
    var t = Number(w.temp);
    var txt = (Math.round(t * 10) / 10).toFixed(1).replace(/\.0$/, "") + "°";
    var bw = 58, bh = 21, bx = W - bw - 9, by = SCENE_Y + 9;
    var cx = bx + 14, cy = by + bh / 2, c = "#E8F0F8", i, k, an;
    nodes.push({ rect: [bx, by, bw, bh], r: 10.5, fill: "#0A121AD9", stroke: "#FFFFFF24", width: 1 });

    if (sc.bg === "sunny" && !sc.night) {
        nodes.push({ circle: [cx, cy, 3.2], fill: a("#FFD479", 0.95) });
        for (i = 0; i < 8; i++) {
            an = i * Math.PI / 4;
            nodes.push({
                line: [cx + Math.cos(an) * 4.5, cy + Math.sin(an) * 4.5, cx + Math.cos(an) * 6.1, cy + Math.sin(an) * 6.1],
                stroke: a("#FFD479", 0.85), width: 1, cap: "round"
            });
        }
    } else if (sc.bg === "sunny") {
        nodes.push({ circle: [cx - 0.8, cy, 4.2], fill: a(c, 0.92) });
        nodes.push({ circle: [cx + 2.6, cy - 2.0, 3.5], fill: "#0A121A" });   // 咬出月牙
    } else if (sc.bg === "cloudy") {
        nodes.push({ circle: [cx - 2.6, cy + 0.8, 2.9], fill: a(c, 0.75) });
        nodes.push({ circle: [cx + 1.6, cy - 1.0, 3.8], fill: a(c, 0.9) });
        nodes.push({ rect: [cx - 5.6, cy + 0.2, 11.4, 4.2], r: 2.1, fill: a(c, 0.85) });
    } else if (sc.bg === "overcast") {
        nodes.push({ circle: [cx - 3.2, cy - 1.4, 2.9], fill: a(c, 0.62) });
        nodes.push({ circle: [cx + 0.6, cy - 2.2, 3.4], fill: a(c, 0.72) });
        nodes.push({ rect: [cx - 5.8, cy - 0.6, 11.4, 4.4], r: 2.2, fill: a(c, 0.88) });
    } else if (sc.bg === "rain") {
        nodes.push({ circle: [cx - 1.0, cy - 2.0, 3.6], fill: a(c, 0.85) });
        nodes.push({ rect: [cx - 5.4, cy - 1.0, 10.4, 3.8], r: 1.9, fill: a(c, 0.85) });
        for (i = 0; i < 3; i++)
            nodes.push({ line: [cx - 3.4 + i * 3.2, cy + 3.4, cx - 4.6 + i * 3.2, cy + 6.6], stroke: a("#BBD8F7", 0.9), width: 1, cap: "round" });
    } else {
        nodes.push({ circle: [cx - 1.0, cy - 2.0, 3.6], fill: a(c, 0.85) });
        nodes.push({ rect: [cx - 5.4, cy - 1.0, 10.4, 3.8], r: 1.9, fill: a(c, 0.85) });
        for (i = 0; i < 3; i++) {
            var sx2 = cx - 3.4 + i * 3.2, sy2 = cy + 4.5;
            for (k = 0; k < 3; k++) {
                an = k * Math.PI / 3;
                nodes.push({
                    line: [sx2 - Math.cos(an) * 1.3, sy2 - Math.sin(an) * 1.3, sx2 + Math.cos(an) * 1.3, sy2 + Math.sin(an) * 1.3],
                    stroke: a("#FFFFFF", 0.9), width: 0.8, cap: "round"
                });
            }
        }
    }
    nodes.push({ text: txt, at: [bx + 27, by + 14.5], size: 9, weight: 700, fill: "#EAF2FA" });
}

// 罐子：放电按真实 SOC 取档；充电时从当前 SOC 涨到 100% 再退回来，反复
function jarStep(v) {
    var s = Math.round(clamp(v, 5, 100) / 5) * 5;
    return s >= 100 ? "art/jar100.png" : "art/jar" + (s < 10 ? "0" + s : "" + s) + ".png";
}

function jarFile(soc, charging, t) {
    if (!charging) return jarStep(soc);
    // 充电时罐子从最底一路涨到满再回落，跟当前 SOC 无关 —— 只看「正在充」这件事
    var ph = (t / 4.2) % 1;
    return jarStep(5 + 95 * (1 - Math.abs(2 * ph - 1)));
}

function homeNodes(nodes, o) {
    var sc = wxOf(o.st);
    var t = Date.now() / 1000;
    var charging = o.batt < -0.05;

    // ---- 底图 → 罐子 → 线路 → 天气叠层
    nodes.push({ image: sc.file, rect: [0, SCENE_Y, W, SCENE_H], fit: "cover" });
    // 底图自己带 15px 圆角（PNG 里裁的 alpha），这里再补一圈极细的高光边，收口更干净
    nodes.push({ rect: [0.5, SCENE_Y + 0.5, W - 1, SCENE_H - 1], r: 14.5, stroke: "#FFFFFF22", width: 1 });
    nodes.push({
        image: jarFile(o.soc, charging, t),
        rect: [JAR[0], SCENE_Y + JAR[1], JAR[2], JAR[3]], fit: "cover"
    });
    wireNodes(nodes, o, t);
    fxNodes(nodes, sc.fx, t, sc.night);
    wxBadge(nodes, o.st, sc);

    // ---- 状态一句话
    var sy = SCENE_Y + SCENE_H;
    nodes.push({ circle: [10, sy + 14, 3], fill: o.color });
    nodes.push({ text: o.label, at: [19, sy + 17], size: 9.5, weight: 700, fill: o.color });
    nodes.push({
        text: sc.label + " " + (sc.night ? "夜" : "白天") + " · " + o.flowText,
        at: [19 + estimate(o.label, 9.5, 700) + 8, sy + 17], size: 7.8, fill: FAINT, max_width: W - 60
    });
    nodes.push({ line: [0, sy + 27, W, sy + 27], stroke: GRID, width: 1 });

    // ---- 四张小卡：光伏 / 电池 / 市电 / 负载
    var cellsX = [0, 98, 197, 295], cy = sy + 33, ch = 40;
    var cells = [
        ["光伏", fmtKw(o.pv), C_PV, o.pv > 0.02],
        ["电池", socText(o.soc), C_BATT, Math.abs(o.batt) > 0.02],
        ["市电", Math.max(0, -o.grid).toFixed(2), C_GRID, o.grid < -0.02],
        ["负载", fmtKw(o.load), C_LOAD, o.load > 0.02]
    ];
    for (var c = 0; c < cells.length; c++) {
        var cx = cellsX[c];
        nodes.push({ rect: [cx, cy, 92, ch], r: 9, fill: "#FFFFFF08", stroke: "#FFFFFF12", width: 1 });
        nodes.push({ circle: [cx + 11, cy + 13, 2.4], fill: cells[c][3] ? cells[c][2] : a(cells[c][2], 0.35) });
        nodes.push({ text: cells[c][0], at: [cx + 18, cy + 16], size: 7.4, fill: MUTED });
        nodes.push({ text: cells[c][1], at: [cx + 11, cy + 33], size: 14, weight: 700, fill: INK });
        if (c === 1 && Math.abs(o.batt) > 0.02) {
            nodes.push({
                text: o.batt > 0 ? "放" : "充", at: [cx + 76, cy + 33], size: 7.4,
                align: "right", fill: a(C_BATT, 0.9)
            });
        }
        if (c !== 1) nodes.push({ text: "kW", at: [cx + 11 + estimate(cells[c][1], 14, 700) + 2, cy + 33], size: 6.8, fill: FAINT });
    }

    // ---- 发电量：日/月/年 + 柱状图 + 峰值/日均
    var gy = cy + ch + 14;                       // 444：给「日/月/年」和卡片之间留一口气
    nodes.push({ text: "发电量", at: [2, gy], size: 8, fill: MUTED });
    nodes.push({ text: o.hint || "", at: [46, gy], size: 7.4, fill: FAINT });
    var segs = [["d", "日"], ["m", "月"], ["y", "年"]];
    for (var s = 0; s < segs.length; s++) {
        var sx = 296 + s * 30, onS = o.esel === segs[s][0];
        nodes.push({
            id: "esel-" + segs[s][0], rect: [sx, gy - 11, 24, 16], fill: "#00000000",
            hit: { action: "esel-" + segs[s][0] }
        });
        if (onS) nodes.push({ rect: [sx + 2, gy - 10, 20, 15], r: 5, fill: a(C_PV, 0.14) });
        nodes.push({
            text: segs[s][1], at: [sx + 12, gy], size: 9.5, align: "center",
            weight: onS ? 700 : 400, fill: onS ? INK : FAINT
        });
        if (onS) nodes.push({ line: [sx + 5, gy + 5, sx + 19, gy + 5], stroke: a(C_PV, 0.9), width: 1.6, cap: "round" });
    }
    nodes.push({ text: o.bigLabel, at: [2, gy + 30], size: 21, weight: 700, fill: INK });
    var bigW = estimate(o.bigLabel, 21, 700);
    nodes.push({ text: "kWh", at: [6 + bigW, gy + 30], size: 7.6, fill: MUTED });
    // 环比徽章：只在本月视图且上月有可比数据时出现
    if (o.momText) {
        var mc = o.momUp ? "#45D35F" : HOT;
        var mtw = estimate(o.momText, 7.6, 700);
        nodes.push({ rect: [W - 2 - mtw - 10, gy + 20, mtw + 10, 14], r: 5, fill: a(mc, 0.14) });
        nodes.push({
            text: o.momText, at: [W - 2 - 5, gy + 30], size: 7.6, weight: 700,
            align: "right", fill: mix(mc, INK, 0.35)
        });
    }
    nodes.push({ text: o.sub, at: [2, gy + 44], size: 7.2, fill: FAINT, max_width: W - 4 });

    // ---- 柱状图：日=近两周 / 月=本月逐日 / 年=今年逐月
    var bars = o.bars || [];
    var bx = 2, bw0 = W - 4, bh = 54;
    var byTop = gy + 56, byBase = byTop + bh;
    nodes.push({ line: [bx, byBase, bx + bw0, byBase], stroke: GRID, width: 1 });
    var bmax = 0.01;
    for (var bi = 0; bi < bars.length; bi++) bmax = Math.max(bmax, n(bars[bi].v, 0));
    var gapB = bars.length > 20 ? 1.6 : (bars.length > 8 ? 3 : 10);
    var bwid = Math.min(46, Math.max(1.6, (bw0 - gapB * Math.max(0, bars.length - 1)) / Math.max(1, bars.length)));
    var peakIdx = -1;
    for (var bj = 0; bj < bars.length; bj++) {
        if (barPeakOf(bars, bj)) peakIdx = bj;
    }
    function barPeakOf(arr, idx) {
        var v = n(arr[idx].v, 0);
        for (var z = 0; z < arr.length; z++) if (n(arr[z].v, 0) > v + 0.001) return false;
        return v > 0.01;
    }
    for (var bk = 0; bk < bars.length; bk++) {
        var br = bars[bk], bval = n(br.v, 0);
        var hh = Math.max(1.4, bval / bmax * (bh - 6));
        var px0 = bx + bk * (bwid + gapB);
        var isNow = !!br.today;
        if (br.empty) {
            // 没归档的月份：只留一根底槽，不冒充成 0 发电
            nodes.push({ rect: [px0, byBase - 3, bwid, 3], r: 1.5, fill: "#262A31" });
        } else {
            nodes.push({
                rect: [px0, byBase - hh, bwid, hh], r: Math.min(2.4, bwid / 2),
                fill: isNow ? C_PV : a(C_PV, 0.38)
            });
            if (isNow) nodes.push({ rect: [px0, byBase - hh, bwid, Math.min(3, hh)], r: 1.5, fill: mix(C_PV, "#FFFFFF", 0.45) });
            // 最高那根标数值，其余不标，免得 31 根柱子糊成一片
            if (bk === peakIdx && bwid >= 6) {
                nodes.push({
                    text: bval.toFixed(1), at: [px0 + bwid / 2, byBase - hh - 4], size: 7,
                    align: "center", fill: mix(C_PV, INK, 0.4)
                });
            }
        }
        // 横轴标签：一屏能放下就全标，太密时按间隔挑
        var showLab = bars.length <= 14 || bk === 0 || bk === bars.length - 1 || (bk % Math.ceil(bars.length / 6) === 0);
        if (showLab) {
            var lab = o.barUnit === "月" ? (br.label || "").replace(" 月", "") : br.d.slice(3, 5);
            nodes.push({
                text: lab, at: [px0 + bwid / 2, byBase + 10], size: 6.6,
                align: "center", fill: isNow ? mix(C_PV, INK, 0.3) : (br.empty ? "#3A3F47" : FAINT)
            });
        }
    }
    // ---- 电费：本月 / 今日 / 日均 / 预计月末，四格 + 一行明细
    var fy = byBase + 30;
    nodes.push({ line: [0, fy, W, fy], stroke: GRID, width: 1 });
    nodes.push({ text: "电费", at: [2, fy + 14], size: 8, fill: MUTED });
    nodes.push({ text: "电价 ¥" + (o.price || 0).toFixed(2) + "/kWh · 上月 " + money(o.costPrev), at: [W - 2, fy + 14], size: 7.2, align: "right", fill: FAINT });
    var costs = [
        ["本月", o.costMonth, true],
        ["今日", o.costDay, false],
        ["日均", o.costMonth / Math.max(1, o.monthDays || 1), false],
        ["预计月末", o.costForecast, false]
    ];
    for (var k = 0; k < costs.length; k++) {
        var kx = k * 96, ky = fy + 22;
        if (k) nodes.push({ line: [kx - 6, ky + 3, kx - 6, ky + 30], stroke: GRID, width: 1 });
        nodes.push({ text: costs[k][0], at: [kx + 2, ky + 8], size: 7, fill: FAINT });
        nodes.push({
            text: money(costs[k][1]), at: [kx + 2, ky + 26], size: 12.5, weight: 700,
            fill: costs[k][2] ? INK : mix(INK, MUTED, 0.35)
        });
    }
    // ---- 供电结构条：绿=自用发电顶掉的电，灰=从电网买的电，长度按本月用电总量
    var barY = fy + 54, barH = 5;
    var useTot = Math.max(0.01, n(o.loadMonth, 0));
    var ownFrac = clamp(n(o.selfKwh, 0) / useTot, 0, 1);
    nodes.push({ rect: [2, barY, W - 4, barH], r: 2.5, fill: "#FFFFFF10" });
    if (ownFrac > 0.002) nodes.push({ rect: [2, barY, Math.max(1.5, (W - 4) * ownFrac), barH], r: 2.5, fill: a("#45D35F", 0.72) });
    nodes.push({
        text: "本月买电 " + fmtKwh(o.buyMonth) + " kWh（每天 " + fmtKwh(o.dayAvg) + "）· 自给 " + Math.round(ownFrac * 100) + "%",
        at: [2, fy + 72], size: 7.2, fill: FAINT, max_width: W - 4
    });
    nodes.push({ text: o.saveText, at: [2, fy + 84], size: 7.2, fill: a("#45D35F", 0.85), max_width: W - 4 });

    // ---- 调试四开关：状态 / 日夜 / 天气 / SOC，点一下往后切，也可以滚轮上下
    var chipY = VIEW - 26, chipH = 22, chipGap = 4, chipX = 6;
    var chipW = Math.floor((W - chipX * 2 - chipGap * 3) / 4);
    var chips = [
        { id: "sim-f", k: "状态", v: (o.simF > 0 && SIMF[o.simF]) ? SIMF[o.simF].n : "实时", on: o.simF > 0, c: o.color },
        { id: "sim-d", k: "日夜", v: SIMD[o.simD] || "实时", on: o.simD > 0, c: C_PV },
        { id: "sim-w", k: "天气", v: SIMW_NAME[o.simW] || "实时", on: o.simW > 0, c: C_PV },
        { id: "sim-s", k: "SOC", v: (o.simS > 0) ? SIM_SOC[o.simS] + "%" : "实时", on: o.simS > 0, c: C_BATT }
    ];
    for (var ci = 0; ci < chips.length; ci++) {
        var cp = chips[ci], ccx = chipX + ci * (chipW + chipGap);
        nodes.push({
            rect: [ccx, chipY, chipW, chipH], r: 8, fill: cp.on ? a(cp.c, 0.13) : "#FFFFFF08",
            stroke: cp.on ? a(cp.c, 0.55) : "#FFFFFF14", width: 1
        });
        nodes.push({ text: cp.k, at: [ccx + 9, chipY + 14], size: 7, fill: FAINT });
        nodes.push({ text: cp.v, at: [ccx + 33, chipY + 14], size: 9.5, weight: 700, fill: cp.on ? mix(cp.c, INK, 0.5) : INK });
        // 上下箭头：竖杆 + 三角头（原来是字符 ⇅，宿主字体缺字形会画成方块）
        var ac = a(cp.c, cp.on ? 0.85 : 0.4);
        var ax0 = ccx + chipW - 12, ay0 = chipY + 6;
        nodes.push({ line: [ax0, ay0 + 1.6, ax0, ay0 + 9.6], stroke: ac, width: 1 });
        nodes.push({ line: [ax0 - 2.4, ay0 + 4, ax0, ay0 + 1.6], stroke: ac, width: 1, cap: "round" });
        nodes.push({ line: [ax0, ay0 + 1.6, ax0 + 2.4, ay0 + 4], stroke: ac, width: 1, cap: "round" });
        nodes.push({ line: [ax0 + 4, ay0 + 2, ax0 + 4, ay0 + 10], stroke: ac, width: 1 });
        nodes.push({ line: [ax0 + 1.6, ay0 + 7.6, ax0 + 4, ay0 + 10], stroke: ac, width: 1, cap: "round" });
        nodes.push({ line: [ax0 + 4, ay0 + 10, ax0 + 6.4, ay0 + 7.6], stroke: ac, width: 1, cap: "round" });
        nodes.push({
            id: cp.id, rect: [ccx, chipY, chipW, chipH], r: 8, fill: "#00000000",
            hit: { action: cp.id }
        });
    }
}

// ---- 图例：照官方「概览」那张能量流，五个部件 + 四种颜色排成一张长方形示意图 ------
function legendNodes(nodes) {
    // ---- 一、能量流示意：光伏左上 / 电网右上 / 逆变器居中 / 电池左下 / 负载右下
    nodes.push({ text: "能量流", at: [2, 14], size: 8.5, fill: MUTED });
    nodes.push({ text: "箭头 = 电流方向 · 圆点 = 此刻流向", at: [W - 2, 14], size: 6.5, align: "right", fill: FAINT });

    function seg(x1, y1, x2, y2, col) {
        nodes.push({ line: [x1, y1, x2, y2], stroke: a(col, 0.45), width: 1.2, cap: "round", dash: [3, 3] });
    }
    function arrow(x, y, dir, col, op) {
        var s = 3.1, b = 4.6, p1, p2;
        if (dir === "r") { p1 = [x - b, y - s]; p2 = [x - b, y + s]; }
        else if (dir === "l") { p1 = [x + b, y - s]; p2 = [x + b, y + s]; }
        else if (dir === "d") { p1 = [x - s, y - b]; p2 = [x + s, y - b]; }
        else { p1 = [x - s, y + b]; p2 = [x + s, y + b]; }
        nodes.push({
            points: [[p1[0], p1[1]], [x, y], [p2[0], p2[1]]],
            stroke: a(col, op === undefined ? 0.95 : op), width: 1.3, cap: "round"
        });
    }
    function dot(x, y, col) {
        nodes.push({ circle: [x, y, 4.6], fill: a(col, 0.13) });
        nodes.push({ circle: [x, y, 1.9], fill: col, glow: true });
    }
    function part(cx, cy, key, name, note, col) {
        nodes.push({ circle: [cx, cy, 19], stroke: a(col, 0.5), width: 1.2, fill: "#00000000" });
        drawIcon(nodes, ICON[key], cx - 12, cy - 12, 24, col, 1.25);
        nodes.push({ text: name, at: [cx, cy + 31], size: 8.5, weight: 700, align: "center", fill: INK });
        nodes.push({ text: note, at: [cx, cy + 42], size: 6.5, align: "center", fill: FAINT });
    }

    var PVX = 54, GRX = 333, IVX = 193, IVY = 104, LOWY = 156;

    // 布线：虚线肘形，电池 / 电网 双向（主箭头 + 一路淡的反向箭头）
    seg(PVX + 19, 46, 170, 46, C_PV);
    seg(170, 46, 170, 82, C_PV);
    arrow(170, 83, "d", C_PV);

    seg(GRX - 19, 46, 216, 46, C_GRID);
    seg(216, 46, 216, 82, C_GRID);
    arrow(216, 83, "d", C_GRID);
    arrow(216, 99, "u", C_GRID, 0.34);

    seg(PVX + 19, LOWY, 170, LOWY, C_BATT);
    seg(170, LOWY, 170, 126, C_BATT);
    arrow(170, 125, "u", C_BATT);
    arrow(170, 141, "d", C_BATT, 0.34);

    seg(216, 125, 216, LOWY, C_LOAD);
    seg(216, LOWY, GRX - 19, LOWY, C_LOAD);
    arrow(GRX - 19, LOWY, "r", C_LOAD);

    dot(122, 46, C_PV);
    dot(266, 46, C_GRID);
    dot(122, LOWY, C_BATT);
    dot(266, LOWY, C_LOAD);

    // 五个部件
    part(PVX, 46, "pv", "光伏", "青 · 发电曲线", C_PV);
    part(GRX, 46, "grid", "电网", "蓝 · 市电曲线", C_GRID);
    part(GRX, LOWY, "load", "负载", "紫 · 用电曲线", C_LOAD);
    nodes.push({ circle: [PVX, LOWY, 19], stroke: a(C_BATT, 0.5), width: 1.2, fill: "#00000000" });
    nodes.push({ rect: [PVX - 11, LOWY - 6.5, 19, 13], r: 2.6, stroke: C_BATT, width: 1.2, fill: "#00000000" });
    nodes.push({ rect: [PVX + 8.6, LOWY - 3, 2.2, 6], r: 1, fill: C_BATT });
    nodes.push({ rect: [PVX - 8.6, LOWY - 4, 9, 8], r: 1.4, fill: a(C_BATT, 0.8) });
    nodes.push({ text: "电池", at: [PVX, LOWY + 31], size: 8.5, weight: 700, align: "center", fill: INK });
    nodes.push({ text: "琥珀 · 电量曲线", at: [PVX, LOWY + 42], size: 6.5, align: "center", fill: FAINT });
    nodes.push({ circle: [IVX, IVY, 19], stroke: a("#C9D1DA", 0.5), width: 1.2, fill: "#00000000" });
    drawIcon(nodes, ICON.inv, IVX - 12, IVY - 12, 24, "#C9D1DA", 1.25);
    // 逆变器标签放左侧当注记：正下方就是电池/负载两条竖线，居中排会压线
    nodes.push({ text: "逆变器", at: [164, 99], size: 8.5, weight: 700, align: "right", fill: INK });
    nodes.push({ text: "灰 · 不单独出曲线", at: [164, 111], size: 6.5, align: "right", fill: FAINT });

    nodes.push({
        text: "电池、电网都是双向的：充电朝里、放电朝外，卖电朝外、买电朝里",
        at: [2, 209], size: 6.5, fill: FAINT, max_width: W - 4
    });
    nodes.push({ line: [0, 220, W, 220], stroke: GRID, width: 1 });

    // ---- 二、供电状态色阶：3×3 方块，颜色从绿走到红
    nodes.push({ text: "供电状态", at: [2, 234], size: 8.5, fill: MUTED });
    nodes.push({ text: "绿 → 红 = 自给 → 全靠市电", at: [W - 2, 234], size: 6.5, align: "right", fill: FAINT });
    var rows = [
        ["自给", "#45D35F", "电池满 · 光伏自己带得动"],
        ["直供", "#49D345", "光伏够用 · 电池不动"],
        ["充电", "#59D345", "边带负载边充电池"],
        ["光储", "#74D345", "光伏 + 电池一起供"],
        ["电池", "#A8C445", "光伏没出力 · 全靠电池"],
        ["低电", "#D3A145", "电池见底 · 转橙"],
        ["补电", "#D3A345", "光伏不够 · 市电补差"],
        ["市电", "#D34C45", "光伏停 · 全靠电网"],
        ["待机", "#7C8794", "没有负载 · 也不发电"]
    ];
    for (var r = 0; r < rows.length; r++) {
        var col2 = r % 3, row2 = Math.floor(r / 3);
        var x = col2 * 129, y = 244 + row2 * 54;
        nodes.push({ circle: [x + 9, y + 9, 4.6], fill: rows[r][1] });
        nodes.push({ circle: [x + 9, y + 9, 8.6], fill: a(rows[r][1], 0.14) });
        nodes.push({ text: rows[r][0], at: [x + 22, y + 13], size: 9.5, weight: 700, fill: INK });
        nodes.push({ text: rows[r][2], at: [x + 2, y + 33], size: 6.5, fill: FAINT, max_width: 118 });
    }
    nodes.push({ line: [0, 405, W, 405], stroke: GRID, width: 1 });

    // ---- 三、四路曲线与外框颜色
    nodes.push({ text: "四路曲线", at: [2, 419], size: 8.5, fill: MUTED });
    var series = [["发电", C_PV], ["电池", C_BATT], ["市电", C_GRID], ["负载", C_LOAD]];
    for (var s = 0; s < series.length; s++) {
        nodes.push({ circle: [10 + s * 92, 437, 3], fill: series[s][1] });
        nodes.push({ text: series[s][0], at: [17 + s * 92, 441], size: 8.5, fill: INK });
    }
    nodes.push({ text: "橙色虚线 = 满充保护点，蓝色虚线 = 欠压保护点", at: [2, 459], size: 6.5, fill: FAINT, max_width: W - 4 });
}

// SOC 只认我们自己模型算的那个读数（socEst.soc），其它来源一律不看。
// 逆变器自带的那套电压映射值会随静置回弹、带载压降、低温乱跳，不参与任何显示和判断。
function modelSoc(st) {
    var est = st && st.battery && st.battery.socEst;
    if (est && typeof est.soc === "number" && isFinite(est.soc)) return clamp(est.soc, 0, 100);
    return 0;
}

// ---- 调试模拟：主页底部三个开关，临时顶掉实时读数，用来核对各种状态下的画法
// 状态是「必填字段 + 自己算平账」：市电 = 发电 - 负载 + 电池（电池负=充电，市电负=买电）
var SIMF = [
    null,
    { n: "自给", pv: 1.00, load: 0.90, batt: 0, soc: 100 },
    { n: "直供", pv: 0.95, load: 0.90, batt: 0, soc: 63 },
    { n: "充电", pv: 2.05, load: 0.85, batt: -1.20, soc: 42 },
    { n: "光储", pv: 0.60, load: 1.20, batt: 0.60, soc: 55 },
    { n: "电池", pv: 0, load: 0.90, batt: 0.90, soc: 45 },
    { n: "低电", pv: 0, load: 0.90, batt: 0.90, soc: 8 },
    { n: "补电", pv: 0.35, load: 1.40, batt: 0, soc: 55 },
    { n: "市电", pv: 0, load: 0.80, batt: 0, soc: 70 },
    { n: "待机", pv: 0, load: 0, batt: 0, soc: 0 }
];
var SIMD = ["实时", "白天", "黑夜"];
var SIMW = [[0, 0], [1, 12], [2, 9], [3, 4], [61, 6], [71, -3]];
var SIMW_NAME = ["实时", "晴", "多云", "阴", "雨", "雪"];
// 电池 SOC：0 = 跟桥走实时，其余按 5% 一档硬顶上去（只顶首页，曲线页照旧）
var SIM_SOC = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100];

function mixObj(o) { var r = {}, k; for (k in (o || {})) r[k] = o[k]; return r; }

function applySim(st, f, d, w, so) {
    var s = {}, k;
    for (k in st) s[k] = st[k];
    var m = (f > 0 && SIMF[f]) ? SIMF[f] : null;
    if (m) {
        s.pv = mixObj(st.pv);
        s.pv.power = m.pv * 1000;
        s.pv.voltage = m.pv > 0 ? 330 : 0;
        s.pv.current = m.pv > 0 ? m.pv * 1000 / 330 : 0;
        s.battery = mixObj(st.battery);
        s.battery.socEst = mixObj(st.battery && st.battery.socEst);
        s.battery.powerKw = m.batt;
        s.battery.socEst.soc = m.soc;
        s.load = mixObj(st.load);
        s.load.powerKw = m.load;
        s.grid = mixObj(st.grid);
        s.grid.powerKw = m.pv - m.load + m.batt;
    }
    if (so > 0) {
        // SOC 这一档优先级最高：状态档里自带的 soc 也要被它顶掉，方便单独验证某一档电量
        if (!s.battery) s.battery = mixObj(st.battery);
        if (!s.battery.socEst) s.battery.socEst = mixObj(st.battery && st.battery.socEst);
        s.battery.socEst.soc = SIM_SOC[so];
    }
    if (d > 0 || w > 0) {
        s.weather = mixObj(st.weather);
        if (d > 0) s.weather.day = (d === 1);
        if (w > 0 && SIMW[w]) { s.weather.code = SIMW[w][0]; s.weather.temp = SIMW[w][1]; }
    }
    return s;
}

function buildCanvas(st, sel, probe, dayKey, dOpen, pkM, pkD, esel, simF, simD, simW, simS) {
    // 首页永远是实时读数：选过的历史日期只留在曲线页回放，不许跟着回首页，
    // 否则日期一留就变成「首页一直在演 12-11 那一整天」，看着像数据不刷新。
    if (sel === "home") dayKey = null;
    // 调试开关只顶掉首页的实时读数，四个曲线页照旧走桥里的真实数据
    if (sel === "home" && st && ((simF || 0) > 0 || (simD || 0) > 0 || (simW || 0) > 0 || (simS || 0) > 0)) {
        st = applySim(st, simF || 0, simD || 0, simW || 0, simS || 0);
    }
    // 秒级时间戳换算成本地「月-日」，跟历史日归档的 d 字段同一个写法
    // 注意：插件沙箱里的 Date 取本地字段走的是 UTC，必须自己加 +8 再用 getUTC*，
    // 否则 12-11 00:00(+08) 会被算成 12-10（"点今天回 12-10" 就是这么来的）
    function mdOf(ts) {
        var d = new Date((ts + 8 * 3600) * 1000);
        var m = d.getUTCMonth() + 1, dd = d.getUTCDate();
        return (m < 10 ? "0" : "") + m + "-" + (dd < 10 ? "0" : "") + dd;
    }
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

    // 云端 batteryPercentage 是电压映射值，静置回弹后虚高，压根不能当读数；
    // 一律用桥里那个自学习模型的估算值，模型说 0 就是 0，不再偷偷退回 BMS。
    var est = (st.battery && st.battery.socEst) || null;
    var socEst = modelSoc(st);
    var socKwh = est ? n(est.leftKwh, 0) : 0;
    var socFloor = est ? n(est.floorSoc, 0) : 0;
    var battV = n(st.battery && st.battery.voltage, 0);
    var battKw = deadband(st.battery && st.battery.powerKw);
    // 模型判 SOC≈0 就是空的：空了不画放电，读数也显示 0.00
    if (socEst <= 2.05 && battKw > 0) battKw = 0;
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
    var low = socEst > 0 && socEst < 25;
    var clock = clockOf(st.updatedAt);
    var today = st.today || {};
    var raw = today.ts || [];
    // 云端时间戳是 UTC 秒，要换算成「当天 0 点起的秒数」才能落在 0~24 时的横轴上
    var startTs = n(today.startTs, 0);
    var ts = [];
    var S = {
        pv: today.pv || [],
        batt: today.batt || [],
        grid: today.grid || [],
        load: today.load || [],
        soc: today.soc || []
    };
    var estPts = today.socEst || [];
    var ETS = [], ESOC = [];
    // ---- 历史日：桥把过去每一天压成定步长数组（功率 ×100 的整数，SOC ×10）
    var days = st.days || [];
    var hist = null;
    // 选到「今天」就按实时算：归档里今天只有半截，不能拿它冒充完整一天
    var todayMd = st && st.today && st.today.startTs ? mdOf(st.today.startTs) : "";
    if (dayKey && todayMd && dayKey === todayMd) dayKey = null;
    if (dayKey && days.length) {
        for (var di = 0; di < days.length; di++) if (days[di].d === dayKey) hist = days[di];
    }
    if (hist) {
        var stp = n(hist.step, 600);
        var cols = { pv: [], batt: [], grid: [], load: [], soc: [] };
        for (var hi = 0; hi < (hist.pv || []).length; hi++) {
            ts.push(hi * stp);
            cols.pv.push(n(hist.pv[hi], 0) / 100);
            cols.load.push(n(hist.load[hi], 0) / 100);
            cols.grid.push(n(hist.grid[hi], 0) / 100);
            cols.batt.push(n(hist.batt[hi], 0) / 100);
            cols.soc.push(0);
            ETS.push(hi * stp);
            ESOC.push(n((hist.socEst || [])[hi], 0) / 10);
        }
        S = cols;
        dayKey = hist.d;
    } else {
        for (var i = 0; i < raw.length; i++) {
            var off = n(raw[i], 0) - startTs;
            if (off >= 0 && off <= 86400) ts.push(off);
        }
        for (var e = 0; e < estPts.length; e++) {
            var eoff = n(estPts[e][0], 0) - startTs;
            if (eoff >= 0 && eoff <= 86400) { ETS.push(eoff); ESOC.push(n(estPts[e][1], 0)); }
        }
        dayKey = null;
    }
    function estAt(off) {
        if (!ETS.length) return null;
        var lo = 0, hi = ETS.length - 1;
        while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (ETS[mid] <= off) lo = mid; else hi = mid; }
        var best = Math.abs(ETS[lo] - off) <= Math.abs(ETS[hi] - off) ? lo : hi;
        return Math.abs(ETS[best] - off) < 1200 ? ESOC[best] : null;
    }

    // 设备夜间偶发把「当日发电」清零，用曲线积分兜底，避免今日发电突然掉成 0
    var dayCalc = 0;
    var pairs = Math.min(ts.length, (S.pv || []).length);
    for (var k = 1; k < pairs; k++) {
        var dts = ts[k] - ts[k - 1];
        if (dts <= 0 || dts > 900) dts = 300;
        dayCalc += (n(S.pv[k], 0) + n(S.pv[k - 1], 0)) / 2 * dts / 3600;
    }
    if (day < 0.05 && dayCalc > 0.3) day = dayCalc;

    // 历史日没有「当前值」这回事，读数统一改成那一天自己的峰值/累计
    var histPeak = { pv: 0, batt: 0, grid: 0, load: 0 };
    var histSum = { pv: 0, batt: 0, grid: 0, load: 0 };
    var histSocEnd = 0, histSocPeak = 0;
    var gridIn = 0, gridOut = 0, battChg = 0, battDis = 0;
    if (hist) {
        var keys = ["pv", "batt", "grid", "load"];
        for (var hk = 0; hk < keys.length; hk++) {
            var kk = keys[hk];
            var arrK = S[kk] || [];
            for (var ai = 1; ai < arrK.length; ai++) {
                var vK = n(arrK[ai], 0);
                histPeak[kk] = Math.max(histPeak[kk], kk === "batt" || kk === "grid" ? Math.abs(vK) : vK);
                var dtK = ts[ai] - ts[ai - 1];
                if (dtK <= 0) continue;
                histSum[kk] += (vK + n(arrK[ai - 1], 0)) / 2 * dtK / 3600;
            }
        }
        for (var si = 0; si < ESOC.length; si++) histSocPeak = Math.max(histSocPeak, ESOC[si]);
        // 归档数组是整点铺满的，后面的桶没有数据全是 0，末尾要按 count 取最后一个有效点
        var hc = n(hist.count, ESOC.length);
        histSocEnd = ESOC.length ? ESOC[Math.max(0, Math.min(ESOC.length - 1, hc - 1))] : 0;
        // 取电/送电、充电/放电分开累计，历史日没有实时读数，只能靠积分还原
        for (var gi = 1; gi < ts.length; gi++) {
            var dtG = (ts[gi] - ts[gi - 1]) / 3600;
            if (dtG <= 0) continue;
            var gv = n(S.grid[gi], 0), bv = n(S.batt[gi], 0);
            if (gv < 0) gridIn -= gv * dtG; else gridOut += gv * dtG;
            if (bv < 0) battChg -= bv * dtG; else battDis += bv * dtG;
        }
        day = histSum.pv;
        pvKw = histPeak.pv;
        battKw = histPeak.batt;
        gridKw = histPeak.grid;
        loadKw = histPeak.load;
        socEst = histSocEnd;
    }

    var metrics = [
        {
            key: "home", name: "主页", color: C_PV, series: S.pv, cur: pvKw, text: fmtKwh(day),
            big: null, unit: "", signed: false, symmetric: false, sub: "", rows: [], pct: 0
        },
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
            rows: [["剩余电量", socKwh.toFixed(1) + " kWh"], ["电池电压", battV.toFixed(1) + " V"], ["估算 SOC", socText(socEst)]],
            pct: socEst / 100
        },
        {
            key: "grid", name: "市电", color: C_GRID, series: S.grid, cur: gridKw, text: fmtKw(Math.abs(gridKw)),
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
        },
        {
            key: "legend", name: "图例", color: C_PV, series: S.pv, cur: pvKw, text: "色阶",
            big: null, unit: "", signed: false, symmetric: false, sub: "", rows: [], pct: 0
        }
    ];

    var index = 0;
    for (var m = 0; m < metrics.length; m++) if (metrics[m].key === sel) index = m;
    var pick = metrics[index];
    if (hist) {
        // 历史日的三项明细换成全天口径，电压/电流那些瞬时就没人看了
        pick.sub = dayKey + " 全天";
        if (pick.key === "pv") {
            pick.rows = [["当日发电", fmtKwh(histSum.pv) + " kWh"], ["峰值", fmtKw(histPeak.pv) + " kW"], ["用电", fmtKwh(histSum.load) + " kWh"]];
        } else if (pick.key === "batt") {
            pick.rows = [["放电", fmtKwh(battDis) + " kWh"], ["充电", fmtKwh(battChg) + " kWh"], ["SOC 峰值", Math.round(histSocPeak) + "%"]];
        } else if (pick.key === "grid") {
            pick.rows = [["取电", fmtKwh(gridIn) + " kWh"], ["送电", fmtKwh(gridOut) + " kWh"], ["峰值", fmtKw(histPeak.grid) + " kW"]];
        } else {
            pick.rows = [["用电", fmtKwh(histSum.load) + " kWh"], ["峰值", fmtKw(histPeak.load) + " kW"], ["发电", fmtKwh(histSum.pv) + " kWh"]];
        }
    }

    // ---- 探针：鼠标停在曲线上时，宿主每动一下就把 0~1 的横向比例发回来，
    //      下面的读数、环形、明细全部换成那一刻的数据；鼠标离开宿主补发 -1，恢复实时值。
    var hvIdx = (probe === null || probe === undefined || !(probe >= 0)) ? -1 : nearestIdx(ts, probe);
    var hv = null;
    if (hvIdx >= 0 && hvIdx < ts.length) {
        // SOC 一律取模型曲线上的值；取不到（归档里还没到的桶）就落回当天结束值，别显示 0
        var hvEst = estAt(ts[hvIdx]);
        if (hvEst === null || hvEst === undefined) hvEst = hist ? histSocEnd : n(S.soc[hvIdx], 0);
        hv = {
            t: ts[hvIdx],
            pv: n(S.pv[hvIdx], 0),
            batt: n(S.batt[hvIdx], 0),
            grid: n(S.grid[hvIdx], 0),
            load: n(S.load[hvIdx], 0),
            soc: n(S.soc[hvIdx], 0),
            socEst: hvEst
        };
    }

    // ---- 页签条：选中那块是 RAISED 实底 + 主色细边，没选中的完全透明（照系统性能）
    var tabW = (TAB_W - TAB_GAP * (metrics.length - 1)) / metrics.length;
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
            at: [tx + 8, 33], size: mt.key === "all" ? 9 : 10.5, weight: 700, fill: INK, max_width: tabW - 12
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

    // ---- 主页：拓扑 + 发电量看板，画完就直接收工（不走下面两条曲线那套）
    if (pick.key === "home") {
        var sp = supplyNow(st);
        var price = n(SET.price, 0.5);
        if (!(price > 0)) price = 0.5;

        // 当日：直接用今天的原始序列积分，别受日期滚筒影响
        var tw = st.today || {};
        var tTs = tw.ts || [], tOff = [], tLoad = [], tGrid = [];
        for (var ti = 0; ti < tTs.length; ti++) {
            var tof = n(tTs[ti], 0) - n(tw.startTs, 0);
            if (tof < 0 || tof > 86400) continue;
            tOff.push(tof);
            tLoad.push(n((tw.load || [])[ti], 0));
            tGrid.push(n((tw.grid || [])[ti], 0));
        }
        function kwhOf(vals, times, onlyNeg) {
            var sum = 0;
            for (var i = 1; i < vals.length; i++) {
                var dt = times[i] - times[i - 1];
                if (dt <= 0 || dt > 900) dt = 300;
                var a1 = n(vals[i - 1], 0), a2 = n(vals[i], 0);
                if (onlyNeg) { a1 = Math.max(0, -a1); a2 = Math.max(0, -a2); }
                sum += (a1 + a2) / 2 * dt / 3600;
            }
            return sum;
        }
        var dayLoad = kwhOf(tLoad, tOff, false);
        var dayBuy = kwhOf(tGrid, tOff, true);

        // 历史日：桥把每天压成定步长数组，发电/用电/买电一次性汇总
        var daysPlus = [], dsAll = st.days || [];
        for (var di2 = 0; di2 < dsAll.length; di2++) {
            var hd = dsAll[di2], hstep = n(hd.step, 900);
            var hPv = 0, hLoad2 = 0, hBuy = 0;
            var aPv = hd.pv || [], aLoad = hd.load || [], aGrid = hd.grid || [];
            for (var ha = 0; ha < aPv.length; ha++) {
                hPv += n(aPv[ha], 0) / 100;
                hLoad2 += n(aLoad[ha], 0) / 100;
                hBuy += Math.max(0, -n(aGrid[ha], 0)) / 100;
            }
            daysPlus.push({
                d: hd.d, v: hPv * hstep / 3600, load: hLoad2 * hstep / 3600, buy: hBuy * hstep / 3600
            });
        }
        daysPlus.sort(function (x, y) { return x.d < y.d ? -1 : (x.d > y.d ? 1 : 0); });

        var mmNow = todayMd ? todayMd.slice(0, 2) : "";
        // 上一个月（跨年时 01 的上一个月是 12）
        var mpNum = Number(mmNow) - 1;
        if (!(mpNum >= 1)) mpNum = 12;
        var mmPrev = (mpNum < 10 ? "0" : "") + mpNum;
        var monthLoad2 = 0, monthBuy2 = 0, allLoad2 = 0, allBuy2 = 0;
        var prevLoad2 = 0, prevBuy2 = 0, prevPv2 = 0, prevDays = 0, monthDays = 0;
        var monthList = [], prevList = [];
        for (var mi2 = 0; mi2 < daysPlus.length; mi2++) {
            var dp = daysPlus[mi2];
            // 归档里「今天」只有半截，整天口径一律用实时积分顶掉，别让今天看着比昨天小一半
            var isT = !!todayMd && dp.d === todayMd;
            dp.v = isT ? day : dp.v;
            dp.load = isT ? dayLoad : dp.load;
            dp.buy = isT ? dayBuy : dp.buy;
            dp.today = isT;
            allLoad2 += dp.load;
            allBuy2 += dp.buy;
            if (!mmNow || dp.d.slice(0, 2) === mmNow) {
                monthLoad2 += dp.load; monthBuy2 += dp.buy; monthDays++;
                monthList.push(dp);
            } else if (dp.d.slice(0, 2) === mmPrev) {
                prevLoad2 += dp.load; prevBuy2 += dp.buy; prevPv2 += dp.v; prevDays++;
                prevList.push(dp);
            }
        }

        // 柱状图：日=近两周逐日，月=本月逐日，年=今年 12 个月（没归档的月留空槽）
        var bars = [], hint = "", barUnit = "日";
        if (esel === "m") {
            bars = monthList;
            hint = "本月逐日 · " + monthDays + " 天";
            barUnit = "日";
        } else if (esel === "y") {
            var byMonth = {}, mHit = 0;
            for (var yb = 0; yb < daysPlus.length; yb++) {
                var mk = daysPlus[yb].d.slice(0, 2);
                if (byMonth[mk] === undefined) mHit++;
                byMonth[mk] = (byMonth[mk] || 0) + daysPlus[yb].v;
            }
            for (var ym = 1; ym <= 12; ym++) {
                var mmk = (ym < 10 ? "0" : "") + ym;
                bars.push({
                    d: mmk + "-01", label: ym + " 月",
                    v: byMonth[mmk] || 0,
                    empty: byMonth[mmk] === undefined,
                    today: mmk === mmNow && byMonth[mmk] !== undefined
                });
            }
            hint = "今年逐月 · 归档 " + mHit + "/12 月";
            barUnit = "月";
        } else {
            bars = daysPlus.slice(Math.max(0, daysPlus.length - 14));
            hint = "近 " + bars.length + " 天";
        }

        // 柱状图自身统计：最高的一根、归档合计、发电自用率
        var barPeak = null, barSum = 0, barCnt = 0;
        for (var bp = 0; bp < bars.length; bp++) {
            if (bars[bp].empty) continue;
            var bv0 = n(bars[bp].v, 0);
            barSum += bv0; barCnt++;
            if (!barPeak || bv0 > n(barPeak.v, 0)) barPeak = bars[bp];
        }
        var barAvg = barCnt ? barSum / barCnt : 0;
        var peakLabel = barPeak ? (barUnit === "月" ? barPeak.label : barPeak.d) : "--";
        // 自用率 = 自发自用的电 ÷ 发电，发电太小的时候算不出来，就显示破折号
        function selfUse(gen, ld, buy) {
            if (!(gen > 0.3)) return "--";
            var own = Math.max(0, Math.min(gen, ld - buy));
            return Math.round(own / gen * 100) + "%";
        }

        var bigLabel, sub, momText = "", momUp = false;
        if (esel === "m") {
            bigLabel = fmtKwh(month);
            sub = "用电 " + fmtKwh(monthLoad2) + " · 买电 " + fmtKwh(monthBuy2) + " · 自用率 " + selfUse(month, monthLoad2, monthBuy2);
            var curAvg = monthDays ? month / monthDays : 0;
            var prevAvg = prevDays ? prevPv2 / prevDays : 0;
            if (prevAvg > 0.05 && curAvg > 0) {
                var mom = (curAvg / prevAvg - 1) * 100;
                momText = "环比 " + (mom >= 0 ? "+" : "") + mom.toFixed(0) + "%";
                momUp = mom >= 0;
            }
        } else if (esel === "y") {
            bigLabel = fmtKwh(barSum);
            sub = "归档 " + barCnt + " 个月 · 买电 " + fmtKwh(allBuy2) + " · 自用率 " + selfUse(barSum, allLoad2, allBuy2)
                + " · 最高 " + (peakLabel || "--");
        } else {
            bigLabel = fmtKwh(day);
            sub = "用电 " + fmtKwh(dayLoad) + " · 买电 " + fmtKwh(dayBuy) + " · 自用率 " + selfUse(day, dayLoad, dayBuy);
        }

var flow = "光伏 " + fmtKw(pvKw) + " → 负载 " + fmtKw(loadKw);
        if (Math.abs(battKw) > 0.02) flow += " · 电池 " + (battKw > 0 ? "放 " : "充 ") + Math.abs(battKw).toFixed(2);
        if (gridKw < -0.02) flow += " · 市电 " + (-gridKw).toFixed(2) + " kW";
        else if (gridKw > 0.02) flow += " · 余电 " + gridKw.toFixed(2) + " 上网";

        // 电费只按「从电网买进来的电」算；自用发电省下的钱单独给一行
        var saveKwh = Math.max(0, monthLoad2 - monthBuy2);
        var nowD = new Date((Date.now() / 1000 + 8 * 3600) * 1000);
        var dim = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth() + 1, 0)).getUTCDate();
        var perDayBuy = monthDays ? monthBuy2 / monthDays : 0;
        homeNodes(nodes, {
            st: st,
            pv: pvKw, batt: battKw, grid: gridKw, load: loadKw, soc: socEst,
            invT: invT, color: sp.color, label: sp.short, flowText: flow,
            esel: esel, bars: bars, hint: hint, bigLabel: bigLabel, sub: sub,
            price: price, momText: momText, momUp: momUp,
            peakLabel: peakLabel, barAvg: barAvg, barUnit: barUnit,
            simF: simF || 0, simD: simD || 0, simW: simW || 0, simS: simS || 0,
            costDay: dayBuy * price,
            costMonth: monthBuy2 * price,
            costAll: allBuy2 * price,
            costPrev: prevBuy2 * price,
            costForecast: perDayBuy * dim * price,
            buyMonth: monthBuy2, buyPrev: prevBuy2, dayAvg: perDayBuy,
            loadMonth: monthLoad2, selfKwh: saveKwh,
            daysInMonth: dim, monthDays: monthDays,
            saveText: "本月自用发电抵 " + money(saveKwh * price) + "（" + fmtKwh(saveKwh) + " kWh 没跟电网买）"
        });
        return { height: VIEW, nodes: [{ clip: [0, 0, W, VIEW], group: nodes }] };
    }

    // ---- 图例页
    if (pick.key === "legend") {
        // 图例单独排版，整体下移一个页签行，别顶到页签上
        var lg = [];
        legendNodes(lg);
        var lh = BODY_Y + 474;
        nodes.push({ group: lg, translate: [0, BODY_Y], scale: 1 });
        return { height: lh, nodes: [{ clip: [0, 0, W, lh], group: nodes }] };
    }

    // ---- 详情：左右两栏，分隔线不另画，直接借用曲线左边界那根 00 时刻竖线
    var by = BODY_Y;
    var color = pick.key === "all" ? C_PV : pick.color;
    var curKw = hv ? hv[pick.key] : pick.cur;
    var curSoc = hv ? hv.socEst : socEst;
    // 右上角一律是「时刻」：悬停就跟指针走，没悬停就停在这天最后一条记录的时刻
    var histLastSec = hist ? Math.max(0, n(hist.count, 0) - 1) * n(hist.step, 900) : 0;
    nodes.push({
        text: hist ? (hmOf(hv ? hv.t : histLastSec) + " · " + dayKey + " 24 小时")
            : ((hv ? hmOf(hv.t) : (clock || "")) + " · " + (hv ? "当日记录" : ((today.label || "今日") + " 24 小时"))),
        at: [W - 2, by + 18],
        size: 8.5, align: "right", fill: hv ? mix(FAINT, INK, 0.55) : (stale ? HOT : FAINT)
    });

    // 左列：环形占比在最上，下面是大读数与明细
    if (pick.key === "all") {
        var legend = [
            ["发电", C_PV, hv ? fmtKw(hv.pv) : fmtKw(pvKw)],
            ["电池", C_BATT, hv ? signed(hv.batt) : signed(battKw)],
            ["市电", C_GRID, hv ? signed(hv.grid) : signed(gridKw)],
            ["负载", C_LOAD, hv ? fmtKw(hv.load) : fmtKw(loadKw)]
        ];
        for (var g = 0; g < legend.length; g++) {
            var ry = by + 40 + g * 44;
            nodes.push({ circle: [8, ry - 4, 2.6], fill: legend[g][1] });
            nodes.push({ text: legend[g][0], at: [15, ry], size: 9, fill: MUTED });
            nodes.push({ text: legend[g][2], at: [96, ry], size: 10, weight: 700, align: "right", fill: INK });
        }
        nodes.push({ text: hv ? hmOf(hv.t) + " 四条曲线数值" : "四条曲线同轴", at: [2, by + 200], size: 8, fill: FAINT });
    } else {
        var cx = 52;
        var cy = by + 50;
        var rad = 39;
        var pv01 = clamp(pick.key === "batt" ? curSoc / 100 : curKw / RATED, 0, 1);
        nodes.push({ arc: { c: [cx, cy], r: rad, start: -90, sweep: 360 }, stroke: a(color, 0.12), width: 7 });
        if (hist && pick.key === "batt" && !hv) {
            // 没在回看某个时刻时，环形给「当天结束时的电量」：和第二天开头的值接得上，跨天不跳；
            // 一旦拖动/悬停在曲线上，就跟着那一刻的估算值走（hv.socEst）
            pv01 = clamp(histSocEnd / 100, 0, 1);
        }
        if (pv01 > 0.01) {
            var sweepDeg = 360 * pv01;
            nodes.push({ arc: { c: [cx, cy], r: rad, start: -90, sweep: sweepDeg }, stroke: color, width: 7, cap: "round" });
            nodes.push({ arc: { c: [cx, cy], r: rad, start: -90, sweep: sweepDeg }, stroke: a(mix(color, "#FFFFFF", 0.45), 0.55), width: 2, cap: "round" });
        }
        nodes.push({ text: pick.key === "batt" ? socText(pv01 * 100) : Math.round(pv01 * 100) + "%", at: [cx, cy + 5], size: 15, weight: 700, align: "center", fill: INK });
        nodes.push({ text: pick.key === "batt" ? (est ? "SOC 估算" : "SOC") : "占额定", at: [cx, cy + rad + 15], size: 7.5, align: "center", fill: FAINT });

        nodes.push({ text: hv ? "回看" : (hist ? "全天峰值" : "当前"), at: [2, by + 118], size: 8, fill: FAINT });
        var heroText = pick.signed
            ? (Math.abs(curKw) < 0.005 ? "0.00" : signed(curKw))
            : fmtKw(curKw);
        nodes.push({ text: heroText, at: [2, by + 142], size: 19, weight: 700, fill: INK });
        var heroW = estimate(heroText, 19, 700);
        if (pick.unit) nodes.push({ text: pick.unit, at: [2 + heroW + 3, by + 142], size: 9, fill: MUTED });
        var badge = hist ? (pick.key === "batt" ? "当日最高 " + Math.round(histSocPeak) + "%" : "峰值")
            : pick.key === "pv" ? (curKw > 0.01 ? "发电中" : "夜间")
            : pick.key === "batt" ? (socEst <= 0.5 ? "已放空" : (Math.abs(curKw) < 0.05 ? "待机" : (curKw > 0 ? "放电中" : "充电中")))
                : pick.key === "grid" ? (curKw < -0.005 ? "取电中" : (curKw > 0.005 ? "送电中" : "不取不送"))
                    : "带载";
        nodes.push({ text: badge, at: [2, by + 157], size: 8, fill: pick.key === "batt" && low ? HOT : MUTED });

        // 行项目：不走探针时用实时值（电压、电流、能量），走探针时换成那一刻能对上的四路数据
        var rows = pick.rows;
        if (hv) {
            if (pick.key === "pv") {
                rows = [["负载", fmtKw(hv.load)], ["市电", signed(hv.grid)], ["电池", signed(hv.batt)]];
            } else if (pick.key === "batt") {
                rows = [["SOC 估算", socText(hv.socEst)], ["发电", fmtKw(hv.pv)], ["负载", fmtKw(hv.load)]];
            } else if (pick.key === "grid") {
                rows = [["发电", fmtKw(hv.pv)], ["负载", fmtKw(hv.load)], ["电池", signed(hv.batt)]];
            } else {
                rows = [["发电", fmtKw(hv.pv)], ["市电", signed(hv.grid)], ["电池", signed(hv.batt)]];
            }
        }
        for (var r = 0; r < rows.length; r++) {
            var rowY = by + 184 + r * 26;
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
    var half = pick.symmetric ? plot[3] / 2 - 2 : plot[3] - 2;
    var base = pick.symmetric ? mid : plot[1] + plot[3];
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
    if (lastDot && !hv) nodes.push({ circle: [lastDot[0][0], lastDot[0][1], 2.2], fill: lastDot[1] });

    // ---- 电池保护点：桥从「电流归零 + 端压站高 + 光伏还在」这套形状里认出来的满充，
    // 以及「放电忽然归零 + 端压掉到底」认出来的欠压。这两个时刻就是 SOC 的 100% / 0% 锚点，
    // 直接打在曲线上，一眼能看出曲线该在哪一刻封顶、哪一刻见底。
    var protList = [];
    if (hist && hist.prot && hist.prot.length) {
        protList = hist.prot;
    } else if (st && st.protect && st.today && st.today.startTs) {
        for (var pj = 0; pj < st.protect.length; pj++) {
            var pe = st.protect[pj];
            var poff = n(pe.ts, 0) - st.today.startTs;
            if (poff >= 0 && poff <= 86400) {
                protList.push([poff, pe.kind === "ovp" ? 0 : 1, Math.round(n(pe.v, 0) * 10)]);
            }
        }
    }
    for (var pk = 0; pk < protList.length; pk++) {
        var pAt = n(protList[pk][0], -1);
        if (pAt < 0 || pAt > 86400) continue;
        var pX = r1(plot[0] + plot[2] * (pAt / 86400));
        var isOvp = n(protList[pk][1], 0) === 0;
        var pC = isOvp ? "#FF8066" : "#6EB2FA";
        nodes.push({ line: [pX, plot[1] + 3, pX, plot[1] + plot[3]], stroke: a(pC, 0.26), width: 1, dash: [2, 4] });
        nodes.push({ line: [pX, plot[1], pX, plot[1] + 6], stroke: a(pC, 0.9), width: 1.6 });
        nodes.push({ circle: [pX, plot[1], 2.1], fill: pC });
        if (protList.length <= 4) {
            nodes.push({ text: isOvp ? "满充" : "欠压", at: [pX, plot[1] - 5], size: 7.5, align: "center", fill: pC });
        }
    }

    // 探针竖线：不悬停不存在；悬停时通高，和刻度竖线同一条基准，交叉点上点一颗高亮点。
    // fade 只作用于离场：跟手位置始终即时到位，鼠标走开时竖线淡出而不是“啪”一下没。
    if (hv) {
        var hx = plot[0] + plot[2] * (hv.t / 86400);
        nodes.push({
            id: "probe-line",
            line: [hx, plot[1], hx, plot[1] + plot[3]],
            stroke: a(mix(color, "#FFFFFF", 0.35), 0.62),
            width: 1,
            fade: PROBE_FADE
        });
        for (var s2 = 0; s2 < seriesList.length; s2++) {
            var v2 = clamp(n(seriesList[s2][0][hvIdx], 0) / maxAbs, -1, 1);
            var y2 = base - half * v2;
            var c2 = seriesList[s2][1];
            nodes.push({ id: "probe-halo-" + s2, circle: [hx, r1(y2), 4.6], fill: a(c2, 0.18), fade: PROBE_FADE });
            nodes.push({ id: "probe-dot-" + s2, circle: [hx, r1(y2), 2.6], fill: c2, fade: PROBE_FADE });
            nodes.push({ id: "probe-core-" + s2, circle: [hx, r1(y2), 1.2], fill: mix(c2, "#FFFFFF", 0.75), fade: PROBE_FADE });
        }
    }

    nodes.push({ text: (pick.symmetric ? "±" : "") + maxAbs.toFixed(1) + " kW", at: [px, by + 24], size: 8, fill: FAINT });

    // 图表热区：宿主探针，指针不用按下，移动就发回横向比例（整块 plot 都算，竖线通高）
    nodes.push({
        id: "probe-" + pick.key,
        rect: [plot[0], plot[1], plot[2], plot[3]],
        fill: "#00000000",
        probe: true,
        hit: { action: "probe" }
    });

    // ---- 左下角日期：左边「今天」回实时，中间日期整块点开三列滚筒，滚轮也先给这块
    var chipX = 2, chipY = by + 248, chipW = 96, chipH = 22;
    var divX = chipX + 74;
    var liveTs = st && st.today && st.today.startTs;
    var liveDay = liveTs ? mdOf(liveTs) : "";
    var shown = hist ? dayKey : (liveDay || "——");
    nodes.push({
        id: "date-chip",
        rect: [chipX, chipY, chipW, chipH], r: 7,
        fill: hist || dOpen ? RAISED : "#202329",
        stroke: a(hist ? C_PV : MUTED, dOpen ? 0.6 : 0.34), width: 1
    });
    // 「今天」原来在滚筒底部，挪到日期左边这个位置，点了回实时
    nodes.push({ id: "date-today-bg", rect: [chipX + 3, chipY + 4, 25, 14], r: 4, fill: a(C_PV, hist ? 0.10 : 0.20) });
    nodes.push({ text: "今天", at: [chipX + 15.5, chipY + 14.2], size: 7.5, align: "center", fill: hist ? MUTED : INK });
    nodes.push({
        id: "date-txt",
        text: shown,
        at: [chipX + 32, chipY + 15], size: 11.5, weight: 700,
        fill: INK
    });
    nodes.push({ line: [divX, chipY + 4, divX, chipY + chipH - 4], stroke: a(MUTED, 0.28), width: 0.8 });
    var ax = divX + 11, ay = chipY + (dOpen ? 13 : 9);
    nodes.push({ line: [ax - 4, ay + (dOpen ? 2 : -2), ax, ay + (dOpen ? -2 : 2)], stroke: MUTED, width: 1.2, cap: "round" });
    nodes.push({ line: [ax, ay + (dOpen ? -2 : 2), ax + 4, ay + (dOpen ? 2 : -2)], stroke: MUTED, width: 1.2, cap: "round" });
    // 日期整块点开（「今天」那格让开）；滚轮在宿主那边也是先落到这块上
    nodes.push({ id: "date-open", rect: [chipX + 28, chipY, chipW - 28, chipH], r: 7, fill: "#00000000", hit: { action: "dopen" } });
    // 热区比药丸大一圈，点偏一点也算点到「今天」
    nodes.push({ id: "date-today", rect: [chipX, chipY, 30, chipH], r: 5, fill: "#00000000", hit: { action: "day-now" } });

    // 详情页内容到底就到曲线刻度那一行（约 340），下面没有东西，高度按内容收，
    // 别跟着首页拉成 544 那么长。声明必须在滚筒遮罩之前：dp-back 要用它算高度，
    // 写在后面会被 var 提升成 undefined，遮罩高度变 NaN，整页画布校验直接失败。
    var detailH = BODY_Y + 295;

    if (dOpen) {
        // 三列滚筒：年 / 月 / 日 各自滚，改年或月之后日会自动收到合法范围
        var dayAll = [];
        for (var dz = 0; dz < days.length; dz++) dayAll.push(days[dz].d);
        dayAll.sort();
        var yearNow = new Date((Date.now() / 1000 + 8 * 3600) * 1000).getUTCFullYear();
        var months = [];
        var dayMap = {};
        for (var dm = 0; dm < dayAll.length; dm++) {
            var mm2 = Number(dayAll[dm].slice(0, 2));
            var dd2 = Number(dayAll[dm].slice(3, 5));
            if (months.indexOf(mm2) < 0) months.push(mm2);
            if (!dayMap[mm2]) dayMap[mm2] = [];
            dayMap[mm2].push(dd2);
        }
        months.sort(function (a, b) { return a - b; });
        var selM = pkM, selD = pkD;
        if (!selM || months.indexOf(selM) < 0) selM = months.length ? months[months.length - 1] : 12;
        var pool = dayMap[selM] || [];
        if (!selD || pool.indexOf(selD) < 0) selD = pool.length ? pool[pool.length - 1] : 1;

        // 点在滚筒之外的空白处就收起：先铺一层透明罩，滚筒画在它上面
        nodes.push({ id: "dp-back", rect: [0, BODY_Y, W, detailH - BODY_Y], fill: "#00000000", hit: { action: "dclose" } });
        // 罩子盖住了日期条，把这两格重新铺回去，免得开着滚筒点不到「今天」
        nodes.push({ id: "date-open2", rect: [chipX + 28, chipY, chipW - 28, chipH], r: 7, fill: "#00000000", hit: { action: "dopen" } });
        nodes.push({ id: "date-today2", rect: [chipX, chipY, 30, chipH], r: 5, fill: "#00000000", hit: { action: "day-now" } });

        var popX = chipX, popW = chipW, rowH = 26, padTop = 4;
        var cols = [
            { key: "y", x: popX + 4, w: 42, vals: [yearNow], sel: 0, fmt: function (v) { return String(v); } },
            { key: "m", x: popX + 46, w: 24, vals: months, sel: Math.max(0, months.indexOf(selM)), fmt: function (v) { return (v < 10 ? "0" : "") + v; } },
            { key: "d", x: popX + 70, w: 22, vals: pool, sel: Math.max(0, pool.indexOf(selD)), fmt: function (v) { return (v < 10 ? "0" : "") + v; } }
        ];
        // 窗口高度固定成五行，选中那一行永远钉在正中间——滚动时蓝条不会上下跳
        var upMax = 2, downMax = 2;
        var popH = padTop * 2 + 5 * rowH;
        var popY = chipY - popH - 4;
        var cY = popY + padTop + 2.5 * rowH;
        nodes.push({ id: "pk-bg", rect: [popX, popY, popW, popH], r: 10, fill: SURFACE, stroke: a(MUTED, 0.26), width: 1, hit: { action: "pkbg" } });
        nodes.push({ id: "pk-band", rect: [popX + 3, cY - rowH / 2, popW - 6, rowH], r: 7, fill: a(C_PV, 0.11) });
        nodes.push({ id: "pk-l1", line: [popX + 8, cY - rowH / 2, popX + popW - 8, cY - rowH / 2], stroke: a(C_PV, 0.34), width: 0.8 });
        nodes.push({ id: "pk-l2", line: [popX + 8, cY + rowH / 2, popX + popW - 8, cY + rowH / 2], stroke: a(C_PV, 0.34), width: 0.8 });
        for (var ci = 0; ci < cols.length; ci++) {
            var col = cols[ci];
            // 整列都能滚：先把列底铺上，行的小热区叠在上面
            nodes.push({
                id: "pkc-" + col.key,
                rect: [col.x, cY - (upMax + 0.5) * rowH, col.w, (upMax + downMax + 1) * rowH], r: 6,
                fill: "#00000000",
                hit: { action: "pk-" + col.key + "-" + col.vals[col.sel] }
            });
            for (var o = -upMax; o <= downMax; o++) {
                var vi = col.sel + o;
                if (vi < 0 || vi >= col.vals.length) continue;
                var dist = Math.abs(o);
                var sz2 = dist === 0 ? 13 : (dist === 1 ? 10 : 7.5);
                var tone = dist === 0 ? 1 : (dist === 1 ? 0.6 : 0.26);
                nodes.push({
                    id: "pk-" + col.key + "-" + vi,
                    text: col.fmt(col.vals[vi]),
                    at: [col.x + col.w / 2, cY + o * rowH + sz2 * 0.34],
                    size: sz2, align: "center", weight: dist === 0 ? 700 : 400,
                    fill: mix(FAINT, INK, tone),
                    animate: { ms: 180, ease: "linear" }
                });
                nodes.push({
                    id: "pkh-" + col.key + "-" + vi,
                    rect: [col.x, cY + o * rowH - rowH / 2, col.w, rowH], r: 6,
                    fill: "#00000000",
                    hit: { action: "pk-" + col.key + "-" + col.vals[vi] }
                });
            }
        }
        // 上/下还有行才加渐隐；位置固定，蓝条那一行不受影响
        if (cols[1].sel > 0 || cols[2].sel > 0 || cols[0].sel > 0) nodes.push({ id: "pk-f1", rect: [popX + 1, popY, popW - 2, padTop + 16], fill: { linear: [[0, popY], [0, popY + padTop + 16]], stops: [[0, "#181A1EF2"], [1, "#181A1E00"]] } });
        if (cols[1].sel < cols[1].vals.length - 1 || cols[2].sel < cols[2].vals.length - 1) nodes.push({ id: "pk-f2", rect: [popX + 1, popY + popH - padTop - 16, popW - 2, padTop + 16], fill: { linear: [[0, popY + popH - padTop - 16], [0, popY + popH]], stops: [[0, "#181A1E00"], [1, "#181A1EF2"]] } });
    }
    return {
        height: detailH,
        nodes: [{
            clip: [0, 0, W, detailH],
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
    var soc = Math.round(modelSoc(st));
    var pv = n(st.pv && st.pv.power, 0) / 1000;
    var load = n(st.load && st.load.powerKw, 0);
    var grid = n(st.grid && st.grid.powerKw, 0);
    var batt = deadband(load - pv + grid);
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


// ---------------------------------------------------------------- 岛上常驻图标
// 岛收起来的时候，右边挂一个小圆环：外环走 SOC，环心那颗点的颜色就是「这套系统此刻过得好不好」。
// 绿 → 黄 → 橙 → 红 是连续算出来的，不是按档位硬切：分数看三件事——
//   ① 负载有多少是市电买来的（权重最大，这是「自给」的本质）
//   ② 光伏出力够不够覆盖负载
//   ③ 电池还剩多少（夜里纯靠电池时，就是它在决定颜色多绿）
// 所以同样是「电池供电」，剩 90% 是黄绿、剩 10% 是橙红，中间过渡不会有突跳。
function hueHex(h, sat, li) {
    var c = (1 - Math.abs(2 * li - 1)) * sat;
    var hp = (((h % 360) + 360) % 360) / 60;
    var x = c * (1 - Math.abs(hp % 2 - 1));
    var r = 0, g = 0, b = 0;
    if (hp < 1) { r = c; g = x; }
    else if (hp < 2) { r = x; g = c; }
    else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; }
    else if (hp < 5) { r = x; b = c; }
    else { r = c; b = x; }
    var m = li - c / 2;
    var one = function (v) {
        var q = Math.round((v + m) * 255);
        q = Math.max(0, Math.min(255, q));
        return (q < 16 ? "0" : "") + q.toString(16).toUpperCase();
    };
    return "#" + one(r) + one(g) + one(b);
}

// 把实时 state 折算成一路「供电态势」。batt 正=放电、负=充电（直流端），grid 负=买电。
// 图例「供电状态」九档色（绿 → 红）：常驻小图标和色点都用这套，不再按分数插值
var SUPPLY_COLORS = { "自给": "#45D35F", "直供": "#49D345", "充电": "#59D345", "光储": "#74D345",
    "电池": "#A8C445", "低电": "#D3A145", "补电": "#D3A345", "市电": "#D34C45", "待机": "#7C8794" };

function supplyNow(st) {
    var pv = Math.max(0, n(st.pv && st.pv.power, 0) / 1000);
    var load = Math.max(0, n(st.load && st.load.powerKw, 0));
    var grid = n(st.grid && st.grid.powerKw, 0);
    var dc = !!(st.battery && st.battery.source === "dc");
    var batt = dc ? n(st.battery.powerKw, 0) : deadband(load - pv + grid);
    var soc = modelSoc(st);
    // 我们自己的模型判电池空了（≤2%），就不再认这笔放电：画面上电池停流、只显示 0.00，
    // 不然会出现「0% 的电池还在放电」这种自相矛盾的画面。
    if (soc <= 2.05 && batt > 0) batt = 0;
    var buy = Math.max(0, -grid);
    var dis = Math.max(0, batt);
    var charge = Math.max(0, -batt);
    var stale = !!st.stale;
    var base = Math.max(load, 0.25);
    var cover = clamp(1 - buy / base, 0, 1);          // 不用市电的程度
    // 电池的「质量」按余量打指数折扣：10% 的电池和 90% 的电池，同样在放电，颜色差得很远
    var qBatt = Math.pow(clamp(soc / 100, 0, 1), 1.3);
    var quality = clamp((Math.min(pv, base) + Math.min(dis, base) * qBatt) / base, 0, 1);
    var score = 100 * clamp(0.30 * cover + 0.70 * quality, 0, 1);

    var text = "纯市电";
    if (stale) text = "离线";
    else if (load <= 0.08 && pv <= 0.05 && buy <= 0.05) text = "待机";
    else if (buy <= 0.06 && soc >= 97 && pv >= load * 0.9) text = "满电自给";
    else if (buy <= 0.06 && pv > 0.05 && charge > 0.05) text = "光伏充电";
    else if (buy <= 0.06 && pv >= load * 0.85) text = "光伏直供";
    else if (buy <= 0.06 && pv > 0.05 && dis > 0.05) text = "光储并用";
    else if (buy <= 0.06 && pv <= 0.05 && dis > 0.05) text = "电池供电";
    else if (buy > 0.06 && (pv > 0.05 || dis > 0.05)) text = "市电补充";

    // 短标签：常驻位只有 22 高，两字最稳
    var short = text;
    if (text === "满电自给") short = "自给";
    else if (text === "光伏充电") short = "充电";
    else if (text === "光伏直供") short = "直供";
    else if (text === "光储并用") short = "光储";
    else if (text === "电池供电") short = "电池";
    else if (text === "市电补充") short = "补电";
    else if (text === "纯市电") short = "市电";
    // 电池见底：从「电池」降到「低电」，跟图例九档对齐
    if (short === "电池" && soc <= 15) short = "低电";

    // 几条语义封顶：纯电池供电时颜色由电量决定（10% 就该是橙红，哪怕一点市电都没买）；
    // 满电自给是最优，充电中略低一档，好让两种绿分得开
    if (text === "满电自给") score = 100;
    else if (text === "光伏充电") score = Math.min(score, 85);
    else if (text === "光伏直供") score = Math.min(score, 90);
    else if (text === "光储并用") score = Math.min(score, 76);
    else if (text === "电池供电") score = Math.min(score, 20 + 0.78 * soc);
    else if (text === "纯市电") score = Math.min(score, 8);
    score = clamp(score, 0, 100);

    var color = SUPPLY_COLORS[short] || "#8A9099";
    if (stale) color = "#8A9099";

    return {
        text: text, short: short, color: color, score: Math.round(score),
        soc: soc, pv: pv, buy: buy, dis: dis, charge: charge, stale: stale
    };
}

// 常驻小画布：高度固定 22，宽度自己定。环=电量，芯=状态色。
function ringNodes(cx, cy, m, withText) {
    var nodes = [
        { circle: [cx, cy, 6.4], stroke: "$track", width: 2.5 },
        {
            arc: { c: [cx, cy], r: 6.4, start: -90, sweep: clamp(m.soc * 3.6, 4, 360) },
            stroke: m.color, width: 2.5
        },
        { circle: [cx, cy, 2.4], fill: m.color, glow: true }
    ];
    if (withText) nodes.push({ text: m.short, at: [cx + 10.5, cy + 4.2], size: 11, weight: 650, fill: m.color, max_width: 36 });
    return nodes;
}

function pinnedOf(st, input) {
    if (!st) {
        var off = { text: "离线", short: "离线", color: "#8A9099", score: 0, soc: 0 };
        var nodesOff = [
            { circle: [11, 11, 6.4], stroke: "$track", width: 2.5, dash: [2.5, 2.5] },
            { circle: [11, 11, 2.4], fill: "#8A9099" },
            { text: "离线", at: [21.5, 15.2], size: 11, weight: 650, fill: "#8A9099" }
        ];
        return {
            canvas: [{ width: 52, nodes: nodesOff }],
            side_canvas: { width: 30, nodes: [
                { circle: [15, 11, 6.4], stroke: "$track", width: 2.5, dash: [2.5, 2.5] },
                { circle: [15, 11, 2.4], fill: "#8A9099" }
            ] }
        };
    }
    var m = supplyNow(st);
    var out = {
        canvas: [{ width: 58, nodes: ringNodes(11, 11, m, true) }]
    };
    if (input && input.supports_pinned_side_canvas === true) {
        out.side_canvas = { width: 30, nodes: ringNodes(15, 11, m, false) };
    }
    return out;
}

// 上一次取到的 state。点页签时宿主不一定把 source 一起传回来，留一份在模块里兜底，
// 免得切换时画面掉成“未连接”。
var LAST_STATE = null;
// 设置项（input.settings）缓存一份：buildCanvas 是顶层函数，拿不到 refresh 的入参
var SET = {};

// 悬停竖线超过这个时长没收到新的指针位置，就当作鼠标已经离开（宿主那边的收起动作偶尔会丢）
var PROBE_TTL = 60000;

function probeOf(storage) {
    if (!storage || typeof storage.probe !== "number") return null;
    var at = typeof storage.probeAt === "number" ? storage.probeAt : 0;
    if (Date.now() - at > PROBE_TTL) return null;
    return storage.probe;
}

function refresh(input) {
    var st = parseState(input.source);
    if (st) LAST_STATE = st;
    SET = (input && input.settings) || {};
    var sel = (input.storage && input.storage.sel) || "home";
    var probe = probeOf(input.storage);
    var dayKey = (input.storage && input.storage.day) || null;
    var dOpen = !!(input.storage && input.storage.dOpen);
    var pkM = (input.storage && input.storage.pkM) || 0;
    var pkD = (input.storage && input.storage.pkD) || 0;
    var esel = (input.storage && input.storage.esel) || "d";
    var simF = n(input.storage && input.storage.simF, 0);
    var simD = n(input.storage && input.storage.simD, 0);
    var simW = n(input.storage && input.storage.simW, 0);
    var simS = n(input.storage && input.storage.simS, 0);
    return {
        status: summaryText(st || LAST_STATE),
        canvas: buildCanvas(st || LAST_STATE, sel, probe, dayKey, dOpen, pkM, pkD, esel, simF, simD, simW, simS),
        pinned: pinnedOf(st || LAST_STATE, input),
        storage: {
            sel: sel, day: dayKey, dOpen: dOpen ? 1 : 0, pkM: pkM, pkD: pkD, esel: esel,
            simF: simF, simD: simD, simW: simW, simS: simS,
            wheelN: (input.storage && input.storage.wheelN) || 0,
            wheelAt: (input.storage && input.storage.wheelAt) || 0,
            probe: probe,
            probeAt: probe === null ? 0 : (input.storage && input.storage.probeAt) || 0,
            bld: "b15b-v3fx"      // 部署探针：宿主真跑到这份源码就会把它写回记录
        }
    };
}

// 有数据的日子，按时间升序：["11-27", ..., "12-10"]
function allDaysOf(st) {
    var out = [];
    var ds = (st && st.days) || [];
    for (var i = 0; i < ds.length; i++) out.push(ds[i].d);
    out.sort();
    return out;
}

function action(input) {
    var st = parseState(input.source) || LAST_STATE || null;
    if (st) LAST_STATE = st;
    SET = (input && input.settings) || {};
    var sel = (input.storage && input.storage.sel) || "home";
    var probe = probeOf(input.storage);
    var probeAt = (input.storage && typeof input.storage.probeAt === "number") ? input.storage.probeAt : 0;
    var dayKey = (input.storage && input.storage.day) || null;
    var dOpen = !!(input.storage && input.storage.dOpen);
    var pkM = (input.storage && input.storage.pkM) || 0;
    var pkD = (input.storage && input.storage.pkD) || 0;
    var esel = (input.storage && input.storage.esel) || "d";
    var simF = n(input.storage && input.storage.simF, 0);
    var simD = n(input.storage && input.storage.simD, 0);
    var simW = n(input.storage && input.storage.simW, 0);
    var simS = n(input.storage && input.storage.simS, 0);
    var id = (input.action && input.action.id) || "";
    var all = allDaysOf(st);

    function applyDay(d) {
        dayKey = d;
        if (d) { pkM = Number(d.slice(0, 2)); pkD = Number(d.slice(3, 5)); }
    }
    function stepDay(step) {
        if (!all.length) return;
        var cur = dayKey && all.indexOf(dayKey) >= 0 ? all.indexOf(dayKey) : all.length - 1;
        cur = Math.max(0, Math.min(all.length - 1, cur + step));
        applyDay(all[cur]);
    }
    // 分列滚：月份在自己那几列里挪，日子只在本月的日子池里挪
    var months = [], dayMap = {};
    for (var q = 0; q < all.length; q++) {
        var qm = Number(all[q].slice(0, 2)), qd = Number(all[q].slice(3, 5));
        if (months.indexOf(qm) < 0) months.push(qm);
        if (!dayMap[qm]) dayMap[qm] = [];
        dayMap[qm].push(qd);
    }
    months.sort(function (x, y) { return x - y; });
    function pad2(v) { return (v < 10 ? "0" : "") + v; }
    function stepMonth(step) {
        if (!months.length) return;
        var idx = months.indexOf(pkM);
        if (idx < 0) idx = months.length - 1;
        idx = Math.max(0, Math.min(months.length - 1, idx + step));
        pkM = months[idx];
        var p = dayMap[pkM];
        pkD = p[p.length - 1];
        dayKey = pad2(pkM) + "-" + pad2(pkD);
    }
    function stepDayInMonth(step) {
        var p = dayMap[pkM] || (months.length ? dayMap[months[months.length - 1]] : []);
        if (!p || !p.length) return;
        if (!dayMap[pkM]) pkM = months[months.length - 1];
        var idx = p.indexOf(pkD);
        if (idx < 0) idx = p.length - 1;
        idx = Math.max(0, Math.min(p.length - 1, idx + step));
        pkD = p[idx];
        dayKey = pad2(pkM) + "-" + pad2(pkD);
    }

    // 滚轮：宿主在动作名后面拼 @w±1。连着滚的时候一步当两三步，滚起来有惯性甩出去的手感
    var wi = id.indexOf("@w");
    var streak = (input.storage && input.storage.wheelN) || 0;
    var lastWheel = (input.storage && input.storage.wheelAt) || 0;
    if (wi > 0) {
        var base = id.slice(0, wi);
        var stepW = Number(id.slice(wi + 2)) || 0;
        var wdir = stepW > 0 ? 1 : -1;
        if (base.indexOf("sim-") === 0) {
            // 三个调试开关也吃滚轮：往下滚进一档、往上滚退一档（点一下等于进一档）
            if (base === "sim-f") simF = (simF + wdir + SIMF.length) % SIMF.length;
            else if (base === "sim-d") simD = (simD + wdir + SIMD.length) % SIMD.length;
            else if (base === "sim-w") simW = (simW + wdir + SIMW_NAME.length) % SIMW_NAME.length;
            else simS = (simS + wdir + SIM_SOC.length) % SIM_SOC.length;
        } else if (base.indexOf("probe") === 0 || !dOpen) {
            // 滚筒没展开时的滚轮一律不认：手一抖从面板上划过，日期就偷偷换了
            return {
                status: summaryText(st),
                canvas: buildCanvas(st, sel, probe, dayKey, dOpen, pkM, pkD, esel, simF, simD, simW, simS),
                storage: {
                    sel: sel, day: dayKey, dOpen: dOpen ? 1 : 0, pkM: pkM, pkD: pkD, esel: esel,
                    simF: simF, simD: simD, simW: simW, simS: simS,
                    wheelN: 0, wheelAt: 0, probe: probe, probeAt: probeAt
                }
            };
        } else {
            var nowW = Date.now();
            streak = (nowW - lastWheel < 170) ? streak + 1 : 1;
            lastWheel = nowW;
            var mul = streak >= 7 ? 3 : (streak >= 4 ? 2 : 1);
            for (var sw = 0; sw < mul; sw++) {
                if (base.indexOf("pk-m") === 0) stepMonth(stepW);
                else if (base.indexOf("pk-d") === 0) stepDayInMonth(stepW);
                else if (base.indexOf("pk-y") === 0) { /* 目前只有一年 */ }
                else stepDay(stepW);
            }
            dOpen = 1;
            probe = null;
            probeAt = 0;
        }
    } else if (id === "dopen") {
        dOpen = !dOpen;
    } else if (id === "dclose") {
        dOpen = 0;
    } else if (id.indexOf("pk-m-") === 0) {
        var mWant = Number(id.slice(5));
        var pool = [];
        for (var ai = 0; ai < all.length; ai++) if (Number(all[ai].slice(0, 2)) === mWant) pool.push(all[ai]);
        if (pool.length) {
            pkM = mWant;
            applyDay(pool[pool.length - 1]);
        }
    } else if (id.indexOf("pk-d-") === 0) {
        var dWant = Number(id.slice(5));
        var cand = (pkM < 10 ? "0" : "") + pkM + "-" + (dWant < 10 ? "0" : "") + dWant;
        if (all.indexOf(cand) >= 0) { applyDay(cand); dOpen = 0; }
    } else if (id.indexOf("pk-y-") === 0) {
        // 只有一年，点了不动
    } else if (id.indexOf("esel-") === 0) {
        esel = id.slice(5);
    } else if (id.indexOf("sel-") === 0) {
        sel = id.slice(4);
        probe = null; // 换页签时收起竖线，免得新页签上留着上一页的位置
        probeAt = 0;
    } else if (id.indexOf("day-") === 0) {
        var pick2 = id.slice(4);
        if (pick2 === "now") {
            dayKey = null;
            // 回到今天时把滚筒的选择也归到今天的月/日，重新拉开就停在今天
            var nowTs2 = st && st.today && st.today.startTs;
            if (nowTs2) {
                var dNow = new Date((nowTs2 + 8 * 3600) * 1000);
                pkM = dNow.getUTCMonth() + 1;
                pkD = dNow.getUTCDate();
            }
        } else { applyDay(pick2); }
        dOpen = 0;
        probe = null;
        probeAt = 0;
    } else if (id.indexOf("probe") === 0) {
        var at = id.indexOf("@");
        // 宿主发回来的是「指针在热区里的横向比例 0~1」。nearestIdx 拿它跟 ts[i]/86400 比，
        // 所以这里必须保持 0~1 原样，转换成秒会让竖线死贴最右端、完全不跟手。
        var t2 = at >= 0 ? Number(id.slice(at + 1)) : NaN;
        probe = (at >= 0 && isFinite(t2) && t2 >= 0) ? clamp(t2, 0, 1) : null;
        probeAt = probe === null ? 0 : Date.now();
    } else if (id.indexOf("sim-f") === 0) {
        simF = (simF + 1) % SIMF.length;          // 循环切：实时 → 直供 → 充电 … → 待机 → 实时
    } else if (id.indexOf("sim-d") === 0) {
        simD = (simD + 1) % SIMD.length;
    } else if (id.indexOf("sim-w") === 0) {
        simW = (simW + 1) % SIMW_NAME.length;
    } else if (id.indexOf("sim-s") === 0) {
        simS = (simS + 1) % SIM_SOC.length;       // 0 → 5% → 10% … → 100% → 回到实时
    }
    return {
        status: summaryText(st),
        canvas: buildCanvas(st, sel, probe, dayKey, dOpen, pkM, pkD, esel, simF, simD, simW, simS),
        storage: {
            sel: sel, day: dayKey, dOpen: dOpen ? 1 : 0, pkM: pkM, pkD: pkD, esel: esel,
            simF: simF, simD: simD, simW: simW, simS: simS,
            wheelN: streak, wheelAt: lastWheel,
            probe: probe, probeAt: probeAt
        }
    };
}

