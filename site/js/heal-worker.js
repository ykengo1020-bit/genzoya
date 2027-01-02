import { solve } from './heal.js';
onmessage = ({ data: { u, px, px2 } }) => { try { const r = solve(u, px, px2); postMessage({ r }, [r.off.buffer, r.cor.buffer]); } catch (e) { postMessage({ error: e.message }); } };
