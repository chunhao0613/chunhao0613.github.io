/* 積雪：讓雪積在網頁元素上，可以滾雪球、丟雪球、堆雪人。無相依套件。
 *
 * 用法：在想積雪的元素加上 data-ledge，再載入 <script src="/snow/snow.js" defer></script>
 *   Snowfall.setAmount(0–2)  雪量（0 = 停雪，已經積的雪會留著）
 *   Snowfall.clear()         把雪和雪人全部清掉
 *   Snowfall.stop() / start()
 *
 * 座標一律用文件座標（含捲動），畫的時候才換算成視窗座標。
 */
(() => {
'use strict';
const TAU = Math.PI * 2, CELL = 3, G = 1150;
const LEDGE_MAX = 26, FLOOR_MAX = 58;     // 積雪最高幾 px
const PACK = .5;                          // 雪壓成球後的體積比例，越小長得越慢
const R_MAX = 44, FIG_MAX = 24, STACK_MAX = 3;
const BURST_V = 900;                      // 落地速度超過這個值會碎掉
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const cv = document.createElement('canvas');
cv.setAttribute('aria-hidden', 'true');
cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:900';
const c = cv.getContext('2d');
let W = 0, H = 0, sx = 0, sy = 0, time = 0, raf = 0, last = 0, amount = calm ? 0 : 1;

/* ── 積雪的平台：每個 data-ledge 的上緣，加上頁面最底下 ── */
const ledges = [];
function makeLedge(el) {
  const L = { el, x: 0, y: 0, w: 0, h: new Float32Array(1), base: new Float32Array(1), n: 1, max: el ? LEDGE_MAX : FLOOR_MAX };
  measure(L, true);
  const fill = el ? .5 : .42, p = rand(TAU);  // 開場先鋪一層，不用從零等起
  for (let i = 0; i < L.n; i++) L.h[i] = cap(L, i) * (fill + .16 * Math.sin(i * .043 + p) + .07 * Math.sin(i * .13 + p * 2));
  return L;
}
function measure(L, first) {
  let x, y, w, r = 0;
  if (L.el) {
    const b = L.el.getBoundingClientRect();
    x = b.left + scrollX; y = b.top + scrollY; w = b.width;
    r = L.radius ??= parseFloat(getComputedStyle(L.el).borderTopLeftRadius) || 0;
  } else { x = 0; w = document.documentElement.clientWidth; y = Math.max(document.documentElement.scrollHeight, innerHeight); }
  const dx = x - L.x, dy = y - L.y;
  if (!first && (dx || dy)) for (const f of figs) if (f.ledge === L) { f.x += dx; f.y += dy; }
  L.x = x; L.y = y;
  if (Math.abs(w - L.w) > .5) {
    const n = Math.max(2, Math.round(w / CELL)), h = new Float32Array(n), base = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!first) h[i] = L.h[Math.min(L.n - 1, Math.floor(i / n * L.n))];
      const d = Math.min(i, n - 1 - i) * CELL;                      // 沿著圓角往下貼
      base[i] = d < r ? r - Math.sqrt(Math.max(0, r * r - (r - d) * (r - d))) : 0;
    }
    L.w = w; L.n = n; L.h = h; L.base = base;
  }
}
const cap = (L, i) => L.el ? L.max * Math.sqrt(clamp((Math.min(i, L.n - 1 - i) + .4) * CELL / 26, 0, 1)) : L.max;
const colAt = (L, x) => clamp(Math.floor((x - L.x) / CELL), 0, L.n - 1);
const inside = (L, x) => x >= L.x && x <= L.x + L.w;
const surf = (L, x) => { const i = colAt(L, x); return L.y + L.base[i] - L.h[i]; };

