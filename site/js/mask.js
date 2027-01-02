// 選択範囲の計算。どれも「元画像を縮小した大きさ」の0〜255の濃淡を、新しく作って返す(元のデータは変えない)
export const MASK_LONG = 2048;
export const maskSize = photo => { const k = Math.min(1, MASK_LONG / Math.max(photo.w, photo.h)); return [Math.max(1, Math.round(photo.w * k)), Math.max(1, Math.round(photo.h * k))]; };

/** これまでの選択 a に、新しい範囲 b を 置き換える/足す/引く/重なりだけ残す */
export function combine(a, b, how) {
  if (!a || how === 'new') return how === 'sub' ? new Uint8Array(b.length) : how === 'and' ? new Uint8Array(b.length) : b;
  const o = new Uint8Array(b.length);
  if (how === 'add') for (let i = 0; i < o.length; i++) o[i] = Math.max(a[i], b[i]); else if (how === 'sub') for (let i = 0; i < o.length; i++) o[i] = Math.min(a[i], 255 - b[i]); else for (let i = 0; i < o.length; i++) o[i] = Math.min(a[i], b[i]);
  return o;
}
export const invert = a => a.map(v => 255 - v);
export const isEmpty = a => !a.some(v => v > 127);

/** 図形を描く関数から範囲を作る。g は元画像0..1を画素に直した2Dキャンバス */
export function fromPath(w, h, draw) {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = g.lineJoin = 'round'; draw(g, w, h);
  const d = g.getImageData(0, 0, w, h).data, o = new Uint8Array(w * h); for (let i = 0; i < o.length; i++) o[i] = d[i * 4 + 3]; return o;
}
export const polygon = (pts, w, h) => fromPath(w, h, g => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x * w, y * h) : g.moveTo(x * w, y * h)); g.closePath(); g.fill('evenodd'); });
export const strokeArea = (pts, r, w, h) => fromPath(w, h, g => { g.lineWidth = Math.max(1, 2 * r * Math.max(w, h)); g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x * w, y * h) : g.moveTo(x * w, y * h)); if (pts.length === 1) g.lineTo(pts[0][0] * w + .01, pts[0][1] * h); g.stroke(); });

/** 平均化を3回重ねた、ガウスに近いぼかし */
export function blur(a, w, h, r) {
  if (r < .5) return a; let s = Float32Array.from(a), t = new Float32Array(a.length); const R = Math.max(1, Math.round(r * .58));
  const pass = (src, dst, n, m, step, jump) => { const k = 1 / (2 * R + 1); for (let j = 0; j < m; j++) { const o = j * jump; let sum = src[o] * (R + 1); for (let i = 1; i <= R; i++) sum += src[o + Math.min(n - 1, i) * step]; for (let i = 0; i < n; i++) { dst[o + i * step] = sum * k; sum += src[o + Math.min(n - 1, i + R + 1) * step] - src[o + Math.max(0, i - R) * step]; } } };
  for (let i = 0; i < 3; i++) { pass(s, t, w, h, 1, w); pass(t, s, h, w, w, 1); } return Uint8Array.from(s, v => v + .5);
}
/** 境目を r 画素だけ外(正)か内(負)へ動かす。境目からの距離で決めるので、角が四角くならない */
export function grow(a, w, h, r) {
  const d = distance(a, w, h, r > 0), R = Math.abs(r), o = new Uint8Array(a.length);
  for (let i = 0; i < o.length; i++) { const v = Math.min(1, Math.max(0, R + .5 - d[i])) * 255; o[i] = r > 0 ? Math.max(a[i], v) : Math.min(a[i], 255 - v); } return o;
}
function distance(a, w, h, out) { // 選択の中(out)か外(!out)までの距離
  const INF = 1e10, f = new Float64Array(w * h), n = Math.max(w, h), v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(n); for (let i = 0; i < f.length; i++) f[i] = (a[i] > 127) === out ? 0 : INF;
  const line = (o, s, n) => { let k = 0; for (let i = 0; i < n; i++) g[i] = f[o + i * s]; v[0] = 0; z[0] = -INF; z[1] = INF; for (let q = 1; q < n; q++) { let s2; do { const p = v[k]; s2 = (g[q] + q * q - g[p] - p * p) / (2 * q - 2 * p); } while (s2 <= z[k] && --k > -1); k++; v[k] = q; z[k] = s2; z[k + 1] = INF; } k = 0; for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; f[o + q * s] = (q - v[k]) ** 2 + g[v[k]]; } };
  for (let x = 0; x < w; x++) line(x, w, h); for (let y = 0; y < h; y++) line(y * w, 1, w); return Float32Array.from(f, Math.sqrt);
}

