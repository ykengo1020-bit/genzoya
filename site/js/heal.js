// 「消す」の計算。縮小した画像で、どこの模様をどこへ写すか(off)と、明るさ・色のなじませ量(cor)を決める。
// 実際の画素はGPUが元の解像度から写すので、細部はぼけない。乱数は固定なので、同じ操作は必ず同じ結果になる。
const EPS = 0.015, P = 3;
const enc = c => Math.log2(Math.max(c, 0) + EPS);

/** ブラシの1筆を計算の単位に分ける。電線のような長い筆は、細かさを保つため区切って処理する */
export function units(h, tw, th) {
  const r = Math.max(1.5, h.r * Math.max(tw, th)), R = r * 1.12 + 1, pts = h.pts.map(([x, y]) => [x * tw, y * th]);
  const box = (q, m) => { const X = q.map(a => a[0]), Y = q.map(a => a[1]), x = Math.max(0, Math.floor(Math.min(...X) - m)), y = Math.max(0, Math.floor(Math.min(...Y) - m)); return { x, y, w: Math.min(tw, Math.ceil(Math.max(...X) + m)) - x, h: Math.min(th, Math.ceil(Math.max(...Y) + m)) - y }; };
  const all = box(pts, R); let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const whole = Math.max(all.w, all.h) <= 28 * r || len * 2 * r > .35 * all.w * all.h, parts = [];
  if (whole) parts.push({ pts, later: [] });
  else {
    // 長い直線も区切れるよう、点の間隔を詰めてから分ける
    const d = [pts[0]]; for (let i = 1; i < pts.length; i++) { const [a, b] = [pts[i - 1], pts[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (4 * r)) || 1; for (let k = 1; k <= n; k++) d.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); }
    for (let i = 0; i < d.length - 1;) { let j = i + 1; while (j < d.length - 1) { const b = box(d.slice(i, j + 2), 0); if (Math.max(b.w, b.h) > 16 * r) break; j++; } parts.push({ pts: d.slice(i, j + 1), later: j < d.length - 1 ? d.slice(j) : [] }); i = j; }
  }
  return parts.map(q => {
    const b = box(q.pts, R), m = h.mode === 'fill' ? Math.max(.8 * Math.max(b.w, b.h), 8 * r, 30) : Math.max(6, .4 * r), g = box(q.pts, R + m), s = Math.max(1, Math.max(g.w, g.h) / 300);
    return { mode: h.mode, pts: q.pts, later: q.later, r, R, box: b, reg: g, lw: Math.max(1, Math.ceil(g.w / s)), lh: Math.max(1, Math.ceil(g.h / s)), dx: Math.round((h.dx || 0) * tw), dy: Math.round((h.dy || 0) * th) };
  }).filter(u => u.box.w > 0 && u.box.h > 0);
}

function distance(pts, w, h, g, sx, sy, lim) {
  const D = new Float32Array(w * h).fill(1e6);
  for (let i = 0; i < Math.max(1, pts.length - 1); i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1] ?? pts[i], ux = bx - ax, uy = by - ay, L = ux * ux + uy * uy;
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - lim - g.x) / sx)), x1 = Math.min(w - 1, Math.ceil((Math.max(ax, bx) + lim - g.x) / sx)), y0 = Math.max(0, Math.floor((Math.min(ay, by) - lim - g.y) / sy)), y1 = Math.min(h - 1, Math.ceil((Math.max(ay, by) + lim - g.y) / sy));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const px = g.x + (x + .5) * sx - ax, py = g.y + (y + .5) * sy - ay, t = L ? Math.min(1, Math.max(0, (px * ux + py * uy) / L)) : 0, d = Math.hypot(px - ux * t, py - uy * t), k = y * w + x; if (d < D[k]) D[k] = d; }
  }
  return D;
}
/** hole の中を、周りの値からなめらかに満たす(grad があればその勾配を保つ) */
function poisson(v, hole, ban, w, h, grad, iters) {
  const list = []; for (let i = 0; i < w * h; i++) if (hole[i]) list.push(i);
  for (const i of list) { const x = i % w; let n = 0; if (x > 0 && !ban[i - 1]) n |= 1; if (x < w - 1 && !ban[i + 1]) n |= 2; if (i >= w && !ban[i - w]) n |= 4; if (i < w * (h - 1) && !ban[i + w]) n |= 8; nb[i] = n; }
  const step = [-1, 1, -w, w];
  for (let it = 0; it < iters; it++) { const om = it < 4 ? 1 : 1.85; for (let q = 0; q < list.length; q++) { const i = list[it & 1 ? list.length - 1 - q : q], n = nb[i]; if (!n) continue; for (let c = 0; c < 3; c++) { let s = 0, k = 0; for (let d = 0; d < 4; d++) if (n >> d & 1) { s += v[(i + step[d]) * 3 + c] + (grad ? grad[(i * 4 + d) * 3 + c] : 0); k++; } v[i * 3 + c] += om * (s / k - v[i * 3 + c]); } } }
}
let nb;