function deposit(L, x, area, spread = 4) {
  const m = colAt(L, x); let sum = 0;
  for (let k = -spread; k <= spread; k++) sum += 1 - Math.abs(k) / (spread + 1);
  for (let k = -spread; k <= spread; k++) {
    const i = m + k; if (i < 0 || i >= L.n) continue;
    L.h[i] = Math.min(cap(L, i), L.h[i] + area / CELL * (1 - Math.abs(k) / (spread + 1)) / sum);
  }
}
function scoop(L, x, half, frac) {
  let got = 0;
  for (let i = colAt(L, x - half), e = colAt(L, x + half); i <= e; i++) { const t = L.h[i] * frac; L.h[i] -= t; got += t * CELL; }
  return got;
}
function settle(L) { // 太陡的雪會往兩旁滑
  const h = L.h;
  for (let i = 0; i < L.n - 1; i++) {
    if (h[i] > cap(L, i)) h[i] = cap(L, i);
    const d = h[i] - h[i + 1], over = Math.abs(d) - CELL * .75;
    const m = d * .035 + (over > 0 ? over * .2 * Math.sign(d) : 0); // 前半抹平小鋸齒，後半是滑落
    h[i] -= m; h[i + 1] += m;
  }
}

/* ── 雪球與雪人：一個 fig 由下往上有 1–3 顆球，(x, y) 是著地點 ── */
const figs = [], bits = [], flakes = [];
const area2r = a => Math.min(R_MAX, Math.sqrt(a / Math.PI));
function makeBall(area) { return { area, r: area2r(area), a: rand(TAU), dots: Array.from({ length: 11 }, () => [rand(TAU), rand(.2, .88), rand(.03, .09)]) }; }
function makeFig(x, y, balls) {
  const f = { x, y, vx: 0, vy: 0, ledge: null, balls, wob: 0, wobV: 0, sq: 0, sqV: 0, born: 0, shock: 0, blink: time + rand(1, 4), hue: Math.floor(rand(3)) };
  figs.push(f);
  if (figs.length > FIG_MAX) { const old = figs.find(o => o.balls.length === 1 && o !== f && !(drag && drag.f === o)); if (old) crumble(old); }
  return f;
}
const drop = f => { const i = figs.indexOf(f); if (i >= 0) figs.splice(i, 1); };
function centers(f) {
  const out = []; let y = f.y;
  f.balls.forEach((b, i) => { y -= i ? b.r * .84 : b.r; out.push({ x: f.x, y, r: b.r }); y -= b.r * .8; });
  return out;
}
const topY = f => { const t = centers(f).at(-1); return t.y - t.r; };
function crumble(f, vx = 0) {
  for (const [i, p] of centers(f).entries()) {
    const n = clamp(Math.round(p.r * .8), 8, 26), a = f.balls[i].area * .8 / PACK / n;
    for (let k = 0; k < n; k++) {
      const t = rand(TAU), q = rand(p.r);
      bits.push({ x: p.x + Math.cos(t) * q, y: p.y + Math.sin(t) * q, vx: Math.cos(t) * rand(40, 190) + vx * .25, vy: Math.sin(t) * rand(40, 150) - 110, r: rand(1.4, 1.4 + p.r * .12), area: a, life: 0 });
    }
  }
  drop(f);
}
function puff(x, y, n, v = 60) { for (let i = 0; i < n; i++) bits.push({ x, y, vx: rand(-v, v), vy: -rand(v), r: rand(.8, 2.2), area: 0, life: 0 }); }

function stackOn(f, under) { // f 疊到 under 上面
  const p = centers(f);
  under.balls.push(...f.balls); drop(f);
  under.sqV += 5; under.wobV += (f.x - under.x) * .08 + rand(-1, 1);
  puff(under.x, p[0].y + p[0].r, 8);
  if (under.balls.length > 1) { if (!under.born) under.born = time + .45; else under.shock = time + .7; }
}
function canStack(f, o) {
  return o !== f && o.balls.length + f.balls.length <= STACK_MAX && f.balls[0].r <= o.balls.at(-1).r * 1.12;
}
function seatFor(f) { // 手上的雪球對準了哪一個
  for (const o of figs) if (canStack(f, o) && Math.abs(o.x - f.x) < o.balls[0].r * .95 && Math.abs(f.y - topY(o)) < 34) return o;
  return null;
}

