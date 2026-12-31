// MCP中継サーバーのURL。relay/ をデプロイしたら、ここに表示されたURLを書く。
const PRODUCTION = 'https://genzoya-mcp.kengo-studio.workers.dev';
export const RELAY = ['localhost', '127.0.0.1'].includes(location.hostname) ? 'http://localhost:8787' : PRODUCTION;