/** 縮小の段を1つ作る。穴に少しでもかかる画素は穴とみなす */
function shrink({ v, hole, ban, w, h }) {
  const W = Math.ceil(w / 2), H = Math.ceil(h / 2), o = { w: W, h: H, v: new Float32Array(W * H * 3), hole: new Uint8Array(W * H), ban: new Uint8Array(W * H) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const j = y * W + x, s = [0, 0, 0]; let n = 0, hl = 0, bn = 0;
    for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) { const X = Math.min(w - 1, x * 2 + a), Y = Math.min(h - 1, y * 2 + b), i = Y * w + X; if (hole[i]) hl = 1; else if (ban[i]) bn = 1; else { for (let c = 0; c < 3; c++) s[c] += v[i * 3 + c]; n++; } }
    o.hole[j] = hl; o.ban[j] = !hl && bn; if (n) for (let c = 0; c < 3; c++) o.v[j * 3 + c] = s[c] / n;
  }
  return o;
}
function depth(hole, w, h) { // 穴の厚み(最も奥の画素まで何画素あるか)
  let cur = hole.slice(), n = 0, left = true;
  while (left && n < 200) { left = false; const nx = cur.slice(); for (let i = 0; i < cur.length; i++) if (cur[i]) { const x = i % w; if ((x > 0 && !cur[i - 1]) || (x < w - 1 && !cur[i + 1]) || (i >= w && !cur[i - w]) || (i < w * (h - 1) && !cur[i + w])) nx[i] = 0; else left = true; } cur = nx; n++; }
  return n;
}