function stepFig(f, dt) {
  f.wobV += (-170 * f.wob - 8 * f.wobV) * dt; f.wob += f.wobV * dt;
  f.sqV += (-240 * f.sq - 15 * f.sqV) * dt; f.sq += f.sqV * dt;
  if (drag && drag.f === f) return;
  const b = f.balls[0], docW = document.documentElement.clientWidth;
  if (f.ledge) {
    const L = f.ledge;
    if (!inside(L, f.x)) { f.ledge = null; f.vy = 0; }
    else {
      if (f.balls.length === 1) {
        const speed = Math.abs(f.vx);
        b.a += f.vx * dt / b.r;
        if (speed > 12) {
          const got = scoop(L, f.x + Math.sign(f.vx) * b.r * .3, b.r * .4, clamp(speed * dt / 14, .02, .6));
          b.area = Math.min(Math.PI * R_MAX * R_MAX, b.area + got * PACK); b.r = area2r(b.area);
          if (Math.random() < speed / 1500) puff(f.x - Math.sign(f.vx) * b.r * .5, f.y, 1, 45);
        }
      }
      f.vx *= Math.exp(-dt * (f.balls.length > 1 ? 7 : 1.5));
      if (Math.abs(f.vx) < 4) f.vx = 0;
      f.x += f.vx * dt;
      const i = colAt(L, f.x), y = L.y + L.base[i] - L.h[i] * .45;
      f.y += (y - f.y) * Math.min(1, dt * 18);
    }
  } else {
    const py = f.y;
    f.vy += G * dt; f.y += f.vy * dt; f.x += f.vx * dt; b.a += f.vx * dt / b.r;
    // 落在別的雪球頭上就疊起來；飛太快就砸碎
    for (const o of figs) {
      if (o === f || !o.ledge) continue;
      const fast = Math.hypot(f.vx, f.vy) > 760;
      if (fast && centers(o).some(p => Math.hypot(p.x - f.x, p.y - (f.y - b.r)) < p.r + b.r * .7)) {
        o.wobV += Math.sign(f.vx || 1) * 7; o.shock = time + 1.3; crumble(f, f.vx); return;
      }
      const t = topY(o);
      if (!fast && f.vy > 0 && py <= t + 10 && f.y >= t - 2 && Math.abs(f.x - o.x) < o.balls.at(-1).r * .8 && canStack(f, o)) { stackOn(f, o); return; }
    }
    if (f.vy > 0) for (const L of ledges) {
      if (!inside(L, f.x)) continue;
      const s = surf(L, f.x);
      if (py <= s + 3 && f.y >= s) {
        if (f.vy > BURST_V && f.balls.length === 1 || f.vy > BURST_V * 1.25) { f.y = s; crumble(f, f.vx); return; }
        f.y = s; f.ledge = L; f.sqV += f.vy / 130; if (f.balls.length > 1) f.shock = Math.max(f.shock, time + .5);
        puff(f.x, s, 7, 40 + f.vy * .1); f.vy = 0; break;
      }
    }
  }
  if (f.x < b.r) { f.x = b.r; f.vx = Math.abs(f.vx) * .4; }
  if (f.x > docW - b.r) { f.x = docW - b.r; f.vx = -Math.abs(f.vx) * .4; }
}
function separate() { // 同一個平台上的雪球互相推開
  for (let i = 0; i < figs.length; i++) for (let j = i + 1; j < figs.length; j++) {
    const a = figs[i], b = figs[j];
    if (!a.ledge || a.ledge !== b.ledge || (drag && (drag.f === a || drag.f === b))) continue;
    const min = (a.balls[0].r + b.balls[0].r) * .96, d = b.x - a.x, o = min - Math.abs(d);
    if (o <= 0) continue;
    const s = d < 0 ? -1 : 1, ma = a.balls.reduce((t, q) => t + q.area, 0), mb = b.balls.reduce((t, q) => t + q.area, 0), k = mb / (ma + mb);
    a.x -= s * o * k; b.x += s * o * (1 - k);
    const rel = a.vx - b.vx;
    if (rel * s > 0) { a.vx -= rel * k; b.vx += rel * (1 - k); a.wobV += rel * .004; b.wobV -= rel * .004; }
  }
}

