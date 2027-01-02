// Genzoya MCP中継。写真も設定も保存しない。AIからの呼び出しを、開いているブラウザのタブへ渡すだけ。
//   POST /<id>/mcp  … Claude・ChatGPTに貼るURL (MCP Streamable HTTP、ステートレス)
//   GET  /<id>/tab  … ブラウザのタブからのWebSocket (鍵のSHA-256先頭16バイトがidと一致する場合だけ許可)
import { DurableObject } from 'cloudflare:workers';
import { TOOLS, INSTRUCTIONS } from '../../site/js/tools.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS', 'access-control-allow-headers': '*', 'access-control-max-age': '86400' };
const reply = (body, status = 200, h = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...CORS, 'cache-control': 'no-store', ...(body === null ? {} : { 'content-type': 'application/json' }), ...h } });
const err = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export default {
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/([0-9a-f]{32})\/(mcp|tab)\/?$/);
    if (req.method === 'OPTIONS') return reply(null, 204);
    if (!m) return reply({ error: 'Not found' }, 404);
    if (m[2] === 'tab' && req.headers.get('upgrade') !== 'websocket') return reply({ error: 'WebSocket only' }, 426);
    if (m[2] === 'mcp') {
      if (req.method === 'DELETE') return reply(null, 204);
      if (req.method !== 'POST') return reply(err(null, -32000, 'This server answers POST requests only'), 405, { allow: 'POST' });
      if (+(req.headers.get('content-length') ?? 0) > 262144) return reply(err(null, -32600, 'Request too large'), 413);
    }
    return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.waiting = new Map(); this.n = 0; ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); }
  async fetch(req) {
    const [, id, kind] = new URL(req.url).pathname.split('/');
    if (kind === 'tab') return this.tab(req, id);
    const raw = await req.text(); if (raw.length > 262144) return reply(err(null, -32600, 'Request too large'), 413);
    let msg; try { msg = JSON.parse(raw); } catch { return reply(err(null, -32700, 'Parse error'), 400); }
    const list = Array.isArray(msg) ? msg.slice(0, 20) : [msg], out = (await Promise.all(list.map(x => this.rpc(x)))).filter(Boolean);
    if (!out.length) return reply(null, 202);
    return reply(Array.isArray(msg) ? out : out[0]);
  }
  async tab(req, id) {
    const [proto, key = ''] = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map(s => s.trim());
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))), hash = [...d.slice(0, 16)].map(x => x.toString(16).padStart(2, '0')).join('');
    if (proto !== 'genzoya' || hash !== id) return reply({ error: 'Forbidden' }, 403);
    for (const w of this.ctx.getWebSockets()) w.close(4001, 'opened in another tab');
    const [a, b] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(b);
    return new Response(null, { status: 101, webSocket: a, headers: { 'sec-websocket-protocol': 'genzoya' } });
  }
  async rpc(m) {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return m && 'result' in m ? null : err(m?.id, -32600, 'Invalid Request');
    if (m.id === undefined) return null;
    const ok = result => ({ jsonrpc: '2.0', id: m.id, result });
    switch (m.method) {
      case 'initialize': return ok({ protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'genzoya', title: 'Genzoya RAW現像', version: '1.0.0' }, instructions: INSTRUCTIONS });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        const { name, arguments: args = {} } = m.params ?? {};
        if (!TOOLS.some(t => t.name === name)) return err(m.id, -32602, `Unknown tool: ${name}`);
        return ok(await this.ask(name, args));
      }
      default: return err(m.id, -32601, `Method not found: ${m.method}`);
    }
  }
  ask(name, args) {
    const fail = t => ({ content: [{ type: 'text', text: t }], isError: true });
    const ws = this.ctx.getWebSockets().filter(w => w.readyState === 1).at(-1);
    if (!ws) return fail('Genzoya is not open. Ask the person to open the Genzoya page in their browser and switch on the AI connection (AIとつなぐ), then try again.');
    const id = `${Date.now()}-${++this.n}`;
    return new Promise(done => {
      const timer = setTimeout(() => { this.waiting.delete(id); done(fail('The app did not answer in time. Its tab may be asleep; ask the person to bring the Genzoya tab to the front.')); }, ['export_photo', 'select_area'].includes(name) ? 110000 : 55000);
      this.waiting.set(id, r => { clearTimeout(timer); this.waiting.delete(id); done(r); });
      try { ws.send(JSON.stringify({ id, name, args })); } catch { this.waiting.get(id)?.(fail('The connection to the app was lost. Try again.')); }
    });
  }
  webSocketMessage(_, data) { try { const m = JSON.parse(data); this.waiting.get(m.id)?.(m.result); } catch { /* 不正なメッセージは無視 */ } }
  webSocketClose() { if (!this.ctx.getWebSockets().some(w => w.readyState === 1)) for (const f of [...this.waiting.values()]) f({ content: [{ type: 'text', text: 'The Genzoya tab was closed.' }], isError: true }); }
}