/** 似た模様を探して穴を埋める(粗い段から細かい段へ)。戻り値は画素ごとの写し元 */
function search(v, hole, ban, w, h) {
  let seed = 20270101; const rnd = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const lv = [{ v, hole, ban, w, h }]; for (let d = depth(hole, w, h); d > 2 && Math.min(lv.at(-1).w, lv.at(-1).h) > 28 && lv.length < 7; d /= 2) lv.push(shrink(lv.at(-1)));
  let prev = null;
  for (let l = lv.length - 1; l >= 0; l--) {
    const { v, hole, ban, w, h } = lv[l], N = w * h, bad = new Uint8Array(N), need = new Uint8Array(N), src = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (x < P || y < P || x >= w - P || y >= h - P) bad[i] = 1; if (hole[i] || ban[i]) for (let b = Math.max(0, y - P); b <= Math.min(h - 1, y + P); b++) for (let a = Math.max(0, x - P); a <= Math.min(w - 1, x + P); a++) { bad[b * w + a] = 1; if (hole[i]) need[b * w + a] = 1; } }
    for (let i = 0; i < N; i++) if (!bad[i]) src.push(i);
    if (src.length < 12) { if (l) continue; return null; }
    const T = []; for (let i = 0; i < N; i++) if (need[i]) T.push(i);
    const nn = new Int32Array(N).fill(-1), D = new Float32Array(N);
    const cost = (p, s, best) => { // 写真の端からはみ出す分は比べない
      const px = p % w, py = (p - px) / w; let d = 0, n = 0;
      for (let b = -P; b <= P; b++) { const y = py + b; if (y < 0 || y >= h) continue; for (let a = -P; a <= P; a++) { const x = px + a; if (x < 0 || x >= w) continue; const i = y * w + x; if (ban[i]) continue; const A = i * 3, B = (s + b * w + a) * 3, e = v[A] - v[B], f = v[A + 1] - v[B + 1], g = v[A + 2] - v[B + 2]; d += e * e + f * f + g * g; n++; } if (d > best * 49) return 1e9; }
      return n ? d / n : 1e9;
    };
    if (!prev) { nb = new Uint8Array(N); poisson(v, hole, ban, w, h, null, 120); }
    else for (let i = 0; i < N; i++) if (hole[i]) { const x = i % w, y = (i - x) / w, q = prev.nn[Math.min(prev.h - 1, y >> 1) * prev.w + Math.min(prev.w - 1, x >> 1)]; let s = -1; if (q >= 0) { const qx = q % prev.w; s = ((q - qx) / prev.w * 2 + (y & 1)) * w + qx * 2 + (x & 1); } if (s >= 0 && s < N && !hole[s] && !ban[s]) for (let c = 0; c < 3; c++) v[i * 3 + c] = v[s * 3 + c]; }
    if (prev && T.some(i => hole[i] && prev.nn[Math.min(prev.h - 1, (i / w | 0) >> 1) * prev.w + Math.min(prev.w - 1, (i % w) >> 1)] < 0)) { nb = new Uint8Array(N); }
    for (const i of T) { let s = -1; if (prev) { const x = i % w, y = (i - x) / w, q = prev.nn[Math.min(prev.h - 1, y >> 1) * prev.w + Math.min(prev.w - 1, x >> 1)]; if (q >= 0) { const qx = q % prev.w; s = ((q - qx) / prev.w * 2 + (y & 1)) * w + Math.min(w - 1, qx * 2 + (x & 1)); if (s >= N || bad[s]) s = -1; } } nn[i] = s < 0 ? src[rnd() * src.length | 0] : s; D[i] = cost(i, nn[i], 1e9); }
    const em = l === lv.length - 1 ? 12 : l > 1 ? 6 : l ? 4 : 3;
    for (let e = 0; e < em; e++) {
      if (e) for (const i of T) D[i] = cost(i, nn[i], 1e9);
      for (let it = 0; it < 3; it++) {
        const fwd = !(it & 1), k = fwd ? -1 : 1;
        for (let q = 0; q < T.length; q++) {
          const i = T[fwd ? q : T.length - 1 - q], x = i % w; let best = D[i], bs = nn[i];
          const tryS = s => { if (s < 0 || s >= N || bad[s] || s === bs) return; const d = cost(i, s, best); if (d < best) { best = d; bs = s; } };
          if (x + k >= 0 && x + k < w && nn[i + k] >= 0) tryS(nn[i + k] - k); const u = i + k * w; if (u >= 0 && u < N && nn[u] >= 0) tryS(nn[u] - k * w);
          for (let R = Math.max(w, h); R >= 1; R = R / 2 | 0) { const bx = bs % w, by = (bs - bx) / w, X = bx + ((rnd() * 2 - 1) * R | 0), Y = by + ((rnd() * 2 - 1) * R | 0); if (X >= 0 && X < w && Y >= 0 && Y < h) tryS(Y * w + X); }
          D[i] = best; nn[i] = bs;
        }
      }
      if (l === 0 && e === em - 1) break;
      // 重なり合う候補の加重平均で穴の中を更新する
      const ds = Float32Array.from(T, i => D[i]).sort(), sg = Math.max(1e-4, ds[ds.length * .7 | 0]), A = new Float32Array(N * 3), Wt = new Float32Array(N);
      for (const i of T) { const wt = Math.exp(-D[i] / sg) + 1e-5, x = i % w, y = (i - x) / w, s = nn[i]; for (let b = -P; b <= P; b++) { if (y + b < 0 || y + b >= h) continue; for (let a = -P; a <= P; a++) { if (x + a < 0 || x + a >= w) continue; const j = i + b * w + a; if (!hole[j]) continue; const S = (s + b * w + a) * 3; A[j * 3] += wt * v[S]; A[j * 3 + 1] += wt * v[S + 1]; A[j * 3 + 2] += wt * v[S + 2]; Wt[j] += wt; } } }
      for (const j of T) if (Wt[j]) for (let c = 0; c < 3; c++) v[j * 3 + c] = A[j * 3 + c] / Wt[j];
    }
    prev = { nn, w, h };
  }
  // 隣どうしの写し元をそろえ、継ぎ目の数を減らす
  let off = new Int32Array(w * h * 2); const nn = prev.nn;
  for (let i = 0; i < w * h; i++) if (nn[i] >= 0) { off[i * 2] = nn[i] % w - i % w; off[i * 2 + 1] = (nn[i] / w | 0) - (i / w | 0); }
  for (let pass = 0; pass < 3; pass++) { const nx = off.slice(); for (let i = 0; i < w * h; i++) if (hole[i]) { const x = i % w, y = i / w | 0, m = new Map(); let bk = null, bn = 0; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const X = x + a, Y = y + b; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const j = Y * w + X; if (nn[j] < 0) continue; const ox = off[j * 2], oy = off[j * 2 + 1], tx = x + ox, ty = y + oy; if (tx < 0 || ty < 0 || tx >= w || ty >= h || hole[ty * w + tx] || ban[ty * w + tx]) continue; const k = ox * 4096 + oy, c = (m.get(k) ?? 0) + (a || b ? 1 : 1.5); m.set(k, c); if (c > bn) { bn = c; bk = [ox, oy]; } } if (bk) { nx[i * 2] = bk[0]; nx[i * 2 + 1] = bk[1]; } } off = nx; }
  return off;
}

