// サンプル用・検証用のDNGを計算で作る: node tools/make-sample.mjs
import fs from 'node:fs';
const chart = process.argv[2] === 'chart', out = process.argv[3] ?? new URL('../site/samples/lake.dng', import.meta.url);
const W = chart ? 1200 : 2592, H = chart ? 800 : 1728, WHITE = 15871, BLACK = 512;
const XYZ2CAM = [0.7374, -0.2389, -0.0551, -0.5435, 1.3162, 0.2519, -0.1006, 0.1795, 0.6552]; // XYZ→カメラ
const S2X = [0.4124, 0.3576, 0.1805, 0.2126, 0.7152, 0.0722, 0.0193, 0.1192, 0.9505];
const mv = (m, v) => [0, 3, 6].map(i => m[i] * v[0] + m[i + 1] * v[1] + m[i + 2] * v[2]);
let seed = 7; const rnd = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(6.28318 * rnd());
const hash = (x, y) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
const ns = (x, y) => { const i = Math.floor(x), j = Math.floor(y); let f = x - i, g = y - j; f = f * f * (3 - 2 * f); g = g * g * (3 - 2 * g); return (hash(i, j) * (1 - f) + hash(i + 1, j) * f) * (1 - g) + (hash(i, j + 1) * (1 - f) + hash(i + 1, j + 1) * f) * g; };
const fbm = (x, y, o = 5) => { let s = 0, a = .5; for (let i = 0; i < o; i++) { s += a * ns(x, y); x = x * 2.03 + 11.3; y = y * 2.03 + 5.7; a *= .5; } return s; };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t), sm = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
const A = W / H, HZ = .56, SUN = [1.04, .435];
const ridge = (x, k) => [.395 - .13 * fbm(x * 1.7 + 3.1, 1, 7), .47 - .11 * fbm(x * 2.6 + 9.4, 4, 7), .535 - .085 * fbm(x * 4.2 + 21, 8, 6)][k];
function sky(x, y) {
  const d = Math.hypot(x - SUN[0], (y - SUN[1]) * 1.25), t = sm(0, .56, y); let c = mix([.16, .27, .52], [.95, .55, .3], t ** 1.7);
  c = mix(c, [2.6, 1.35, .55], Math.exp(-d * 3.2) * .75); const n = fbm(x * 2.1 + 1, y * 7.5 + 2, 6), cl = sm(.47, .7, n) * sm(.5, .12, Math.abs(y - .2)); c = mix(c, mix([1.5, .78, .5], [.42, .38, .5], sm(.5, .74, n)), cl * .8);
  return c.map((v, i) => v + [60, 38, 18][i] * sm(.032, .024, d) + [2.4, 1.2, .4][i] * Math.exp(-d * 13));
}
function land(x, y) {
  let c = sky(x, y); const haze = [[.62, .42, .4], [.34, .25, .29], [.05, .055, .06]], body = [[.2, .19, .28], [.075, .09, .12], [.014, .022, .016]], hz = [.72, .42, .1];
  for (let k = 0; k < 3; k++) { const tree = k === 2 ? .012 * Math.abs(((x * 95 + 3 * ns(x * 30, 2)) % 1) - .5) * (1 + ns(x * 95 | 0, 9)) : 0; if (y > ridge(x, k) + tree) { const tex = fbm(x * (14 + k * 22), y * (26 + k * 26), 5), lit = Math.max(0, fbm(x * 9 + .3, y * 18, 4) - fbm(x * 9, y * 18, 4)) * [2.2, 1.5, .25][k] * Math.exp(-Math.abs(x - SUN[0]) * 1.6); c = mix(body[k].map((v, i) => v * (.45 + 1.25 * tex) + lit * [.5, .26, .12][i]), haze[k], hz[k] * (.75 + .25 * sm(ridge(x, k), HZ, y))); } } return c;
}
function scene(px, py) {
  const x = px / H, y = py / H;
  if (chart) { const c = Math.floor(px / 200), r = Math.floor(py / 200); return CHART[r * 6 + c].map(v => v); }
  if (y < HZ) return land(x, y);
  const d = (y - HZ) / (1 - HZ), shore = .9 - .16 * fbm(x * 2 + 4, 3, 5) + .12 * sm(.5, 1.5, x);
  if (y > shore) { const s = fbm(x * 42, y * 60, 5), g = fbm(x * 9 + 2, y * 13, 4), st = sm(.62, .68, fbm(x * 24, y * 34, 3)), rim = sm(shore + .02, shore, y); return mix(mix([.018, .02, .015], [.075, .062, .04], s * g * 2.2), [.16, .13, .11], st * (.3 + .7 * s)).map((v, i) => v + rim * [.09, .055, .035][i]); }
  const amp = .004 + .045 * d, wv = fbm(x * (7 + 3 / (d + .08)), 2 / (d + .035), 4) - .47, r = land(x + wv * amp * 1.6, Math.max(.01, HZ - (y - HZ) * .93 + wv * amp * 2.3)), glint = sm(.45, .8, fbm(x * 15, 3.2 / (d + .09), 3)) * sm(0, .06, d) * Math.exp(-Math.abs(x - SUN[0]) * (8 - 3 * d));
  return mix(r.map(v => Math.min(v, 9) * .62), [.02, .045, .06], .2 + .3 * d).map((v, i) => v + glint * [3.2, 1.7, .7][i]);
}
// 検証用チャート: 標準的な24色(線形sRGB)
export const CHART = ['735244', 'c29682', '627a9d', '576c43', '8580b1', '67bdaa', 'd67e2c', '505ba6', 'c15a63', '5e3c6c', '9dbc40', 'e0a32e', '383d96', '469449', 'af363c', 'e7c71f', 'bb5695', '0885a1', 'f3f3f2', 'c8c8c8', 'a0a0a0', '7a7a79', '555555', '343434'].map(h => [0, 2, 4].map(i => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }));
if (process.argv[2] === 'welcome') { // 初期画面の絵: センサーの色配列が写真になっていく
  const w = 2000, h = 1250, b = Buffer.alloc(54 + w * h * 3), tone = v => { v = Math.max(0, v) * .62; const q = v ** 1.35; return 255 * (1.06 * q / (q + .42)) ** (1 / 2.2); };
  b.write('BM'); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(-h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, s = u < .14 ? 40 : u < .28 ? 20 : u < .42 ? 10 : u < .54 ? 5 : 0, X = s ? (Math.floor(x / s) + .5) * s : x, Y = s ? (Math.floor(y / s) + .5) * s : y, k = H / h * .97, c = scene(X * k, Y * k).map(tone);
    if (s) { const ch = (Math.floor(x / s) & 1) + (Math.floor(y / s) & 1); for (let i = 0; i < 3; i++) c[i] = i === ch ? Math.min(255, c[i] * 1.25 + 10) : c[i] * .12; }
    const o = 54 + (y * w + x) * 3; for (let i = 0; i < 3; i++) b[o + i] = Math.min(255, Math.max(0, c[2 - i]));
  }
  fs.writeFileSync(process.argv[3], b); process.exit();
}
const EXPO = chart ? .8 : .13, neutral = mv(XYZ2CAM, mv(S2X, [1, 1, 1])), raw = new Uint16Array(W * H), TW = 324, TH = Math.round(TW * H / W), thumb = new Uint8Array(TW * TH * 3);
const enc = v => { v = Math.min(1, Math.max(0, v)); return (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055) * 255; };
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const cam = mv(XYZ2CAM, mv(S2X, scene(x, y)))[(y & 1) + (x & 1)] * EXPO; // RGGB
  const e = Math.max(0, cam) * 42000, noisy = chart ? e : Math.max(0, e + gauss() * Math.sqrt(e + 60)); raw[y * W + x] = Math.min(WHITE, Math.round(BLACK + noisy / 42000 * (WHITE - BLACK)));
}
for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) { const c = scene((x + .5) * W / TW, (y + .5) * H / TH); for (let k = 0; k < 3; k++) { const v = c[k] * (chart ? 1 : .3); thumb[(y * TW + x) * 3 + k] = enc(chart ? v : v / (1 + v) * 1.15); } }
// --- DNG ---
const u16 = a => Buffer.from(Uint16Array.from(a).buffer), u32 = a => Buffer.from(Uint32Array.from(a).buffer), i32 = a => Buffer.from(Int32Array.from(a).buffer), str = s => Buffer.from(s + '\0'), R = (a, d = 10000) => a.flatMap(v => [Math.round(v * d), d]);
const S = v => [3, [].concat(v).length, u16([].concat(v))], L = v => [4, [].concat(v).length, u32([].concat(v))], B = v => [1, v.length, Buffer.from(v)], T = s => [2, str(s).length, str(s)], Q = v => [5, v.length, u32(R(v))], SR = v => [10, v.length, i32(R(v))];
const build = (tags, at) => { let ext = at + 6 + tags.length * 12; const h = Buffer.alloc(6 + tags.length * 12), tail = []; h.writeUInt16LE(tags.length, 0); tags.sort((a, b) => a[0] - b[0]).forEach(([t, [ty, n, b]], i) => { const o = 2 + i * 12; h.writeUInt16LE(t, o); h.writeUInt16LE(ty, o + 2); h.writeUInt32LE(n, o + 4); if (b.length <= 4) b.copy(h, o + 8); else { h.writeUInt32LE(ext, o + 8); const q = b.length % 2 ? Buffer.concat([b, Buffer.alloc(1)]) : b; tail.push(q); ext += q.length; } }); return Buffer.concat([h, ...tail]); };
const ifd0 = (sub, ex, off) => [[254, L(1)], [256, L(TW)], [257, L(TH)], [258, S([8, 8, 8])], [259, S(1)], [262, S(2)], [271, T('Genzoya')], [272, T(chart ? 'Test Chart' : 'Virtual Camera')], [273, L(off)], [274, S(1)], [277, S(3)], [278, L(TH)], [279, L(thumb.length)], [284, S(1)], [330, L(sub)], [34665, L(ex)], [306, T('2026:10:24 16:41:08')], [50706, B([1, 4, 0, 0])], [50707, B([1, 1, 0, 0])], [50708, T('Genzoya Virtual Camera')], [50721, SR(XYZ2CAM)], [50728, Q(neutral)], [50778, S(21)]];
const subT = off => [[254, L(0)], [256, L(W)], [257, L(H)], [258, S(16)], [259, S(1)], [262, S(32803)], [273, L(off)], [277, S(1)], [278, L(H)], [279, L(raw.byteLength)], [284, S(1)], [33421, S([2, 2])], [33422, B([0, 1, 1, 2])], [50714, S(BLACK)], [50717, S(WHITE)]];
const exT = [[33434, Q([.008])], [33437, Q([8])], [34855, S(100)], [36867, T('2026:10:24 16:41:08')], [37386, Q([24])]];
const p1 = 8 + build(ifd0(0, 0, 0), 8).length, p2 = p1 + build(subT(0), p1).length, p3 = p2 + build(exT, p2).length, p4 = p3 + thumb.length + (thumb.length & 1), hd = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
fs.writeFileSync(out, Buffer.concat([hd, build(ifd0(p1, p2, p3), 8), build(subT(p4), p1), build(exT, p2), Buffer.from(thumb), Buffer.alloc(thumb.length & 1), Buffer.from(raw.buffer)]));
console.log(String(out), W, H, 'neutral', neutral.map(v => v.toFixed(4)).join(' '));
