import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { serveStatic } from '../src/server/static.mjs';
import vercelHandler from '../api/index.js';

function response() { return { statusCode:200, headers:{}, raw:'',setHeader(k,v){this.headers[k.toLowerCase()]=v;},end(value=''){this.raw=String(value);} }; }
test('local static handler serves actual index and its module/style assets', async()=>{
  for (const [path, type, file] of [['/', 'text/html', 'index.html'], ['/app.js', 'text/javascript', 'app.js'], ['/styles.css', 'text/css', 'styles.css']]) {
    const res=response();await serveStatic({method:'GET',url:path},res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.headers['content-type'].startsWith(type));
    assert.equal(res.raw, await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8'));
  }
});
test('static handler does not serve private files, missing assets, or unsafe methods', async()=>{
  for(const [method,path,status] of [['GET','/%2e%2e%2f.env',403],['GET','/missing.js',404],['POST','/app.js',405]]){
    const res=response();await serveStatic({method,url:path},res);assert.equal(res.statusCode,status);assert.ok(!res.raw.includes('SERVICE_ROLE'));
  }
  const res=response();await serveStatic({method:'HEAD',url:'/app.js'},res);assert.equal(res.statusCode,200);assert.equal(res.raw,'');
});
test('Vercel rewrite adapter preserves application route and other query parameters', async()=>{
  const req={method:'GET',url:'/api?__afk_path=health&probe=retained',headers:{host:'example.vercel.app'}};
  const res=response();await vercelHandler(req,res);assert.equal(res.statusCode,200);assert.equal(JSON.parse(res.raw).data.ok,true);assert.equal(req.url,'/api/health?probe=retained');
});
