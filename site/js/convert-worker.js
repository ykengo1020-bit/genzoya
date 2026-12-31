import { toHalf, toLinear, invTone, SRGB_REC as M } from './color.js';
// 16bitリニアRGB / 8bit sRGB を、GPUに渡せる half float RGBA に変換する
onmessage = ({ data: { kind, px, w, h, gain, step } }) => {
  const W = Math.floor(w / step), H = Math.floor(h / step), out = new Uint16Array(W * H * 4), ONE = 0x3c00, n = step * step;
  if (kind === 'raw') {
    const lut = new Uint16Array(65536); for (let i = 0; i < 65536; i++) lut[i] = toHalf(i / 65535 * gain);
    let o = 0;
    if (step === 1) for (let i = 0; o < out.length; i += 3, o += 4) { out[o] = lut[px[i]]; out[o + 1] = lut[px[i + 1]]; out[o + 2] = lut[px[i + 2]]; out[o + 3] = ONE; }
    else for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < step; j++) for (let i = 0; i < step; i++) { const k = ((y * step + j) * w + x * step + i) * 3; r += px[k]; g += px[k + 1]; b += px[k + 2]; }
      out[o] = lut[r / n | 0]; out[o + 1] = lut[g / n | 0]; out[o + 2] = lut[b / n | 0]; out[o + 3] = ONE;
    }
  } else {
    // 基本カーブの逆をかけておき、無調整なら元の見た目に一致させる
    const N = 8191, inv = new Uint16Array(N + 1), lin = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
    for (let i = 0; i <= N; i++) inv[i] = toHalf(invTone((i / N) ** 2));
    const f = v => inv[Math.sqrt(v < 0 ? 0 : v > 1 ? 1 : v) * N + 0.5 | 0]; let o = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) {
      const k = (y * step * w + x * step) * 4, r = lin[px[k]], g = lin[px[k + 1]], b = lin[px[k + 2]];
      out[o] = f(M[0] * r + M[1] * g + M[2] * b); out[o + 1] = f(M[3] * r + M[4] * g + M[5] * b); out[o + 2] = f(M[6] * r + M[7] * g + M[8] * b); out[o + 3] = ONE;
    }
  }
  postMessage({ data: out, w: W, h: H }, [out.buffer]);
};
