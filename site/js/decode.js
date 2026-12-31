import LibRaw from '../vendor/libraw/index.js';
import { makeProfile, invTone, toLinear } from './color.js';

export const RAW_EXT = 'arw,cr2,cr3,crw,nef,nrw,raf,dng,orf,ori,rw2,rwl,pef,srw,srf,sr2,3fr,fff,iiq,mrw,x3f,erf,kdc,dcr,mef,mos,raw,gpr'.split(',');
export const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp', 'avif'];
export const extOf = n => n.split('.').pop().toLowerCase();
export const isRaw = n => RAW_EXT.includes(extOf(n));
export const isPhoto = n => isRaw(n) || IMG_EXT.includes(extOf(n));

async function withRaw(bytes, settings, fn) {
  const raw = new LibRaw();
  // ワーカー自体が落ちた場合に待ち続けないようにする
  const died = new Promise((_, no) => { raw.worker.onerror = e => no(new Error(e.message || 'デコーダーが停止しました')); });
  try { return await Promise.race([died, (async () => { await raw.open(bytes, settings); return fn(raw); })()]); }
  finally { raw.dispose(); }
}
function convert(msg, transfer) {
  return new Promise((ok, no) => {
    const w = new Worker(new URL('./convert-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = e => { w.terminate(); ok(e.data); }; w.onerror = e => { w.terminate(); no(new Error(e.message || '画像の変換に失敗しました')); };
    w.postMessage(msg, transfer);
  });
}
const clean = s => typeof s === 'string' ? s.replace(/\0/g, '').trim() : '';
const ok = v => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e6;
export function readMeta(m) {
  const make = clean(m.camera_make), model = clean(m.camera_model), t = m.timestamp;
  return {
    make, model, camera: model.toLowerCase().startsWith(make.toLowerCase()) ? model : [make, model].filter(Boolean).join(' '),
    lens: clean(m.lens?.Lens) || clean(m.lens?.makernotes?.Lens), iso: ok(m.iso_speed) ? Math.round(m.iso_speed) : null, shutter: ok(m.shutter) ? m.shutter : null,
    aperture: ok(m.aperture) ? +m.aperture.toFixed(1) : null, focal: ok(m.focal_len) ? Math.round(m.focal_len) : null, date: t instanceof Date && t.getTime() > 0 ? t : null,
  };
}
/** 一覧用: 埋め込みプレビューと撮影情報だけを読む */
export async function readThumb(file) {
  if (!isRaw(file.name)) return { blob: file, meta: null };
  return withRaw(new Uint8Array(await file.arrayBuffer()), {}, async raw => {
    const meta = readMeta(await raw.metadata(true)); let blob = null;
    try {
      const t = await raw.thumbnailData();
      if (t?.format === 'jpeg') blob = new Blob([t.data], { type: 'image/jpeg' });
      else if (t?.format === 'bitmap' && t.data.length >= t.width * t.height * 3) {
        const c = new OffscreenCanvas(t.width, t.height), d = new ImageData(t.width, t.height);
        for (let i = 0, j = 0; j < d.data.length; i += 3, j += 4) { d.data[j] = t.data[i]; d.data[j + 1] = t.data[i + 1]; d.data[j + 2] = t.data[i + 2]; d.data[j + 3] = 255; }
        c.getContext('2d').putImageData(d, 0, 0); blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      }
    } catch { /* プレビューのないRAWもある */ }
    return { blob, meta };
  });
}
/** カメラ内JPEGの明るさ。初期の露出をカメラの意図に合わせるのに使う */
async function thumbTones(blob) {
  if (!blob) return null;
  try {
    const b = await createImageBitmap(blob, { resizeWidth: 120, resizeHeight: 90 }), c = new OffscreenCanvas(120, 90).getContext('2d'); c.drawImage(b, 0, 0);
    const d = c.getImageData(0, 0, 120, 90).data, Y = []; for (let i = 0; i < d.length; i += 4) Y.push(.2126 * toLinear(d[i] / 255) + .7152 * toLinear(d[i + 1] / 255) + .0722 * toLinear(d[i + 2] / 255));
    Y.sort((a, b) => a - b); return [.25, .5, .75].map(q => Y[Y.length * q | 0]);
  } catch { return null; }
}
const stepFor = (w, h, max) => Math.ceil(Math.max(w, h) / max);

export async function load(photo, engine, onStage) {
  const max = Math.min(engine.maxTex, 12000);
  if (photo.kind !== 'raw') {
    onStage('読み込んでいます');
    const b = await createImageBitmap(photo.file), c = new OffscreenCanvas(b.width, b.height).getContext('2d', { willReadFrequently: true }); c.drawImage(b, 0, 0);
    const d = c.getImageData(0, 0, b.width, b.height), r = await convert({ kind: 'jpeg', px: d.data, w: b.width, h: b.height, step: stepFor(b.width, b.height, max) }, [d.data.buffer]);
    photo.w = b.width; photo.h = b.height; photo.profile = makeProfile(null); photo.baseEV = 0; engine.upload(photo, r.data, r.w, r.h); onStage(null); return;
  }
  const bytes = new Uint8Array(await photo.file.arrayBuffer());
  const run = async half => {
    const { img, meta, max: [m0, m1] } = await withRaw(bytes.slice(), { halfSize: half, useCameraWb: true, useCameraMatrix: 1, outputColor: 8, outputBps: 16, gamm: [1, 1, 0, 0, 0, 0], noAutoBright: true, highlight: 2, userQual: 3 }, async raw => {
      const meta = await raw.metadata(true); const img = await raw.imageData(), post = await raw.metadata(true); return { meta, img, max: [meta.color_data?.maximum, post.color_data?.maximum] };
    });
    if (!img?.data?.length) throw new Error('画像データが空です');
    let { data, width, height, colors } = img;
    if (data instanceof Uint8Array) data = new Uint16Array(data.buffer, data.byteOffset, data.byteLength >> 1);
    if (colors === 1) { const g = data; data = new Uint16Array(g.length * 3); for (let i = 0; i < g.length; i++) data[i * 3] = data[i * 3 + 1] = data[i * 3 + 2] = g[i]; }
    const cd = meta.color_data ?? {}, wb = (cd.cam_mul?.[0] > 0 ? cd.cam_mul : cd.pre_mul)?.slice(0, 3) ?? [1, 1, 1];
    // highlight=2 では最大の係数が1に正規化されるので、緑の飽和点を1.0に戻す
    // LibRawが画像ごとに変える飽和点(maximum)のぶんも打ち消し、明るさを一定に保つ
    const gain = (colors === 1 || !wb.every(x => x > 0) ? 1 : Math.max(...wb) / Math.min(...wb)) * (m0 > 0 && m1 > 0 ? m1 / (m0 - (cd.black || 0)) : 1);
    if (data.byteOffset || data.byteLength !== data.buffer.byteLength) data = data.slice();
    const r = await convert({ kind: 'raw', px: data, w: width, h: height, gain, step: stepFor(width, height, max) }, [data.buffer]);
    return { r, width, height, meta, cd };
  };
  const apply = ({ r, width, height, meta, cd }, half) => {
    if (photo.closed) return;
    if (half) { photo.w = width * 2; photo.h = height * 2; } else { photo.w = width; photo.h = height; }
    photo.meta = readMeta(meta); photo.profile = makeProfile(cd); engine.upload(photo, r.data, r.w, r.h);
    if (half) return;
  };
  const expose = async cd => {
    const t = await thumbTones(photo.thumbBlob), s = engine.scene(photo), b = cd.dng_levels?.baseline_exposure;
    let ev = 0.35 + (Math.abs(b) < 5 ? b : 0);
    if (t) { const e = [s.p25, s.p50, s.p75].map((x, i) => Math.log2(Math.max(1e-4, invTone(t[i])) / x)).sort((a, b) => a - b); ev = Math.min(2.5, Math.max(-1, e[1])); }
    photo.baseEV = ev;
  };
  onStage('RAWを読んでいます');
  const a = await run(true); apply(a, true); await expose(a.cd); onStage('細部まで現像しています');
  try { apply(await run(false), false); photo.full = true; onStage(null); }
  catch (e) { console.warn(e); onStage(null, 'メモリ不足のため、半分の解像度で編集しています'); }
}
