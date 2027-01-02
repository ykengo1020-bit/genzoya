import { FIT } from './params.js';
import { bounds, outline } from './mask.js';
// レイヤーの大きさと、文字・図形・写真を画像にする処理。大きさの単位は「写真の長辺=1」
const FAMILY = {
  gothic: '"Hiragino Sans","BIZ UDPGothic","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif', mincho: '"Hiragino Mincho ProN","BIZ UDPMincho","Yu Mincho","Noto Serif CJK JP","Noto Serif JP",serif',
  round: '"Hiragino Maru Gothic ProN","HGMaruGothicMPRO","HG丸ゴシックM-PRO","Arial Rounded MT Bold","BIZ UDPGothic",sans-serif', pop: '"Impact","Haettenschweiler","HGSoeiKakugothicUB","HG創英角ゴシックUB","Hiragino Sans","Yu Gothic",sans-serif',
  serif: '"Georgia","Times New Roman",serif', script: '"Segoe Script","Bradley Hand","Snell Roundhand","HGKyokashotai","UD Digi Kyokasho N-R","Yu Mincho",cursive', mono: '"Consolas","Menlo","BIZ UDGothic",monospace',
};
const font = (l, px) => `${l.italic ? 'italic ' : ''}${l.bold ? 700 : 400} ${px}px ${l.fontName ? `"${l.fontName}",` : ''}${FAMILY[l.font]}`;
/** 重ねた写真の形。輪郭の48点(-.5〜.5)、中身のある範囲、透明な所があるか。なじませる計算に使う */
export function shapeOf(a) {
  if (a.shape) return a.shape; const k = Math.min(1, 192 / Math.max(a.w, a.h)), w = Math.max(2, Math.round(a.w * k)), h = Math.max(2, Math.round(a.h * k)), g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }); g.drawImage(a.bitmap, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h); let n = 0; for (let i = 0; i < m.length; i++) { m[i] = d[i * 4 + 3]; if (m[i] > 250) n++; } const solid = n > m.length * .995, box = bounds(m, w, h) ?? { x: 0, y: 0, w: 1, h: 1 };
  const len = p => p.reduce((s, q, i) => s + Math.hypot(q[0] - p[(i + 1) % p.length][0], q[1] - p[(i + 1) % p.length][1]), 0), path = (solid ? [] : outline(m, w, h)).sort((a, b) => len(b) - len(a))[0] ?? [[0, 0], [1, 0], [1, 1], [0, 1]], L = len(path), pts = []; let i = 0, at = 0;
  for (let j = 0; j < 48; j++) { const t = (j + .5) / 48 * L; for (;;) { const A = path[i % path.length], B = path[(i + 1) % path.length], s = Math.hypot(A[0] - B[0], A[1] - B[1]); if (at + s >= t || i > path.length * 2) { const f = s ? (t - at) / s : 0; pts.push(A[0] + (B[0] - A[0]) * f - .5, A[1] + (B[1] - A[1]) * f - .5); break; } at += s; i++; } }
  return a.shape = { solid, box, pts };
}
let M; const meter = () => M ??= new OffscreenCanvas(8, 8).getContext('2d'), sizes = new Map();
const chars = s => typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter('ja').segment(s)].map(x => x.segment) : [...s];

/** レイヤーの横と縦(長辺=1)。塗りつぶしは写真全体なので null */
export function layerSize(l) {
  if (l.type === 'fill') return null; if (l.type !== 'text') return [l.w, l.h];
  const k = [l.text, l.font, l.fontName, l.bold, l.italic, l.vertical, l.leading, l.spacing].join('\0'); let r = sizes.get(k);
  if (!r) {
    const rows = l.text.split('\n'), g = meter(); g.font = font(l, 200);
    const long = l.vertical ? Math.max(1, ...rows.map(s => chars(s).length)) * (1 + l.spacing) : Math.max(.3, ...rows.map(s => g.measureText(s).width / 200 + chars(s).length * l.spacing)), cross = rows.length * l.leading;
    r = l.vertical ? [cross, long] : [long, cross]; if (sizes.size > 300) sizes.clear(); sizes.set(k, r);
  }
  return [r[0] * l.size, r[1] * l.size];
}
const unit = l => l.type === 'text' ? l.size * .25 : Math.min(.03, Math.max(l.w, l.h) * .12);
const strokeW = l => l.stroke / 100 * unit(l) * (l.type === 'text' ? .5 : 1.2);
const padOf = l => (l.type === 'text' ? l.size * .35 : 0) + (l.stroke || (l.type === 'shape' && !l.filled) ? strokeW(l) + .002 : 0) + (l.shadow ? unit(l) * 2.2 : 0);
/** 画像にした内容が同じかを見分ける鍵(位置や濃さは含めない) */
export const rasterKey = l => JSON.stringify(Object.entries(l).filter(([k]) => !['id', 'name', 'on', 'under', 'opacity', 'blend', 'x', 'y', 'rot', 'mask', 'maskInvert', 'maskFeather', 'flip', ...FIT.map(q => q.key)].includes(k)));