/* ── 滑鼠與觸控 ── */
const mouse = { x: -1e4, y: -1e4, sx: -1e4, sy: -1e4, t: 0, vx: 0, vy: 0 };
let drag = null, held = 0, lastTap = null, eatClick = false, sweeping = false;
function track(e) {
  const now = performance.now(), x = e.clientX + scrollX, y = e.clientY + scrollY, dt = Math.max(4, now - mouse.t) / 1000;
  const fresh = now - mouse.t > 120;
  const from = fresh ? { x, y } : { x: mouse.x, y: mouse.y };
  mouse.vx = fresh ? 0 : lerp(mouse.vx, (x - mouse.x) / dt, .5); mouse.vy = fresh ? 0 : lerp(mouse.vy, (y - mouse.y) / dt, .5);
  mouse.x = x; mouse.y = y; mouse.sx = e.clientX; mouse.sy = e.clientY; mouse.t = now;
  return from;
}
function figAt(x, y, pad = 4) {
  for (let i = figs.length - 1; i >= 0; i--) {
    const cs = centers(figs[i]);
    for (let k = cs.length - 1; k >= 0; k--) if (Math.hypot(cs[k].x - x, cs[k].y - y) < cs[k].r + pad) return { f: figs[i], k };
  }
  return null;
}
const snowAt = (x, y) => ledges.find(L => inside(L, x) && L.h[colAt(L, x)] > 2 && y > surf(L, x) - 10 && y < L.y + 14);

