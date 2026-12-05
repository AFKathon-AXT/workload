import { createServer } from 'node:http';
import { serveStatic } from './src/server/static.mjs';

try { process.loadEnvFile(); } catch (e) { if (e.code !== 'ENOENT') console.warn('환경 설정을 읽지 못했어요. .env 형식을 확인해주세요.'); }
const { handleAPI } = await import('./src/server/api.mjs');
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' https://cdn.jsdelivr.net/npm/pretendard@1.3.9/; font-src 'self' https://cdn.jsdelivr.net/npm/pretendard@1.3.9/; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  if (req.url?.startsWith('/api/')) return handleAPI(req, res);
  return serveStatic(req, res);
});
const port = Number(process.env.PORT) || 4317;
server.listen(port, '127.0.0.1', () => console.log(`AFK Workload: http://localhost:${port}`));
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `포트 ${port}이 사용 중이에요. PORT 값을 변경해주세요.` : '서버를 시작하지 못했어요.'); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
