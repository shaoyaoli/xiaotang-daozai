// 从 Wallpaper Engine 壁纸里抽出 Still 的环境音引擎（scapeEngine），
// 把实时 PCM 输出到 stdout，电平从 stdin 的 JSON 行读入。
// 不复制、不分发任何壁纸素材：运行时直接读取你本地已装的那份 soundscape.js。

const fs = require('fs');
const path = process.argv[2];
const SR = parseInt(process.argv[3] || '48000', 10);
const BLOCK = 480; // 10 ms

if (!path || !fs.existsSync(path)) {
  console.error('soundscape.js 不存在: ' + path);
  process.exit(2);
}

const src = fs.readFileSync(path, 'utf8');

function extractFunction(text, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(([^)]*)\\)\\s*\\{');
  const m = re.exec(text);
  if (!m) return null;
  const start = m.index;
  let i = text.indexOf('{', start);
  let depth = 0;
  let quote = null;
  let tpl = 0;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    const prev = text[j - 1];
    if (quote) {
      if (c === '\\') { j++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && text[j + 1] === '/') { j = text.indexOf('\n', j); if (j < 0) break; continue; }
    if (c === '/' && text[j + 1] === '*') { j = text.indexOf('*/', j) + 1; if (j < 1) break; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(start, j + 1); }
  }
  return null;
}

const fnSrc = extractFunction(src, 'scapeEngine');
if (!fnSrc) {
  console.error('没能从 soundscape.js 里定位 scapeEngine');
  process.exit(3);
}

const scapeEngine = eval('(' + fnSrc + ')');
const engine = scapeEngine(SR);

const L = new Float32Array(BLOCK);
const R = new Float32Array(BLOCK);
const out = Buffer.alloc(BLOCK * 2 * 4);

let levels = { rain: 0, stream: 0, wind: 0, waves: 0, fire: 0, brown: 0 };

process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.levels) {
        levels = Object.assign({}, levels, msg.levels);
        engine.set(levels);
      }
      if (msg.tune) engine.set({ tune: msg.tune });
      if (msg.quit) process.exit(0);
    } catch (e) {
      // 忽略坏消息
    }
  }
});

function renderBlock() {
  engine.render(L, R, BLOCK);
  let o = 0;
  for (let i = 0; i < BLOCK; i++) {
    out.writeFloatLE(L[i], o); o += 4;
    out.writeFloatLE(R[i], o); o += 4;
  }
  process.stdout.write(out);
}

// 基准测试：尽量快地渲染 N 秒，报告实时倍率
if (process.argv.includes('--bench')) {
  const seconds = 10;
  const blocks = Math.round((seconds * SR) / BLOCK);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < blocks; i++) {
    engine.render(L, R, BLOCK);
    let s = 0;
    for (let j = 0; j < BLOCK; j++) s += L[j] * L[j];
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.error('渲染 ' + seconds + ' 秒音频耗时 ' + ms.toFixed(0) + ' ms，实时倍率 ' + (seconds * 1000 / ms).toFixed(2) + 'x');
  process.exit(0);
}

// 定时器在 Windows 上只有 ~15.6 ms 精度，所以按“已应产出”追赶，而不是每 tick 只出一块。
const t0 = process.hrtime.bigint();
let produced = 0;

function tick() {
  const elapsed = Number(process.hrtime.bigint() - t0) / 1e9;
  const target = elapsed * SR;
  let guard = 0;
  while (produced < target && guard++ < 200) {
    renderBlock();
    produced += BLOCK;
  }
  setTimeout(tick, 5);
}

process.stdout.on('error', () => process.exit(0));
tick();