// 重ねた写真を周りに合わせる値を求める。色をそのまま写すのではなく、光の色、明るさの幅、ピント、粒子の差を測って控えめに寄せる。
// 画素は { px: RGBA(0〜255、乗算していない), w, h }。1画素の大きさは両方で同じ(写真の長辺 = scale 画素)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), LIN = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2), log2 = v => Math.log2(Math.max(v, 1e-4));
const GRAIN = .094; // 粒子100のときの、等倍でのざらつき(標準偏差)。シェーダーに合わせた実測値。縮小すると、その分だけ弱まる

/** 光の色、明るさ、コントラスト、彩度。weight(x, y) は画素の重み */
function look({ px, w, h }, weight) {
  const st = Math.max(1, Math.floor(Math.sqrt(w * h / 14000))), P = []; let W = 0, N = 0, lm = 0, m = 0, m2 = 0, ch = 0; const il = [0, 0, 0];
  for (let y = st >> 1; y < h; y += st) for (let x = st >> 1; x < w; x += st) {
    const i = (y * w + x) * 4, k = px[i + 3] / 255 * weight(x, y); if (k < .01) continue; const r = LIN[px[i]], g = LIN[px[i + 1]], b = LIN[px[i + 2]], Y = .3 * r + .59 * g + .11 * b, e = Y ** (1 / 2.2), hi = Math.max(r, g, b), lo = Math.min(r, g, b), E = Math.max(px[i], px[i + 1], px[i + 2]) / 255, D = E - Math.min(px[i], px[i + 1], px[i + 2]) / 255;
    W += k; lm += k * log2(Y + .002); m += k * e; m2 += k * e * e; ch += k * D; P.push([e, k]);
    if (hi > .01 && hi < .98) { const n = k * (1 - (hi - lo) / hi) ** 3; N += n; il[0] += n * r ** 3; il[1] += n * g ** 3; il[2] += n * b ** 3; } // 色の薄い所ほど、光の色をよく表す
  }
  if (!W) return null; P.sort((a, b) => a[0] - b[0]); const at = f => { let s = 0; for (const [e, k] of P) if ((s += k) >= f * W) return e; return P.at(-1)[0]; };
  return { light: il.map(v => log2(Math.cbrt(v / Math.max(N, 1e-9)))), sure: clamp(N / W * 5, 0, 1), mean: lm / W, sd: Math.sqrt(Math.max(1e-5, m2 / W - (m / W) ** 2)), chroma: ch / W, lo: at(.02), hi: at(.95) };
}
const grey = ({ px, w, h }) => { const o = new Float32Array(w * h); for (let i = 0; i < o.length; i++) o[i] = (px[i * 4] * .3 + px[i * 4 + 1] * .59 + px[i * 4 + 2] * .11) / 255; return o; };
const tiles = (p, n, f, M = 1) => { for (let y = M; y + n + M <= p.h; y += n) for (let x = M; x + n + M <= p.w; x += n) { let ok = true; for (const [a, b] of [[0, 0], [n, 0], [0, n], [n, n], [n >> 1, n >> 1]]) if (p.px[((y + b) * p.w + x + a) * 4 + 3] < 250) ok = false; if (ok) f(x, y); } };
/** はっきりした輪郭のある所だけを見て、いちばん鋭い部分のピントを測る(大きいほど鋭い) */
function sharp(p, g) {
  g = gauss(g, p.w, p.h, 1); // 8ビットの段差を細部と間違えないよう、少しならしてから測る
  const n = 16, T = [], w = p.w; tiles(p, n, (x0, y0) => { let a = 0, b = 0; for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) { const i = y * w + x, c = g[i] * 4; a += Math.abs(g[i - 2] + g[i + 2] + g[i - 2 * w] + g[i + 2 * w] - c); b += Math.abs(g[i - 8] + g[i + 8] + g[i - 8 * w] + g[i + 8 * w] - c); } T.push([b, a / (b + .05)]); }, 8);
  if (T.length < 6) return null; T.sort((a, b) => b[0] - a[0]); if (T[0][0] < n * n * .02) return null; const top = T.slice(0, Math.max(4, Math.ceil(T.length * .12))).map(t => t[1]).sort((a, b) => b - a); return top[Math.floor(top.length * .2)];
}
function grain(p, g) {
  const n = 8, T = [], w = p.w; tiles(p, n, (x0, y0) => { let s = 0, m = 0; for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) { const i = y * w + x; m += g[i]; s += (g[i] - (g[i - 1] + g[i + 1] + g[i - w] + g[i + w]) / 4) ** 2; } m /= n * n; if (m > .08 && m < .92) T.push(Math.sqrt(s / (n * n) / 1.25)); });
  if (T.length < 12) return null; T.sort((a, b) => a - b); return T[Math.floor(T.length * .15)];
}
function gauss(g, w, h, s) {
  const R = Math.ceil(s * 3), K = Array.from({ length: R + 1 }, (_, i) => Math.exp(-i * i / 2 / s / s)), sum = K.reduce((a, b) => a + b * 2, -1), t = new Float32Array(g.length), o = new Float32Array(g.length);
  for (const [a, b, dx] of [[g, t, 1], [t, o, 0]]) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = a[y * w + x] * K[0]; for (let i = 1; i <= R; i++) v += K[i] * (dx ? a[y * w + Math.max(0, x - i)] + a[y * w + Math.min(w - 1, x + i)] : a[Math.max(0, y - i) * w + x] + a[Math.min(h - 1, y + i) * w + x]); b[y * w + x] = v / sum; } return o;
}