/** 1枚のレイヤーを画像にする。scale は長辺あたりの画素数。戻り値の pad は、影や縁取りのために四方へ足した幅(長辺=1) */
export function rasterize(l, scale, max, asset) {
  const [w, h] = layerSize(l), pad = padOf(l); scale = Math.min(scale, max / Math.max(w + 2 * pad, h + 2 * pad)); if (l.type === 'image' && !l.stroke && !l.shadow) scale = Math.min(scale, Math.max(asset.w / l.w, asset.h / l.h));
  const W = Math.max(1, Math.round((w + 2 * pad) * scale)), H = Math.max(1, Math.round((h + 2 * pad) * scale)), sheet = () => { const g = new OffscreenCanvas(W, H).getContext('2d'); g.imageSmoothingQuality = 'high'; return g; };
  const out = sheet(), body = l.stroke || l.shadow ? sheet() : out, px = v => v * scale, place = g => g.setTransform(W / (w + 2 * pad), 0, 0, H / (h + 2 * pad), W / 2, H / 2);
  const paint = (g, outline) => { place(g); ({ image: drawImage, text: drawText, shape: drawShape })[l.type](g, l, w, h, asset, outline); g.setTransform(1, 0, 0, 1, 0, 0); };
  paint(body, 0);
  if (body !== out) {
    let edge = null, sw = strokeW(l); const open = l.type === 'shape' && (!l.filled || l.shape === 'line' || l.shape === 'arrow');
    if (l.stroke && !open) {
      edge = sheet();
      if (l.type === 'image') { // 切り抜いた写真の形に沿って縁をつける
        for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; edge.drawImage(body.canvas, Math.cos(a) * px(sw), Math.sin(a) * px(sw)); } edge.globalCompositeOperation = 'source-in'; edge.fillStyle = l.strokeColor; edge.fillRect(0, 0, W, H);
      } else paint(edge, sw);
    }
    const u = unit(l), cast = c => { if (l.shadow) { out.shadowColor = l.shadowColor + Math.round(Math.min(1, l.shadow / 70) * 255).toString(16).padStart(2, '0'); out.shadowBlur = px(u * (.25 + l.shadow / 100 * .9)); out.shadowOffsetX = px(u * .3); out.shadowOffsetY = px(u * .45); } out.drawImage(c, 0, 0); out.shadowColor = '#0000'; };
    if (edge) { cast(edge.canvas); out.drawImage(body.canvas, 0, 0); } else cast(body.canvas);
  }
  return { canvas: out.canvas, pad };
}
function drawImage(g, l, w, h, a) { g.drawImage(a.bitmap, -w / 2, -h / 2, w, h); }
function drawShape(g, l, w, h, _, outline) {
  const x = -w / 2, y = -h / 2, m = Math.min(w, h), p = new Path2D(), line = l.shape === 'line' || l.shape === 'arrow'; g.lineJoin = 'round'; g.lineCap = 'round';
  if (l.shape === 'rect') p.roundRect(x, y, w, h, l.radius / 100 * m / 2);
  else if (l.shape === 'ellipse') p.ellipse(0, 0, w / 2, h / 2, 0, 0, 7);
  else if (l.shape === 'triangle') { p.moveTo(0, y); p.lineTo(-x, -y); p.lineTo(x, -y); p.closePath(); }
  else if (l.shape === 'star') { for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5 - Math.PI / 2, r = i % 2 ? .4 : 1; p.lineTo(Math.cos(a) * r * w / 2 / .951, (Math.sin(a) * r + .0955) * h / 1.809); } p.closePath(); }
  else if (l.shape === 'bubble') { const b = h * .8, r = Math.min(w, b) * Math.max(.08, l.radius / 100) / 2; p.moveTo(x + r, y); p.lineTo(-x - r, y); p.arcTo(-x, y, -x, y + r, r); p.lineTo(-x, y + b - r); p.arcTo(-x, y + b, -x - r, y + b, r); p.lineTo(x + w * .42, y + b); p.lineTo(x + w * .22, y + h); p.lineTo(x + w * .24, y + b); p.lineTo(x + r, y + b); p.arcTo(x, y + b, x, y + b - r, r); p.lineTo(x, y + r); p.arcTo(x, y, x + r, y, r); p.closePath(); }
  else if (l.shape === 'line') p.roundRect(x, y, w, h, m / 2);
  else { const hd = Math.min(w * .6, h), t = h * .16; p.moveTo(x, -t); p.lineTo(-x - hd, -t); p.lineTo(-x - hd, y); p.lineTo(-x, 0); p.lineTo(-x - hd, -y); p.lineTo(-x - hd, t); p.lineTo(x, t); p.closePath(); }
  if (outline) { g.strokeStyle = l.strokeColor; g.lineWidth = outline * 2; g.stroke(p); return; }
  if (l.filled || line) { g.fillStyle = l.color; g.fill(p); } else { g.strokeStyle = l.color; g.lineWidth = Math.max(.002, strokeW(l)); g.stroke(p); }
}
const TURN = /^[ー〜~…‥―—–\-()()「」『』【】〔〕\[\]{}<>〈〉《》=::;;→←]$/, UP = /^[、。,.]$/, SMALL = /^[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ]$/;
function drawText(g, l, w, h, _, outline) {
  // 小さな単位のままだと文字がつぶれるので、100倍の大きさで置いて縮める
  const K = 100 / l.size, s = 100, lead = l.leading * s, rows = l.text.split('\n'); g.scale(1 / K, 1 / K); g.font = font(l, s); g.textBaseline = 'middle'; g.lineJoin = 'round';
  if (outline) { g.strokeStyle = l.strokeColor; g.lineWidth = outline * 2 * K; } else g.fillStyle = l.color; const put = (t, x, y) => outline ? g.strokeText(t, x, y) : g.fillText(t, x, y), W = w * K, H = h * K;
  if (l.vertical) {
    g.textAlign = 'center'; const step = s * (1 + l.spacing);
    rows.forEach((r, i) => { const cs = chars(r), x = W / 2 - (i + .5) * lead, y0 = l.align === 'center' ? -cs.length * step / 2 : l.align === 'right' ? H / 2 - cs.length * step : -H / 2; cs.forEach((c, j) => { const y = y0 + (j + .5) * step; if (TURN.test(c)) { g.save(); g.translate(x, y); g.rotate(Math.PI / 2); put(c, 0, 0); g.restore(); } else if (UP.test(c)) put(c, x + s * .58, y - s * .58); else if (SMALL.test(c)) put(c, x + s * .1, y - s * .1); else put(c, x, y); }); }); return;
  }
  g.textAlign = 'left'; const sp = l.spacing * s, native = 'letterSpacing' in g; if (native) g.letterSpacing = sp + 'px';
  rows.forEach((r, i) => { const lw = native ? g.measureText(r).width : g.measureText(r).width + chars(r).length * sp, y = -H / 2 + (i + .5) * lead; let x = l.align === 'left' ? -W / 2 : l.align === 'right' ? W / 2 - lw : -lw / 2; x += sp / 2; if (native || !sp) put(r, x, y); else for (const c of chars(r)) { put(c, x, y); x += g.measureText(c).width + sp; } });
}
/** 枠の上の点(画素)が、レイヤーのどこに当たるか(中心が原点、長辺=1) */
export function toLayer(l, px, py, W, H) { const L = Math.max(W, H), a = l.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), x = (px - l.x * W) / L, y = (py - l.y * H) / L; return [c * x + s * y, -s * x + c * y]; }