function sweep(from) { // 游標掃過積雪：先攏成一小團，再推著滾大
  const dx = mouse.x - from.x, n = Math.max(1, Math.ceil(Math.abs(dx) / 8));
  if (Math.abs(mouse.vx) < 60) return;
  for (let s = 1; s <= n; s++) {
    const x = lerp(from.x, mouse.x, s / n), y = lerp(from.y, mouse.y, s / n);
    const hit = figAt(x, y, 9);
    if (hit) {
      if (hit.f.balls.length > 1) { hit.f.wobV += clamp(mouse.vx * .0016, -1.2, 1.2); return; }
      if (hit.f.ledge) hit.f.vx = lerp(hit.f.vx, clamp(mouse.vx, -950, 950), .45);
      return;
    }
    const L = snowAt(x, y); if (!L) continue;
    held += scoop(L, x, 9, .5);
    if (held > 95) {
      const f = makeFig(x + Math.sign(mouse.vx) * 7, surf(L, x), [makeBall(held)]);
      f.ledge = L; f.vx = clamp(mouse.vx, -700, 700) * .8; held = 0; return;
    }
  }
}
function grab(x, y) {
  const hit = figAt(x, y, 8); if (!hit) return false;
  let f = hit.f; const now = performance.now();
  if (lastTap && now - lastTap.t < 330 && Math.hypot(x - lastTap.x, y - lastTap.y) < 24) { lastTap = null; crumble(f); return true; }
  lastTap = { t: now, x, y };
  if (f.balls.length > 1 && hit.k === f.balls.length - 1 && hit.k > 0) { // 抓最上面那顆＝拿下來；抓身體＝整隻抱起來
    const p = centers(f)[hit.k], b = f.balls.pop();
    f.wobV += 2; if (f.balls.length < 2) f.born = 0;
    f = makeFig(p.x, p.y + p.r, [b]);
  }
  f.ledge = null; f.vx = f.vy = 0;
  drag = { f, ox: f.x - x, oy: f.y - y, seat: null };
  figs.splice(figs.indexOf(f), 1); figs.push(f);
  return true;
}
function release() {
  const { f, seat } = drag; drag = null;
  if (seat && figs.includes(seat)) { stackOn(f, seat); return; }
  const idle = performance.now() - mouse.t > 90;
  f.vx = idle ? 0 : clamp(mouse.vx, -1500, 1500); f.vy = idle ? 0 : clamp(mouse.vy, -1300, 1300);
}
const opt = { capture: true, passive: false };
addEventListener('pointerdown', e => {
  if (e.button > 0 || !raf) return;
  track(e); eatClick = false;
  if (grab(mouse.x, mouse.y)) { eatClick = true; e.preventDefault(); }
  else if (e.pointerType !== 'mouse' && snowAt(mouse.x, mouse.y)) sweeping = true;
}, opt);
addEventListener('pointermove', e => {
  if (!raf) return;
  const from = track(e);
  if (drag) return;
  if (e.pointerType === 'mouse' || sweeping) sweep(from);
  const over = e.pointerType === 'mouse' && figAt(mouse.x, mouse.y);
  document.documentElement.classList.toggle('snow-grab', !!over);
}, { passive: true });
const up = () => { if (drag) release(); sweeping = false; };
addEventListener('pointerup', up); addEventListener('pointercancel', up);
// 碰到雪球時不要觸發底下的連結、選字或捲動；其他地方完全不受影響
addEventListener('click', e => { if (eatClick) { e.preventDefault(); e.stopPropagation(); eatClick = false; } }, true);
for (const t of ['mousedown', 'dragstart']) addEventListener(t, e => { if (drag) e.preventDefault(); }, opt);
addEventListener('touchstart', e => {
  const p = e.touches[0], x = p.clientX + scrollX, y = p.clientY + scrollY;
  if (raf && e.touches.length === 1 && (drag || figAt(x, y, 8) || snowAt(x, y)) && !e.target.closest('button,input')) e.preventDefault();
}, opt);
const css = document.createElement('style');
css.textContent = '.snow-grab,.snow-grab *{cursor:grab!important}.snow-drag,.snow-drag *{cursor:grabbing!important;user-select:none!important}';
document.head.append(css);

/* ── 每一格 ── */
function newFlake(anywhere) { const z = rand(); return { x: rand(-40, W + 40), y: anywhere ? rand(H) : rand(-60, -4), z, r: .8 + z * z * 2.1, v: 32 + z * 66, p: rand(TAU) }; }
function step(dt) {
  time += dt;
  for (const L of ledges) { measure(L); settle(L); }
  const wind = Math.sin(time * .17) * 14 + Math.sin(time * .43 + 1) * 8;
  const want = Math.round(clamp(W * H / 9000, 45, 170) * amount);
  while (flakes.length < want) flakes.push(newFlake(!flakes.full));
  flakes.full = true;
  for (let i = flakes.length - 1; i >= 0; i--) {
    const f = flakes[i], y0 = f.y + sy;
    f.y += f.v * dt; f.x += (wind * (.4 + f.z) + Math.sin(time * 1.1 + f.p) * 11) * dt;
    const x = f.x + sx, y1 = f.y + sy; let done = f.y > H + 6;
    if (f.z > .3) for (const L of ledges) if (inside(L, x)) { const s = surf(L, x); if (y0 <= s && y1 >= s) { deposit(L, x, 15 * (.5 + f.z)); done = true; break; } }
    if (done) { if (flakes.length > want) flakes.splice(i, 1); else flakes[i] = newFlake(); }
  }
  if (drag) {
    const f = drag.f, k = 1 - Math.exp(-dt * 24), px = f.x;
    drag.seat = seatFor(f);
    const tx = drag.seat ? drag.seat.x : mouse.sx + sx + drag.ox, ty = drag.seat ? topY(drag.seat) + 2 : mouse.sy + sy + drag.oy;
    f.x += (tx - f.x) * k; f.y += (ty - f.y) * k;
    f.wobV += clamp((f.x - px) * .05, -1, 1);
  }
  document.documentElement.classList.toggle('snow-drag', !!drag);
  for (const f of figs.slice()) stepFig(f, dt);
  separate();
  held *= Math.exp(-dt * .8);
  for (let i = bits.length - 1; i >= 0; i--) {
    const p = bits[i], y0 = p.y; p.life += dt; p.vy += G * .7 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    let gone = p.life > 3 || (!p.area && p.life > .55);
    if (p.area && p.vy > 0) for (const L of ledges) if (inside(L, p.x)) { const s = surf(L, p.x); if (y0 <= s + 2 && p.y >= s) { deposit(L, p.x, p.area, 5); gone = true; break; } }
    if (gone) bits.splice(i, 1);
  }
}