/** 似た色を選ぶ。px は見えている色(RGBA)。near なら、つながった範囲だけ */
export function similar(px, pw, ph, s, t, tol, near, w, h) {
  const cx = Math.min(pw - 1, Math.max(0, s * pw | 0)), cy = Math.min(ph - 1, Math.max(0, t * ph | 0)), N = pw * ph, c = [0, 0, 0]; let n = 0;
  for (let y = Math.max(0, cy - 1); y <= Math.min(ph - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(pw - 1, cx + 1); x++) { for (let k = 0; k < 3; k++) c[k] += px[(y * pw + x) * 4 + k]; n++; } for (let k = 0; k < 3; k++) c[k] /= n;
  // 明るさより色みの違いを重く見るので、陰のついた同じ色の面も続けて選べる
  const T = 4 + tol * 1.5, soft = 3 + T * .25, Y0 = c[0] * .3 + c[1] * .59 + c[2] * .11, d = i => { const r = px[i * 4] - c[0], g = px[i * 4 + 1] - c[1], b = px[i * 4 + 2] - c[2], y = px[i * 4] * .3 + px[i * 4 + 1] * .59 + px[i * 4 + 2] * .11 - Y0; return Math.sqrt(y * y * .7 + ((r - y) ** 2 + (g - y) ** 2 + (b - y) ** 2) * .9); };
  const o = new Uint8Array(N); if (!near) for (let i = 0; i < N; i++) o[i] = Math.min(1, Math.max(0, (T + soft - d(i)) / soft)) * 255;
  else { const seen = new Uint8Array(N), q = new Int32Array(N); let a = 0, b = 0; q[b++] = cy * pw + cx; seen[q[0]] = 1; while (a < b) { const i = q[a++], v = Math.min(1, Math.max(0, (T + soft - d(i)) / soft)); o[i] = v * 255; if (v < 1) continue; const x = i % pw; for (const j of [x ? i - 1 : -1, x < pw - 1 ? i + 1 : -1, i - pw, i + pw]) if (j >= 0 && j < N && !seen[j]) { seen[j] = 1; q[b++] = j; } } }
  return resize(close(o, pw, ph), pw, ph, w, h);
}
function close(a, w, h) { // ノイズでできた1〜2画素の穴をふさぐ
  const o = a.slice(); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (a[i] > 200) continue; const q = [a[i - 1], a[i + 1], a[i - w], a[i + w], a[i - w - 1], a[i - w + 1], a[i + w - 1], a[i + w + 1]].sort((m, n) => m - n); if (q[3] > a[i]) o[i] = q[3]; } return o;
}
export function resize(a, w, h, W, H) {
  if (w === W && h === H) return a; const o = new Uint8Array(W * H), X = new Int32Array(W), F = new Float32Array(W); for (let x = 0; x < W; x++) { const p = Math.min(w - 1, Math.max(0, (x + .5) * w / W - .5)); X[x] = p; F[x] = p - X[x]; }
  for (let y = 0; y < H; y++) { const p = Math.min(h - 1, Math.max(0, (y + .5) * h / H - .5)), j = p | 0, b = p - j, r0 = j * w, r1 = Math.min(h - 1, j + 1) * w; for (let x = 0; x < W; x++) { const i = X[x], i1 = Math.min(w - 1, i + 1), f = F[x]; o[y * W + x] = (a[r0 + i] * (1 - f) + a[r0 + i1] * f) * (1 - b) + (a[r1 + i] * (1 - f) + a[r1 + i1] * f) * b + .5; } }
  return o;
}
/** 選択している部分を囲む四角(元画像 0..1)。なければ null */
export function bounds(a, w, h) { let x0 = w, y0 = h, x1 = -1, y1 = -1; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; } return x1 < 0 ? null : { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h }; }
export const coverage = a => { let n = 0; for (const v of a) n += v; return n / 255 / a.length; };

