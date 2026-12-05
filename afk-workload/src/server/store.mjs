import { mkdir, readFile, writeFile, rename, chmod } from 'node:fs/promises';
import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { resolve, join } from 'node:path';
import { AppError } from './errors.mjs';

const root = resolve(process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/afk-workload' : '.data'));
const queues = new Map();
let keyPromise;
export const storageMode = () => process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? 'supabase' : 'local';
export const sessionId = token => createHash('sha256').update(token).digest('hex');

async function encryptionKey() {
  if (process.env.TOKEN_ENCRYPTION_KEY) {
    const key = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, 'hex');
    if (key.length !== 32) throw new AppError('ENCRYPTION_CONFIG', '캘린더 연결 설정을 확인해주세요.', 503);
    return key;
  }
  if (process.env.VERCEL) throw new AppError('ENCRYPTION_CONFIG', '캘린더 연결 설정을 확인해주세요.', 503);
  if (!keyPromise) keyPromise = (async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const path = join(root, '.token-key');
    try { return Buffer.from((await readFile(path, 'utf8')).trim(), 'hex'); }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const key = randomBytes(32);
      try { await writeFile(path, key.toString('hex'), { mode: 0o600, flag: 'wx' }); return key; }
      catch (writeError) { if (writeError.code === 'EEXIST') return Buffer.from((await readFile(path, 'utf8')).trim(), 'hex'); throw writeError; }
    }
  })();
  return keyPromise;
}

async function encode(state) {
  const safe = structuredClone(state);
  delete safe.__storageRevision;
  if (safe.googleTokens) {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', await encryptionKey(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(safe.googleTokens)), cipher.final()]);
    safe.googleTokens = { encrypted: true, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: data.toString('hex') };
  }
  return safe;
}

async function decode(state) {
  if (state?.googleTokens?.encrypted) {
    const { iv, tag, data } = state.googleTokens;
    const decipher = createDecipheriv('aes-256-gcm', await encryptionKey(), Buffer.from(iv, 'hex'));
    decipher.setAuthTag(Buffer.from(tag, 'hex'));
    state.googleTokens = JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString());
  }
  return state;
}

async function supabase(path, options = {}) {
  const base = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${base}/rest/v1/${path}`, {
    ...options, signal: AbortSignal.timeout(10000),
    headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', ...options.headers }
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    if (details?.code === '40001') throw new AppError('STATE_CONFLICT', '다른 창에서 일정이 바뀌었어요. 다시 불러온 뒤 시도해주세요.', 409, true);
    throw new AppError('STORAGE_UNAVAILABLE', '저장소에 연결하지 못했어요. 잠시 후 다시 시도해주세요.', 503, true);
  }
  const content = await response.text();
  return content.trim() ? JSON.parse(content) : null;
}

export async function readState(id) {
  if (process.env.VERCEL && storageMode() !== 'supabase') throw new AppError('STORAGE_NOT_CONFIGURED', '배포 환경의 저장소가 아직 연결되지 않았어요.', 503);
  if (storageMode() === 'supabase') {
    const rows = await supabase(`afk_workspaces?id=eq.${id}&select=payload,revision`);
    if (!rows[0]) return null;
    const state = await decode(rows[0].payload); state.__storageRevision = Number(rows[0].revision); return state;
  }
  try { return await decode(JSON.parse(await readFile(join(root, `${id}.json`), 'utf8'))); }
  catch (e) { if (e.code === 'ENOENT') return null; throw new AppError('STORAGE_READ_FAILED', '저장된 일정을 불러오지 못했어요. 다시 시도해주세요.', 503, true); }
}

export async function writeState(id, state) {
  const encoded = await encode(state);
  if (storageMode() === 'supabase') {
    const revision = await supabase('rpc/afk_save_workspace', { method: 'POST', body: JSON.stringify({ p_id: id, p_payload: encoded, p_expected_revision: state.__storageRevision || 0 }) });
    if (!Number.isSafeInteger(revision) || revision < 1) throw new AppError('STORAGE_INVALID_RESPONSE', '저장 결과를 확인하지 못했어요. 다시 불러온 뒤 확인해주세요.', 503, true);
    state.__storageRevision = Number(revision);
    return;
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const target = join(root, `${id}.json`); const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(encoded), { mode: 0o600 });
  await rename(temp, target); await chmod(target, 0o600);
}

export async function withSession(id, action) {
  const previous = queues.get(id) || Promise.resolve();
  let release; const latch = new Promise(resolve => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => latch); queues.set(id, tail);
  await previous.catch(() => {});
  try { return await action(); }
  finally { release(); if (queues.get(id) === tail) queues.delete(id); }
}
