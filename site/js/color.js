// 行列は行優先の9要素配列
export const mul = (a, b) => { const o = Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]; return o; };
export const apply = (m, v) => [0, 3, 6].map(i => m[i] * v[0] + m[i + 1] * v[1] + m[i + 2] * v[2]);
export const diag = v => [v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]];
export function inv(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C;
  if (Math.abs(D) < 1e-12) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(x => x / D);
}
export const SRGB_XYZ = [0.4123908, 0.3575843, 0.1804808, 0.2126390, 0.7151687, 0.0721923, 0.0193308, 0.1191948, 0.9505322];
const REC_XYZ = [0.6369580, 0.1446169, 0.1688810, 0.2627002, 0.6779981, 0.0593017, 0, 0.0280727, 1.0609851];
export const SRGB_REC = mul(inv(REC_XYZ), SRGB_XYZ);
export const REC_SRGB = inv(SRGB_REC);
export const LUMA = [0.2627, 0.678, 0.0593];

// 色温度は黒体軌跡(Krystekの近似)、色かぶりは軌跡からの垂直距離で表す
const planck = T => [
  (0.860117757 + 1.54118254e-4 * T + 1.28641212e-7 * T * T) / (1 + 8.42420235e-4 * T + 7.08145163e-7 * T * T),
  (0.317398726 + 4.22806245e-5 * T + 4.20481691e-8 * T * T) / (1 - 2.89741816e-5 * T + 1.61456053e-7 * T * T)];
const normal = T => { const a = planck(T * 0.999), b = planck(T * 1.001), x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y); const n = [-y / l, x / l]; return n[1] < 0 ? [-n[0], -n[1]] : n; };
export function whiteXYZ(temp, tint) {
  const [u0, v0] = planck(temp), n = normal(temp), d = tint / 3000, u = u0 + n[0] * d, v = v0 + n[1] * d;
  const s = 2 * u - 8 * v + 4, x = 3 * u / s, y = 2 * v / s;
  return [x / y, 1, (1 - x - y) / y];
}
export function tempTint(XYZ) {
  const s = XYZ[0] + 15 * XYZ[1] + 3 * XYZ[2], u = 4 * XYZ[0] / s, v = 6 * XYZ[1] / s;
  const dist = m => { const q = planck(1e6 / m); return (q[0] - u) ** 2 + (q[1] - v) ** 2; };
  let lo = 40, hi = 600;
  for (let i = 0; i < 60; i++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; dist(a) < dist(b) ? hi = b : lo = a; }
  const T = 2e6 / (lo + hi), q = planck(T), n = normal(T);
  return { temp: Math.min(15000, Math.max(2000, Math.round(T / 50) * 50)), tint: Math.min(150, Math.max(-150, Math.round(((u - q[0]) * n[0] + (v - q[1]) * n[1]) * 3000))) };
}
/** カメラ固有の色特性。ホワイトバランスはセンサーの色空間で掛け直す。 */
export function makeProfile(cd) {
  const flat = (m) => m && m.length >= 3 ? [0, 1, 2].flatMap(r => [m[r][0], m[r][1], m[r][2]]) : null;
  let cam = flat(cd?.cam_xyz), rgb = flat(cd?.rgb_cam), as = cd?.cam_mul?.slice(0, 3);
  if (!as || !(as[0] > 0 && as[1] > 0 && as[2] > 0)) as = cd?.pre_mul?.slice(0, 3);
  // DNGなどで cam_xyz が空のときは、LibRawが正規化に使った係数から逆算する
  if (cam && rgb && !cam.some(x => Math.abs(x) > 0.05) && inv(rgb) && cd.pre_mul?.slice(0, 3).every(x => x > 0)) cam = mul(diag(cd.pre_mul.map(x => 1 / x)), mul(inv(rgb), inv(SRGB_XYZ)));
  const ok = cam && rgb && as && as.every(x => x > 0) && inv(cam) && inv(rgb) && cam.some(x => Math.abs(x) > 0.05);
  if (!ok) { // 色特性が不明な画像(JPEGなど)は標準的な色順応で近似
    cam = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
    const w = apply(cam, whiteXYZ(6500, 0));
    as = w.map(x => 1 / x);
    const M = mul(inv(SRGB_XYZ), mul(inv(cam), diag(w))), one = apply(M, [1, 1, 1]);
    rgb = mul(diag(one.map(x => 1 / x)), M);
  }
  const M = mul(SRGB_REC, rgb), Mi = inv(M);
  const fromNeutral = n => tempTint(apply(inv(cam), n));
  const shot = fromNeutral(as.map(x => 1 / x)), shotMul = muls(shot.temp, shot.tint);
  function muls(t, ti) { const n = apply(cam, whiteXYZ(t, ti)).map(x => 1 / Math.max(x, 1e-3)); return n.map(x => x / n[1]); }
  return {
    asShot: shot, exact: !!ok,
    matrix(temp, tint) {
      if (temp === null && tint === null) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const m = muls(temp ?? shot.temp, tint ?? shot.tint);
      return mul(M, mul(diag(m.map((x, i) => x / shotMul[i])), Mi));
    },
    /** 撮影時WBのRec.2020リニア値を無彩色にする色温度 */
    pick(rec) {
      const n = apply(Mi, rec).map((x, i) => Math.max(x, 1e-6) / shotMul[i]);
      return fromNeutral(n);
    },
  };
}

// 基本トーンカーブ(対数ロジスティック)。中間グレーを固定点にする
export const GREY = 0.18;
export function toneCurve(contrast = 0, whites = 0) {
  const c = 1.5 * 2 ** (contrast / 100 * 0.5), w = (2.5 * 2 ** (-whites / 100 * 1.2)) ** c, g = GREY ** c;
  const k = g * w * (1 - GREY) / (GREY * w - g);
  return { c, k, n: w / (w + k) };
}
export function invTone(y) { const { c, k, n } = toneCurve(); const s = Math.min(0.9995, Math.max(0, y) * n); return (k * s / (1 - s)) ** (1 / c); }
export const toLinear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function toHalf(v) {
  f32[0] = v; const x = u32[0], s = x >>> 16 & 0x8000; let e = (x >>> 23 & 255) - 112, m = x & 0x7fffff;
  if (e >= 31) return s | 0x7bff;
  if (e <= 0) { if (e < -10) return s; m |= 0x800000; const sh = 14 - e; return s | (m + (1 << sh - 1) >> sh); }
  return s | (e << 10) + (m + 0x1000 >> 13);
}

/** 点を通る単調な3次補間 */
export function curveLUT(pts, n = 256) {
  const N = pts.length, out = new Float32Array(n), d = [], t = Array(N);
  for (let i = 0; i < N - 1; i++) d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
  t[0] = d[0]; t[N - 1] = d[N - 2];
  for (let i = 1; i < N - 1; i++) t[i] = d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    if (x <= pts[0][0]) { out[i] = pts[0][1]; continue; }
    if (x >= pts[N - 1][0]) { out[i] = pts[N - 1][1]; continue; }
    let j = 0; while (x > pts[j + 1][0]) j++;
    const h = pts[j + 1][0] - pts[j][0], s = (x - pts[j][0]) / h, s2 = s * s, s3 = s2 * s;
    out[i] = Math.min(1, Math.max(0, (2 * s3 - 3 * s2 + 1) * pts[j][1] + (s3 - 2 * s2 + s) * h * t[j] + (3 * s2 - 2 * s3) * pts[j + 1][1] + (s3 - s2) * h * t[j + 1]));
  }
  return out;
}