/** back: 下の写真、front: 重ねる写真。near(x, y) は下の写真の画素が重ねる写真にどれだけ近いか、seen は重ねる写真の見えている度合い */
export function match(back, front, { near, seen, scale, full = scale, solid, behind, strength = 1 }) {
  const B = look(back, near), F = look(front, seen), o = { exposure: 0, contrast: 0, blacks: 0, temp: 0, tint: 0, saturation: 0, blur: 0, grain: 0, edge: solid ? 0 : 40, wrap: solid || behind ? 0 : 35 }; if (!B || !F) return null; const K = clamp(strength, 0, 2);
  const d = B.light.map((v, i) => v - F.light[i]), T = (d[0] - d[2]) / 2, M = (d[0] + d[2]) / 2 - d[1], sure = F.sure * (.3 + .7 * B.sure), ev = ((B.mean - F.mean) * .5 + 2.2 * (log2(B.hi) - log2(F.hi)) * .5) * .5 * K;
  o.exposure = clamp(ev, -1.5, 1.2); o.temp = clamp(T / .6 * 100 * .65 * sure * K, -70, 70); o.tint = clamp(M / .6 * 100 * .45 * sure * K, -35, 35); o.contrast = clamp(50 * log2(B.sd / F.sd) * K, -28, 22);
  const k = 2 ** (o.contrast / 100), lo = .45 + (F.lo * 2 ** (o.exposure / 2.2) - .45) * k, lift = (B.lo - lo) / (1 - clamp(lo, 0, .9)); o.blacks = clamp(lift / .3 * 100 * (lift > 0 ? .75 : .5) * K, -25, 70);
  o.saturation = B.chroma < .012 ? -100 : clamp(50 * log2(B.chroma / Math.max(F.chroma, .01)) * K, -35, 12);
  const gb = grey(back), gf = grey(front), sb = behind ? null : sharp(back, gb); let sf = sharp(front, gf), blurred = gf;
  if (sb && sf && sf > sb * 1.15) for (const s of [.5, .7, .9, 1.2, 1.6, 2.1, 2.8, 3.7, 5, 7]) { blurred = gauss(gf, front.w, front.h, s); o.blur = 100 * (s / scale / .02) ** (2 / 3); if (sharp(front, blurred) <= sb * 1.08) break; }
  const nb = grain(back, gb), nf = grain(front, blurred); if (nb !== null) { const need = Math.sqrt(Math.max(0, nb * nb - (nf ?? 0) ** 2)); if (need > .0018) o.grain = clamp(need / (GRAIN / Math.max(1, full / scale / Math.max(1, full / 4200))) * 100, 0, 100); }
  for (const q in o) o[q] = q === 'exposure' ? Math.round(o[q] * 20) / 20 : Math.round(o[q]); return o;
}