/* ── 畫 ── */
let T;
const DARK = { hi: '#fbfdff', mid: '#dfe8f7', lo: '#a3b6d9', line: 'rgba(120,145,195,.35)', flake: '#ffffff' };
const LIGHT = { hi: '#ffffff', mid: '#dce7f7', lo: '#8fa9d3', line: 'rgba(80,110,170,.55)', flake: '#a9bfe2' };
const YARN = [['#fa8072', '#d95f52'], ['#ff9a76', '#dc7350'], ['#f2747f', '#cf515e']]; // 三種鮭魚色

function drawLedge(L) {
  const y = L.y - sy, x = L.x - sx;
  if (y < -80 || y - L.max > H) return;
  const g = c.createLinearGradient(0, y - L.max, 0, y + 6);
  g.addColorStop(0, T.hi); g.addColorStop(.6, T.mid); g.addColorStop(1, T.lo);
  c.fillStyle = g; c.beginPath();
  const X = i => x + (i + .5) * CELL;
  let open = false, from = 0;
  const close = to => { for (let i = to; i >= from; i--) c.lineTo(X(i), y + L.base[i] + Math.min(3, L.h[i] * .3)); c.closePath(); open = false; };
  for (let i = 0; i < L.n; i++) {
    if (L.h[i] > .6) { const py = y + L.base[i] - L.h[i]; if (!open) { from = i; c.moveTo(X(i), y + L.base[i]); open = true; } c.lineTo(X(i), py); }
    else if (open) close(i - 1);
  }
  if (open) close(L.n - 1);
  c.fill(); c.strokeStyle = T.line; c.lineWidth = .8; c.stroke();
}
function drawBall(p, b) {
  const g = c.createRadialGradient(p.x - p.r * .35, p.y - p.r * .42, p.r * .1, p.x, p.y, p.r * 1.05);
  g.addColorStop(0, T.hi); g.addColorStop(.6, T.mid); g.addColorStop(1, T.lo);
  c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y, p.r, 0, TAU); c.fill();
  c.strokeStyle = T.line; c.lineWidth = 1; c.stroke();
  c.fillStyle = 'rgba(110,138,190,.26)';
  for (const [a, d, s] of b.dots) { c.beginPath(); c.arc(p.x + Math.cos(a + b.a) * d * p.r, p.y + Math.sin(a + b.a) * d * p.r, s * p.r, 0, TAU); c.fill(); }
}
function roe(x, y, r) { // 鮭魚卵
  const g = c.createRadialGradient(x - r * .3, y - r * .4, r * .1, x, y, r);
  g.addColorStop(0, '#ffd9a8'); g.addColorStop(.45, '#ff8a4c'); g.addColorStop(1, '#e2502b');
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  c.fillStyle = 'rgba(255,255,255,.8)'; c.beginPath(); c.arc(x - r * .35, y - r * .38, r * .22, 0, TAU); c.fill();
}
function dress(f, cs) {
  const age = time - f.born; if (!f.born || age < 0) return;
  const h = cs.at(-1), r = h.r, u = Math.min(1, age / .4), pop = 1 + 2.7 * (u - 1) ** 3 + 1.7 * (u - 1) ** 2, [yarn, deep] = YARN[f.hue], shock = time < f.shock;
  // 身上的鮭魚卵鈕扣
  const body = cs.at(-2); for (const k of [-.12, .3]) roe(body.x, body.y + body.r * k, body.r * .1 * pop);
  c.save(); c.translate(h.x, h.y);
  // 圍脖
  c.fillStyle = deep; c.beginPath(); c.ellipse(0, r * .84, r * .8 * pop, r * .25, 0, 0, TAU); c.fill();
  c.fillStyle = yarn; c.beginPath(); c.ellipse(0, r * .78, r * .8 * pop, r * .21, 0, 0, TAU); c.fill();
  // 眼睛會看著游標
  const dx = mouse.sx + sx - h.x, dy = mouse.sy + sy - h.y, d = Math.hypot(dx, dy) || 1, look = Math.min(1, d / 160) * r * .07, ex = dx / d * look, ey = dy / d * look;
  if (time > f.blink + .12) f.blink = time + rand(2, 5);
  const shut = time > f.blink;
  c.fillStyle = c.strokeStyle = '#26324d'; c.lineWidth = Math.max(1.2, r * .07); c.lineCap = 'round';
  for (const s of [-1, 1]) {
    const x = s * r * .34 + ex, y = -r * .02 + ey;
    c.beginPath();
    if (shock) { c.moveTo(x - r * .09, y - r * .09); c.lineTo(x + r * .09, y + r * .09); c.moveTo(x + r * .09, y - r * .09); c.lineTo(x - r * .09, y + r * .09); c.stroke(); }
    else { c.ellipse(x, y, r * .095 * pop, r * (shut ? .02 : .13) * pop, 0, 0, TAU); c.fill(); }
  }
  c.fillStyle = 'rgba(250,128,114,.38)';
  for (const s of [-1, 1]) { c.beginPath(); c.ellipse(s * r * .58 + ex, r * .24 + ey, r * .15, r * .09, 0, 0, TAU); c.fill(); }
  c.beginPath(); if (shock) c.arc(ex, r * .42 + ey, r * .09, 0, TAU); else c.arc(ex, r * .3 + ey, r * .17, .35, Math.PI - .35); c.stroke();
  roe(ex * 1.4, r * .16 + ey * 1.4, r * .12 * pop);
  // 鮭魚尾巴毛帽
  c.translate(0, -r * .42); c.rotate(-.1 + f.wob * .05); c.scale(pop, pop);
  c.fillStyle = deep; c.beginPath(); c.moveTo(-r * .1, -r * .72); c.quadraticCurveTo(-r * .2, -r * 1.12, -r * .56, -r * 1.36); c.quadraticCurveTo(-r * .1, -r * 1.34, 0, -r * 1.14);
  c.quadraticCurveTo(r * .1, -r * 1.34, r * .56, -r * 1.36); c.quadraticCurveTo(r * .2, -r * 1.12, r * .1, -r * .72); c.closePath(); c.fill();
  c.fillStyle = yarn; c.beginPath(); c.moveTo(-r * .86, 0); c.bezierCurveTo(-r * .84, -r * .62, -r * .3, -r * .72, -r * .1, -r * .86); c.lineTo(r * .1, -r * .86); c.bezierCurveTo(r * .3, -r * .72, r * .84, -r * .62, r * .86, 0); c.closePath(); c.fill();
  c.strokeStyle = 'rgba(255,255,255,.5)'; c.lineWidth = Math.max(1, r * .05); // 鱗片織紋
  c.beginPath(); for (const [x, y] of [[-.42, -.3], [0, -.3], [.42, -.3], [-.2, -.55], [.2, -.55]]) { c.moveTo((x + .15) * r, y * r); c.arc(x * r, y * r, r * .15, 0, Math.PI); } c.stroke();
  c.fillStyle = '#fff1e6'; c.beginPath(); c.roundRect(-r * .94, -r * .14, r * 1.88, r * .3, r * .15); c.fill();
  c.restore();
}
function drawFig(f) {
  const x = f.x - sx, y = f.y - sy;
  if (y < -20 || y > H + 260) return;
  c.save(); c.translate(x, y);
  c.transform(1 + f.sq * .12, 0, -f.wob * .06, 1 - f.sq * .18, 0, 0); c.translate(-f.x, -f.y);
  const cs = centers(f);
  if (f.ledge) { c.fillStyle = 'rgba(70,95,150,.28)'; c.beginPath(); c.ellipse(f.x, f.y - 1, cs[0].r * .85, cs[0].r * .16, 0, 0, TAU); c.fill(); }
  cs.forEach((p, i) => drawBall(p, f.balls[i]));
  if (f.balls.length > 1) dress(f, cs);
  c.restore();
}
function draw() {
  T = document.documentElement.dataset.theme === 'light' ? LIGHT : DARK;
  c.clearRect(0, 0, W, H);
  for (const L of ledges) drawLedge(L);
  if (drag && drag.seat) { const t = centers(drag.seat).at(-1); c.strokeStyle = '#fa8072'; c.lineWidth = 2; c.setLineDash([4, 6]); c.beginPath(); c.arc(t.x - sx, t.y - sy, t.r + 5, 0, TAU); c.stroke(); c.setLineDash([]); }
  for (const f of figs) drawFig(f);
  c.fillStyle = T.mid; for (const p of bits) { c.globalAlpha = p.area ? 1 : 1 - p.life / .55; c.beginPath(); c.arc(p.x - sx, p.y - sy, p.r, 0, TAU); c.fill(); }
  c.fillStyle = T.flake;
  for (const f of flakes) { c.globalAlpha = .35 + f.z * .55; c.beginPath(); c.arc(f.x, f.y, f.r, 0, TAU); c.fill(); }
  c.globalAlpha = 1;
}
function resize() {
  const d = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth; H = innerHeight; cv.width = W * d; cv.height = H * d; c.setTransform(d, 0, 0, d, 0, 0);
  for (const L of ledges) L.radius = undefined;
}
function frame(t) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(.033, (t - last) / 1000 || .016); last = t;
  sx = scrollX; sy = scrollY;
  step(dt); draw();
}
function scan() {
  const els = [...document.querySelectorAll('[data-ledge]')];
  for (let i = ledges.length - 1; i >= 0; i--) if (ledges[i].el && !els.includes(ledges[i].el)) { for (const f of figs) if (f.ledge === ledges[i]) f.ledge = null; ledges.splice(i, 1); }
  for (const el of els) if (!ledges.some(L => L.el === el)) ledges.push(makeLedge(el));
  if (!ledges.some(L => !L.el)) ledges.push(makeLedge(null));
}
function start() { if (raf) return; document.body.append(cv); resize(); scan(); last = performance.now(); raf = requestAnimationFrame(frame); }
function stop() { cancelAnimationFrame(raf); raf = 0; cv.remove(); document.documentElement.classList.remove('snow-grab', 'snow-drag'); }
addEventListener('resize', resize);
window.Snowfall = {
  start, stop, scan,
  setAmount(v) { amount = clamp(+v || 0, 0, 2); },
  clear() { for (const f of figs.slice()) crumble(f); for (const b of bits) b.area = 0; for (const L of ledges) L.h.fill(0); },
  get state() { return { figs: figs.map(f => ({ x: f.x, y: f.y, n: f.balls.length, r: f.balls.map(b => b.r), grounded: !!f.ledge, ledge: ledges.indexOf(f.ledge), born: !!f.born })), ledges: ledges.map(L => ({ x: L.x, y: L.y, w: L.w, mean: L.h.reduce((a, b) => a + b, 0) / L.n })) }; },
};
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start); else start();
})();