/** 選択の輪郭を線にする(元画像 0..1 の点列の一覧)。表示用なので細かすぎる凹凸は省く */
export function outline(a, w, h) {
  const k = Math.max(1, Math.round(Math.max(w, h) / 1024)), W = Math.floor(w / k) + 2, H = Math.floor(h / k) + 2, v = (x, y) => x <= 0 || y <= 0 || x >= W - 1 || y >= H - 1 ? 0 : a[Math.min(h - 1, (y - 1) * k + (k >> 1)) * w + Math.min(w - 1, (x - 1) * k + (k >> 1))], next = new Map(), key = (x, y) => y * (2 * W + 2) + x;
  const E = (x, y, e) => { const A = e === 0 ? [x, y] : e === 1 ? [x + 1, y] : e === 2 ? [x, y + 1] : [x, y], B = e === 0 ? [x + 1, y] : e === 1 ? [x + 1, y + 1] : e === 2 ? [x + 1, y + 1] : [x, y + 1], p = v(...A), q = v(...B), t = (127.5 - p) / (q - p); return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]; }, ek = (x, y, e) => e === 0 ? key(2 * x + 1, 2 * y) : e === 2 ? key(2 * x + 1, 2 * y + 2) : e === 3 ? key(2 * x, 2 * y + 1) : key(2 * x + 2, 2 * y + 1);
  const T = { 1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[1, 0]], 5: [[3, 0], [1, 2]], 6: [[2, 0]], 7: [[3, 0]], 8: [[0, 3]], 9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[0, 1]], 12: [[1, 3]], 13: [[1, 2]], 14: [[2, 3]] };
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) { const c = (v(x, y) > 127 ? 8 : 0) | (v(x + 1, y) > 127 ? 4 : 0) | (v(x + 1, y + 1) > 127 ? 2 : 0) | (v(x, y + 1) > 127 ? 1 : 0); for (const [p, q] of T[c] ?? []) next.set(ek(x, y, p), { to: ek(x, y, q), pt: E(x, y, p) }); }
  const out = []; for (const s of [...next.keys()]) { if (!next.has(s)) continue; const P = []; let c = s; while (next.has(c)) { const n = next.get(c); next.delete(c); P.push(n.pt); c = n.to; } if (P.length > 5) out.push(thin(P, .45).map(([x, y]) => [((x - 1) * k + (k >> 1) + .5) / w, ((y - 1) * k + (k >> 1) + .5) / h])); }
  return out.sort((p, q) => q.length - p.length).slice(0, 400);
}
function thin(P, tol) { // ダグラス・ポイカー法
  const keep = new Uint8Array(P.length), st = [[0, P.length - 1]]; keep[0] = keep[P.length - 1] = 1;
  while (st.length) { const [a, b] = st.pop(), [ax, ay] = P[a], dx = P[b][0] - ax, dy = P[b][1] - ay, L = Math.hypot(dx, dy); let m = tol, k = -1; for (let i = a + 1; i < b; i++) { const px = P[i][0] - ax, py = P[i][1] - ay, d = L > 1e-6 ? Math.abs(px * dy - py * dx) / L : Math.hypot(px, py); if (d > m) { m = d; k = i; } } if (k > 0) { keep[k] = 1; st.push([a, k], [k, b]); } }
  return P.filter((_, i) => keep[i]);
}

/** 粗い範囲の境目を、写真の輪郭に沿わせる(ガイド付きフィルター)。g は同じ大きさの明るさ0..1 */
export function refine(a, g, w, h, r = 10, eps = 4e-4) {
  const N = w * h, box = s => { const t = new Float32Array(N), o = new Float32Array(N), go = (src, dst, n, m, step, jump) => { for (let j = 0; j < m; j++) { const b = j * jump; let sum = 0, c = 0; for (let i = 0; i <= Math.min(r, n - 1); i++) { sum += src[b + i * step]; c++; } for (let i = 0; i < n; i++) { dst[b + i * step] = sum / c; if (i + r + 1 < n) { sum += src[b + (i + r + 1) * step]; c++; } if (i - r >= 0) { sum -= src[b + (i - r) * step]; c--; } } } }; go(s, t, w, h, 1, w); go(t, o, h, w, w, 1); return o; }, p = Float32Array.from(a, v => v / 255), F = f => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = f(i); return o; };
  const mi = box(g), mp = box(p), ip = box(F(i => g[i] * p[i])), ii = box(F(i => g[i] * g[i])), A = F(i => (ip[i] - mi[i] * mp[i]) / (ii[i] - mi[i] * mi[i] + eps)), B = F(i => mp[i] - A[i] * mi[i]), ma = box(A), mb = box(B), o = new Uint8Array(N);
  for (let i = 0; i < N; i++) { const near = mp[i] > .01 && mp[i] < .99, q = near ? ma[i] * g[i] + mb[i] : p[i]; o[i] = Math.min(1, Math.max(0, (q - .06) / .88)) * 255 + .5; } return o;
}
