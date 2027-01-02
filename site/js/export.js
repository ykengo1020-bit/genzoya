import { outputSize } from './engine.js';

function exif(meta) {
  const enc = new TextEncoder(), d = meta?.date, pad = n => String(n).padStart(2, '0');
  const ascii = s => { const b = enc.encode(s.replace(/[^\x20-\x7e]/g, '?') + '\0'); return [2, b.length, b]; };
  const rat = v => { const b = new Uint8Array(8), dv = new DataView(b.buffer); v < 1 ? (dv.setUint32(0, 1e4, true), dv.setUint32(4, Math.round(1e4 / v), true)) : (dv.setUint32(0, Math.round(v * 100), true), dv.setUint32(4, 100, true)); return [5, 1, b]; };
  const short = v => [3, 1, new Uint8Array([v & 255, v >> 8 & 255])], long = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return [4, 1, b]; };
  const dt = d && `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const ifd = (tags, at) => { // at はこのIFDのTIFF先頭からの位置
    tags = tags.filter(Boolean); let ext = at + 2 + tags.length * 12 + 4; const head = new Uint8Array(ext - at), dv = new DataView(head.buffer), tail = [];
    dv.setUint16(0, tags.length, true);
    tags.forEach(([tag, [type, n, b]], i) => { const o = 2 + i * 12; dv.setUint16(o, tag, true); dv.setUint16(o + 2, type, true); dv.setUint32(o + 4, n, true); if (b.length <= 4) head.set(b, o + 8); else { dv.setUint32(o + 8, ext, true); const q = b.length % 2 ? Uint8Array.of(...b, 0) : b; tail.push(q); ext += q.length; } });
    return { bytes: [head, ...tail], end: ext };
  };
  const main = ptr => [meta?.make && [0x10f, ascii(meta.make)], meta?.model && [0x110, ascii(meta.model)], [0x131, ascii('Genzoya')], dt && [0x132, ascii(dt)], [0x8769, long(ptr)]];
  const ptr = ifd(main(0), 8).end, a = ifd(main(ptr), 8);
  const b = ifd([meta?.shutter && [0x829a, rat(meta.shutter)], meta?.aperture && [0x829d, rat(meta.aperture)], meta?.iso && [0x8827, short(Math.min(65535, meta.iso))], dt && [0x9003, ascii(dt)], meta?.focal && [0x920a, rat(meta.focal)], [0xa001, short(1)], meta?.lens && [0xa434, ascii(meta.lens)]], ptr);
  const body = [Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0), ...a.bytes, ...b.bytes], len = body.reduce((s, x) => s + x.length, 2);
  return [Uint8Array.of(0xff, 0xe1, len >> 8, len & 255), ...body];
}
function tiffHead(w, h) {
  const n = 11, off = 8 + 2 + n * 12 + 4, b = new Uint8Array(off + 6 + 16), d = new DataView(b.buffer); b.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]); d.setUint16(8, n, true);
  const data = b.length; [[256, 4, 1, w], [257, 4, 1, h], [258, 3, 3, off], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, data], [277, 3, 1, 3], [278, 4, 1, h], [279, 4, 1, w * h * 6], [282, 5, 1, off + 6], [283, 5, 1, off + 14]]
    .forEach(([t, ty, c, v], i) => { const o = 10 + i * 12; d.setUint16(o, t, true); d.setUint16(o + 2, ty, true); d.setUint32(o + 4, c, true); d.setUint32(o + 8, v, true); });
  [16, 16, 16].forEach((v, i) => d.setUint16(off + i * 2, v, true)); [300, 1, 300, 1].forEach((v, i) => i < 4 && d.setUint32(off + 6 + i * 4, v, true)); return b;
}
/** @param o {format:'jpeg'|'png'|'tiff', quality:0-100, longEdge:number|null} */
export async function exportPhoto(engine, photo, edit, o, onProgress = () => {}) {
  let [w, h] = outputSize(photo, edit); const k = o.longEdge ? Math.min(1, o.longEdge / Math.max(w, h)) : 1; w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
  const base = photo.name.replace(/\.[^.]+$/, '');
  if (o.format === 'tiff') {
    const px = new Uint16Array(w * h * 3);
    await engine.tiles(photo, edit, w, h, true, (d, W, P, x, y, tw, th, p) => { for (let j = 0; j < th; j++) for (let i = 0, a = ((j + P) * W + P) * 4, q = ((y + j) * w + x) * 3; i < tw; i++, a += 4, q += 3) for (let c = 0; c < 3; c++) px[q + c] = Math.min(1, d[a + c] * d[a + 3] + 1 - d[a + 3]) * 65535 + .5; onProgress(p); });
    return { blob: new Blob([tiffHead(w, h), px], { type: 'image/tiff' }), name: base + '.tif', w, h };
  }
  const cv = new OffscreenCanvas(w, h), c = cv.getContext('2d');
  await engine.tiles(photo, edit, w, h, false, (d, W, P, x, y, tw, th, p) => { c.putImageData(new ImageData(d, W, W), x - P, y - P, P, P, tw, th); onProgress(p); });
  if (o.format !== 'png') { c.globalCompositeOperation = 'destination-over'; c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); } // 透明な所は白にする
  let blob = await cv.convertToBlob({ type: o.format === 'png' ? 'image/png' : 'image/jpeg', quality: (o.quality ?? 92) / 100 });
  if (o.format !== 'png') blob = new Blob([blob.slice(0, 2), ...exif(photo.meta), blob.slice(2)], { type: 'image/jpeg' });
  return { blob, name: base + (o.format === 'png' ? '.png' : '.jpg'), w, h };
}
export function download({ blob, name }) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
