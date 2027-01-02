// 素材置き場: 選択範囲(濃淡の画像)と、重ねる写真。編集の記録には番号だけを書き、中身はこのブラウザのIndexedDBに置く。
// 一度作った素材は書き換えない。直すときは新しい番号で作るので、取り消しや履歴は番号を戻すだけで済む。
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, '0')).join('');
const pipe = async (data, S, kind) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new S(kind))).arrayBuffer());
const KEEP = 10; // 展開したまま持っておく選択範囲の数

/** 編集の中で使っている素材の番号 */
export const usedAssets = e => [...new Set([e.sel, e.cut?.mask, ...(e.masks ?? []).map(m => m.area), ...(e.layers ?? []).flatMap(l => [l.src, l.mask])].filter(Boolean))];

export class Store {
  constructor(onReady = () => {}) { this.m = new Map(); this.onReady = onReady; this.db = this.#open(); }
  #open() { return new Promise(ok => { try { const q = indexedDB.open('genzoya', 1); q.onupgradeneeded = () => q.result.createObjectStore('assets'); q.onsuccess = () => ok(q.result); q.onerror = q.onblocked = () => ok(null); } catch { ok(null); } }); }
  async #tx(mode, f) { const db = await this.db; if (!db) return null; return new Promise((ok, no) => { const t = db.transaction('assets', mode), q = f(t.objectStore('assets')); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error); }); }
  #save(a) { return this.#tx('readwrite', s => s.put({ kind: a.kind, w: a.w, h: a.h, blob: a.blob, t: Date.now() }, a.id)).catch(e => { console.warn(e); this.onFull?.(); }); }
  #touch(a) { this.m.delete(a.id); this.m.set(a.id, a); let n = 0; for (const x of [...this.m.values()].reverse()) if (x.kind === 'mask' && x.data && x.blob && ++n > KEEP) x.data = null; return a; }

  /** 選択範囲を登録する。data は元画像を縮小した大きさの0〜255 */
  addMask(data, w, h) {
    const a = this.#touch({ id: newId(), kind: 'mask', w, h, data });
    a.saving = pipe(data, CompressionStream, 'deflate-raw').then(z => { a.blob = new Blob([z]); return this.#save(a); }); return a.id;
  }
  /** 重ねる写真を登録する */
  async addImage(blob, max = 4096) {
    let b = await createImageBitmap(blob), type = blob.type; const k = Math.min(1, max / Math.max(b.width, b.height));
    if (k < 1) { const c = new OffscreenCanvas(Math.round(b.width * k), Math.round(b.height * k)), g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(b, 0, 0, c.width, c.height); blob = await c.convertToBlob(/png|webp|avif|gif/.test(type) ? { type: 'image/png' } : { type: 'image/jpeg', quality: .95 }); b = await createImageBitmap(c); }
    const a = { id: newId(), kind: 'image', w: b.width, h: b.height, bitmap: b, blob }; this.m.set(a.id, a); a.saving = this.#save(a); return a.id;
  }
  /** すぐ使える素材を返す。まだなら裏で読み込み、null を返す */
  get(id) {
    const a = this.m.get(id); if (a && (a.data || a.bitmap)) return a.kind === 'mask' ? this.#touch(a) : a;
    if (!a?.missing) this.load(id).then(x => x && this.onReady(id)); return null;
  }
  load(id) {
    let a = this.m.get(id); if (a?.data || a?.bitmap) return Promise.resolve(a); if (a?.loading) return a.loading; if (!a) this.m.set(id, a = { id });
    return a.loading = (async () => {
      try {
        if (!a.blob) { const r = await this.#tx('readonly', s => s.get(id)); if (!r) { a.missing = true; return null; } Object.assign(a, { kind: r.kind, w: r.w, h: r.h, blob: r.blob }); }
        if (a.kind === 'mask') { a.data = await pipe(a.blob, DecompressionStream, 'deflate-raw'); this.#touch(a); } else a.bitmap = await createImageBitmap(a.blob); return a;
      } catch (e) { console.warn('asset', id, e); a.missing = true; return null; } finally { a.loading = null; }
    })();
  }
  size(id) { const a = this.m.get(id); return a?.w ? [a.w, a.h] : null; }
  /** 編集に必要な素材がそろうまで待つ。見つからない素材があれば、その数を返す */
  async ready(e) { const r = await Promise.all(usedAssets(e).map(id => this.load(id))); return r.filter(x => !x).length; }
  /** どの写真の編集にも残っていない、1日以上前の素材を片づける */
  async sweep(used) { try { const keep = new Set(used), old = Date.now() - 864e5; await this.#tx('readwrite', s => { const q = s.openCursor(); q.onsuccess = () => { const c = q.result; if (!c) return; if (!keep.has(c.key) && c.value.t < old && !this.m.has(c.key)) c.delete(); c.continue(); }; }); } catch (e) { console.warn(e); } }
}
