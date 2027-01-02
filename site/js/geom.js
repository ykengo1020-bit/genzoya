// 写真の形を変える計算(切り抜き、傾き、遠近、レンズのゆがみ、指で押すゆがみ)。シェーダーの SRC と同じ順番・同じ式で計算する。
// 座標は3種類: 画面 u,v(切り抜き後 0..1)、枠 p(切り抜き前 0..1、部分補正とレイヤーの基準)、元画像 s,t(0..1、消す・選択範囲の基準)
export const FULL = { x: 0, y: 0, w: 1, h: 1 };
/** 形を何も変えない設定。元画像をそのまま読むときに使う */
export const FLAT = { angle: 0, rotate: 0, flipH: false, distortion: 0, perspV: 0, perspH: 0, persp: null, warp: [] };
export const oriented = (photo, e) => e.rotate % 180 ? [photo.h, photo.w] : [photo.w, photo.h];

/* ---- 3×3行列(行優先) ---- */
export const mul = (a, b) => [0, 3, 6].flatMap(r => [0, 1, 2].map(c => a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]));
export function inv(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(x => x / D);
}
const apply = (m, x, y) => { const z = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z, z]; };
/** 4点を4点へ写す射影変換 */
export function homography(from, to) {
  const A = []; from.forEach(([x, y], i) => { const [X, Y] = to[i]; A.push([x, y, 1, 0, 0, 0, -X * x, -X * y, X], [0, 0, 0, x, y, 1, -Y * x, -Y * y, Y]); });
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; if (Math.abs(A[p][c]) < 1e-9) return null; [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const k = A[r][c] / A[c][c]; for (let j = c; j < 9; j++) A[r][j] -= k * A[c][j]; }
  }
  return [...A.map((r, i) => r[8] / r[i]), 1];
}
/** 枠(中心が原点、長辺=1)→ 傾き・遠近を戻した位置 */
export function geoMatrix(e) {
  const a = e.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), R = [c, s, 0, -s, c, 0, 0, 0, 1];
  const S = e.perspV || e.perspH ? mul([1, 0, 0, 0, 1, 0, e.perspH / 100 * .8, e.perspV / 100 * .8, 1], R) : R;
  return e.persp ? mul(e.persp, S) : S;
}
export const hasPersp = e => !!(e.perspV || e.perspH || e.persp);

/** 写真の外が入らないよう、切り抜きを縮める */
export function effectiveCrop(e, W, H) {
  const c = e.crop; if (hasPersp(e)) return fitPersp(e, W, H);
  const a = e.angle * Math.PI / 180; if (!a) return c;
  const cx = (c.x + c.w / 2 - 0.5) * W, cy = (c.y + c.h / 2 - 0.5) * H, co = Math.cos(a), si = Math.sin(a), rot = (x, y) => [co * x + si * y, -si * x + co * y];
  // 中心が外に出る場合は中央へ寄せる
  const [rx, ry] = rot(cx, cy), m = Math.max(Math.abs(rx) / (W * 0.45), Math.abs(ry) / (H * 0.45), 1), ox = cx / m, oy = cy / m, [px, py] = rot(ox, oy); let k = 1;
  for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const [dx, dy] = rot(sx * c.w * W / 2, sy * c.h * H / 2);
    if (dx) k = Math.min(k, (W / 2 - Math.sign(dx) * px) / Math.abs(dx));
    if (dy) k = Math.min(k, (H / 2 - Math.sign(dy) * py) / Math.abs(dy));
  }
  const w = c.w * k, h = c.h * k;
  return { x: ox / W + 0.5 - w / 2, y: oy / H + 0.5 - h / 2, w, h };
}
function fitPersp(e, W, H) {
  const c = e.crop, L = Math.max(W, H), T = geoMatrix(e), bx = W / L / 2, by = H / L / 2;
  const inside = (x, y, m = 1) => { const [X, Y, z] = apply(T, x, y); return z > .05 && Math.abs(X) <= bx * m + 1e-6 && Math.abs(Y) <= by * m + 1e-6; };
  const box = (x, y, k) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].every(([a, b]) => inside(x + a * c.w * k * bx, y + b * c.h * k * by));
  let x = (c.x + c.w / 2 - .5) * W / L, y = (c.y + c.h / 2 - .5) * H / L; if (box(x, y, 1)) return c;
  const find = f => { let lo = 0, hi = 1; for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; f(m) ? lo = m : hi = m; } return lo; };
  if (!inside(x, y, .9)) { const [X, Y] = apply(inv(T), 0, 0), t = find(t => inside(X + (x - X) * t, Y + (y - Y) * t, .9)); x = X + (x - X) * t; y = Y + (y - Y) * t; }
  const k = find(k => box(x, y, k)), w = c.w * k, h = c.h * k;
  return { x: x * L / W + .5 - w / 2, y: y * L / H + .5 - h / 2, w, h };
}
export function outputSize(photo, e) { const [W, H] = oriented(photo, e), c = effectiveCrop(e, W, H); return [Math.max(1, Math.round(c.w * W)), Math.max(1, Math.round(c.h * H))]; }

