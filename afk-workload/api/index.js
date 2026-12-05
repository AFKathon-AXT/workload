// Preserve the application route even when a platform rewrite changes req.url.
import { handleAPI } from '../src/server/api.mjs';
export default async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.searchParams.get('__afk_path');
  if (path !== null) {
    url.pathname = `/api/${path.replace(/^\/+/, '')}`;
    url.searchParams.delete('__afk_path');
    req.url = `${url.pathname}${url.search}`;
  }
  return handleAPI(req, res);
}
