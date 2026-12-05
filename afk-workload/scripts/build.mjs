import { cp, mkdir, rm } from 'node:fs/promises';
await rm('dist', { recursive: true, force: true }); await mkdir('dist', { recursive: true });
await cp('public', 'dist', { recursive: true }); console.log('Built public assets to dist/. API source remains in api/ and src/.');