/** 画面(または切り抜き前の枠)と元画像の対応。flat を付けると、指で押すゆがみの手前までを計算する */
export function mapper(photo, e, frame = false) {
  const [W, H] = oriented(photo, e), L = Math.max(W, H), c = frame ? FULL : effectiveCrop(e, W, H), T = geoMatrix(e), Ti = inv(T), F = warpField(photo, e.warp);
  const R2 = (W * W + H * H) / 4, kd = -e.distortion / 100 * .18, ref = e.distortion > 0 ? Math.min(W, H) ** 2 / (W * W + H * H) : 1, bend = (x, y) => 1 + kd * ((x * x + y * y) / R2 - ref);
  const Ls = Math.max(photo.w, photo.h), ix = Ls / photo.w, iy = Ls / photo.h;
  const toFlat = (u, v) => {
    let [x, y] = apply(T, (c.x + u * c.w - .5) * W / L, (c.y + v * c.h - .5) * H / L); x *= L; y *= L; const b = bend(x, y); x = x * b / W + .5; y = y * b / H + .5; if (e.flipH) x = 1 - x;
    return e.rotate === 90 ? [y, 1 - x] : e.rotate === 180 ? [1 - x, 1 - y] : e.rotate === 270 ? [1 - y, x] : [x, y];
  };
  const fromFlat = (s, t) => {
    let [x, y] = e.rotate === 90 ? [1 - t, s] : e.rotate === 180 ? [1 - s, 1 - t] : e.rotate === 270 ? [t, 1 - s] : [s, t]; if (e.flipH) x = 1 - x; x = (x - .5) * W; y = (y - .5) * H;
    let qx = x, qy = y; if (kd) for (let i = 0; i < 6; i++) { const b = bend(qx, qy); qx = x / b; qy = y / b; }
    const [X, Y] = apply(Ti, qx / L, qy / L); return [(X * L / W + .5 - c.x) / c.w, (Y * L / H + .5 - c.y) / c.h];
  };
  const to = F ? (u, v) => { const [s, t] = toFlat(u, v), [dx, dy] = F.at(s, t); return [s + dx * ix, t + dy * iy]; } : toFlat;
  const from = F ? (s, t) => { let x = s, y = t; for (let i = 0; i < 8; i++) { const [dx, dy] = F.at(x, y); x += (s - dx * ix - x) * .8; y += (t - dy * iy - y) * .8; } return fromFlat(x, y); } : fromFlat;
  return { to, from, toFlat, fromFlat, crop: c, W, H, L, T };
}
export const toSource = (photo, e, u, v) => mapper(photo, e).to(u, v);
export const fromSource = (photo, e, s, t) => mapper(photo, e).from(s, t);

