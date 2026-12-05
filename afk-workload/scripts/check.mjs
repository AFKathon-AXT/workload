import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
async function walk(dir) { const files = []; for (const entry of await readdir(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) files.push(...await walk(path)); else if (/\.(mjs|js)$/.test(path)) files.push(path); } return files; }
const files = ['server.mjs', ...(await Promise.all(['src', 'public', 'api', 'scripts', 'tests'].map(walk))).flat()];
for (const file of files) { const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' }); if (result.status !== 0) process.exit(result.status || 1); }
console.log(`Syntax checked ${files.length} JavaScript files.`);
