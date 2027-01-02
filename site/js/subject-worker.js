// 写真の中の主役を見分け、選択範囲にする。学習済みモデル(ormbg)をこのブラウザの中で動かすので、写真は外に出ない
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { refine } from './mask.js';
const N = 1024; let ready;
ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
async function model() {
  const r = await fetch(new URL('../vendor/ormbg/model.onnx', import.meta.url)); if (!r.ok) throw new Error('model ' + r.status);
  const total = 44315205, buf = new Uint8Array(total), rd = r.body.getReader(); let n = 0; for (;;) { const { done, value } = await rd.read(); if (done) break; if (n + value.length > total) throw new Error('model size'); buf.set(value, n); n += value.length; postMessage({ progress: n / total }); } if (n !== total) throw new Error('model size');
  postMessage({ progress: 1 }); return ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}
onmessage = async ({ data: { px, guide, w, h, toBox } }) => {
  try {
    const s = await (ready ??= model().catch(e => { ready = null; throw e; })), x = new Float32Array(3 * N * N); for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) x[c * N * N + i] = px[i * 4 + c] / 255;
    const out = (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, N, N]) }))[s.outputNames[0]].data; let lo = 1e9, hi = -1e9; for (let i = 0; i < N * N; i++) { const v = out[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    // 元画像の各点が、モデルに見せた四角のどこに当たるか(toBox: 1次変換)を調べて写す
    const a = new Uint8Array(w * h), [x0, xs, xt, y0, ys, yt] = toBox, k = 255 / Math.max(hi - lo, .3);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const u = (i + .5) / w, v = (j + .5) / h, X = (x0 + xs * u + xt * v) * N - .5, Y = (y0 + ys * u + yt * v) * N - .5; if (X < -.5 || Y < -.5 || X > N - .5 || Y > N - .5) continue; const p = Math.min(N - 2, Math.max(0, X | 0)), q = Math.min(N - 2, Math.max(0, Y | 0)), b = Math.min(1, Math.max(0, X - p)), c = Math.min(1, Math.max(0, Y - q)), m = q * N + p; a[j * w + i] = Math.max(0, ((out[m] * (1 - b) + out[m + 1] * b) * (1 - c) + (out[m + N] * (1 - b) + out[m + N + 1] * b) * c - Math.min(lo, .02)) * k) + .5; }
    const g = new Float32Array(w * h); for (let i = 0; i < g.length; i++) g[i] = (guide[i * 4] * .3 + guide[i * 4 + 1] * .59 + guide[i * 4 + 2] * .11) / 255;
    const m = refine(a, g, w, h, Math.max(2, Math.round(Math.max(w, h) / 340))); postMessage({ mask: m, range: [lo, hi] }, [m.buffer]);
  } catch (e) { postMessage({ error: e.message || String(e) }); }
};