/* ---- 指で押すゆがみ ---- */
const GRID = 384;
/** 筆の一覧から、各点がどこを読むか(元画像の長辺=1の単位のずれ)を作る。続きを描いている間は、増えた分だけを足す */
export function warpField(photo, strokes) {
  if (!strokes?.length) return null;
  const key = strokes.map(s => s.id + ':' + s.pts.length).join(); let F = photo.wf; if (F?.key === key) return F;
  const Ls = Math.max(photo.w, photo.h), w = Math.max(2, Math.round(photo.w / Ls * GRID)), h = Math.max(2, Math.round(photo.h / Ls * GRID));
  const done = F && F.w === w && F.h === h ? F.done : null;
  const follows = done && done.length <= strokes.length && done.every((d, i) => d.id === strokes[i].id && (i < done.length - 1 ? d.n === strokes[i].pts.length : d.n <= strokes[i].pts.length));
  if (!follows) F = photo.wf = { w, h, d: new Float32Array(w * h * 2), tmp: new Float32Array(w * h * 2), done: [], version: (F?.version ?? 0), at: null };
  F.at ??= (s, t) => { // シェーダーの線形補間と同じ
    const x = Math.min(w - 1, Math.max(0, s * w - .5)), y = Math.min(h - 1, Math.max(0, t * h - .5)), i = Math.min(w - 2, x | 0), j = Math.min(h - 2, y | 0), a = x - i, b = y - j, k = (j * w + i) * 2, d = F.d;
    const f = c => (d[k + c] * (1 - a) + d[k + 2 + c] * a) * (1 - b) + (d[k + w * 2 + c] * (1 - a) + d[k + w * 2 + 2 + c] * a) * b; return [f(0), f(1)];
  };
  strokes.forEach((s, i) => { const from = F.done[i]?.n ?? 0; if (from < s.pts.length) { strokeWarp(F, s, from, photo.w / Ls, photo.h / Ls); F.done[i] = { id: s.id, n: s.pts.length }; } });
  F.key = key; F.version++; return F;
}
function strokeWarp(F, s, from, sw, sh) {
  const P = i => [s.pts[i][0] * sw, s.pts[i][1] * sh], k = s.k ?? .5;
  for (let i = from; i < s.pts.length; i++) {
    const [x, y] = P(i); if (s.tool !== 'push') { dab(F, s.tool, x, y, 0, 0, s.r, k * .09); continue; } if (!i) continue;
    const [a, b] = P(i - 1), dx = x - a, dy = y - b, n = Math.min(60, Math.max(1, Math.ceil(Math.hypot(dx, dy) / (s.r * .12)))); for (let j = 1; j <= n; j++) dab(F, 'push', a + dx * (j - .5) / n, b + dy * (j - .5) / n, dx / n * k * 1.6, dy / n * k * 1.6, s.r, 1);
  }
}
function dab(F, tool, cx, cy, dx, dy, r, k) {
  const { w, h, d, tmp } = F, G = GRID, m = Math.ceil(Math.hypot(dx, dy) * G) + 2, x0 = Math.max(0, Math.floor((cx - r) * G)), x1 = Math.min(w - 1, Math.ceil((cx + r) * G)), y0 = Math.max(0, Math.floor((cy - r) * G)), y1 = Math.min(h - 1, Math.ceil((cy + r) * G)); if (x0 > x1 || y0 > y1) return;
  const reach = tool === 'push' ? m : Math.ceil(r * G * .2) + 2, a0 = Math.max(0, y0 - reach) * w * 2; tmp.set(d.subarray(a0, Math.min(h, y1 + reach + 1) * w * 2), a0);
  const at = (X, Y, c) => { X = Math.min(w - 1.001, Math.max(0, X)); Y = Math.min(h - 1.001, Math.max(0, Y)); const i = X | 0, j = Y | 0, a = X - i, b = Y - j, q = (j * w + i) * 2 + c; return (tmp[q] * (1 - a) + tmp[q + 2] * a) * (1 - b) + (tmp[q + w * 2] * (1 - a) + tmp[q + w * 2 + 2] * a) * b; };
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const px = (x + .5) / G - cx, py = (y + .5) / G - cy, q = (px * px + py * py) / (r * r); if (q >= 1) continue; const f = (1 - q) * (1 - q), i = (y * w + x) * 2; let ox = 0, oy = 0;
    if (tool === 'restore') { const z = 1 - Math.min(1, f * k * 4); d[i] = tmp[i] * z; d[i + 1] = tmp[i + 1] * z; continue; }
    if (tool === 'push') { ox = -f * dx; oy = -f * dy; } else if (tool === 'twirl' || tool === 'untwirl') { const t = f * k * (tool === 'twirl' ? -1 : 1), c = Math.cos(t), s = Math.sin(t); ox = c * px - s * py - px; oy = s * px + c * py - py; } else { const z = f * k * (tool === 'bloat' ? -1 : 1); ox = px * z; oy = py * z; }
    d[i] = ox + at(x + ox * G, y + oy * G, 0); d[i + 1] = oy + at(x + ox * G, y + oy * G, 1);
  }
}