/** @param u units() の1つ @param px 縮小画像(RGBA) @param px2 写し元だけをずらして読んだ縮小画像(mode が fill 以外) */
export function solve(u, px, px2) {
  const { lw: w, lh: h, reg: g, mode } = u, N = w * h, sx = g.w / w, sy = g.h / h, D = distance(u.pts, w, h, g, sx, sy, u.R + 3 * sx), hole = new Uint8Array(N), ban = new Uint8Array(N);
  for (let i = 0; i < N; i++) hole[i] = D[i] < u.R ? 1 : 0;
  if (u.later.length && mode === 'fill') { const E = distance(u.later, w, h, g, sx, sy, u.R + sx); for (let i = 0; i < N; i++) ban[i] = !hole[i] && E[i] < u.R + sx ? 1 : 0; }
  const v = new Float32Array(N * 3); for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) v[i * 3 + c] = enc(px[i * 4 + c]);
  const full = new Float32Array(N * 2), cor = new Float32Array(N * 4); let S = null, off = null;
  if (mode === 'fill') { off = search(v.slice(), hole, ban, w, h); if (!off) off = new Int32Array(N * 2); for (let i = 0; i < N; i++) { full[i * 2] = Math.round(off[i * 2] * sx); full[i * 2 + 1] = Math.round(off[i * 2 + 1] * sy); } }
  else { for (let i = 0; i < N; i++) { full[i * 2] = u.dx; full[i * 2 + 1] = u.dy; } S = new Float32Array(N * 3); for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) S[i * 3 + c] = enc(px2[i * 4 + c]); }
  if (mode !== 'clone') {
    const at = (i, j, c) => { if (S) return S[j * 3 + c]; const x = j % w + off[i * 2], y = (j / w | 0) + off[i * 2 + 1]; return x < 0 || y < 0 || x >= w || y >= h ? NaN : v[(y * w + x) * 3 + c]; }, G = new Float32Array(N * 12), t = v.slice(), step = [-1, 1, -w, w];
    for (let i = 0; i < N; i++) if (hole[i]) for (let c = 0; c < 3; c++) { t[i * 3 + c] = at(i, i, c); for (let d = 0; d < 4; d++) { const j = i + step[d], x = i % w; if ((d === 0 && !x) || (d === 1 && x === w - 1) || j < 0 || j >= N) continue; let g1 = at(i, i, c) - at(i, j, c), n = 1; if (hole[j]) { const g2 = at(j, i, c) - at(j, j, c); if (g2 === g2) { g1 = g1 === g1 ? (g1 + g2) / 2 : g2; } } G[(i * 4 + d) * 3 + c] = g1 === g1 ? g1 * n : 0; } }
    nb = new Uint8Array(N); poisson(t, hole, ban, w, h, G, 260);
    for (let i = 0; i < N; i++) if (hole[i]) for (let c = 0; c < 3; c++) cor[i * 4 + c] = Math.max(-2, Math.min(2, t[i * 3 + c] - at(i, i, c)));
  }
  // 境目の補間用に、穴のすぐ外へ値を延ばす
  let done = hole; for (let k = 0; k < 2; k++) { const nx = done.slice(); for (let i = 0; i < N; i++) if (!done[i]) { const x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < N && done[j]) { full[i * 2] = full[j * 2]; full[i * 2 + 1] = full[j * 2 + 1]; for (let c = 0; c < 3; c++) cor[i * 4 + c] = cor[j * 4 + c]; nx[i] = 1; break; } } done = nx; }
  for (let i = 0; i < N; i++) cor[i * 4 + 3] = D[i];
  const x0 = Math.max(0, Math.floor((u.box.x - g.x) / sx) - 2), y0 = Math.max(0, Math.floor((u.box.y - g.y) / sy) - 2), x1 = Math.min(w, Math.ceil((u.box.x + u.box.w - g.x) / sx) + 2), y1 = Math.min(h, Math.ceil((u.box.y + u.box.h - g.y) / sy) + 2), cw = x1 - x0, ch = y1 - y0, a = new Float32Array(cw * ch * 4), b = new Float32Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const i = (y + y0) * w + x + x0, j = (y * cw + x) * 4; a[j] = full[i * 2]; a[j + 1] = full[i * 2 + 1]; for (let c = 0; c < 4; c++) b[j + c] = cor[i * 4 + c]; }
  return { off: a, cor: b, w: cw, h: ch, low: [g.x + x0 * sx, g.y + y0 * sy, sx, sy] };
}
