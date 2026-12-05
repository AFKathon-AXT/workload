/**
 * Offline UI rendering verification only. This does NOT test HTTP serving,
 * cookies, network requests or OAuth. API fixtures are generated from the real
 * scheduling engine; public HTML, JS and CSS are used without UI substitutions.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDemoWorkspace, createEmptyWorkspace, previewPlans, applyPlan } from '../src/domain/engine.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const fixturesOnly=process.argv.includes('--fixtures-only');
const directory=join(root,'artifacts','offline-visual-qa');
await mkdir(directory,{recursive:true});
const [html,css,client]=await Promise.all(['public/index.html','public/styles.css','public/app.js'].map(p=>readFile(join(root,p),'utf8')));
const now=new Date().toISOString();
const empty=createEmptyWorkspace(now),demo=createDemoWorkspace(now);
const draft={id:'offline-qa-request',title:'랜딩 페이지 문구 수정',message:`${demo.anchorDate} 오후 6시까지 랜딩 페이지 문구를 수정해주세요. 작업에는 2시간이 필요해요.`,deadlineAt:new Date(`${demo.anchorDate}T18:00:00+09:00`).toISOString(),durationMinutes:120,splittable:true};
const preview=previewPlans(demo,draft,now);
const accepted=preview.plans.find(p=>p.optionType==='accept'&&p.feasible)||preview.plans.find(p=>p.feasible);
if(!accepted)throw new Error('Real demo engine returned no feasible plan.');
const confirmed=applyPlan(demo,preview,accepted.id);
const wrap=workspace=>({workspace,capabilities:{ai:false,calendar:false,storage:'local'},calendar:{connected:false,lastSyncedAt:null,syncError:null},notice:null});
const fixture={initial:wrap(empty),demo:wrap(demo),preview,confirmation:{...wrap(confirmed),request:confirmed.requests.at(-1)}};
const encoded=JSON.stringify(fixture).replace(/</g,'\\u003c');
const bootstrap=`
window.__qa={errors:[],calls:[]};
window.addEventListener('error',e=>window.__qa.errors.push(e.message));
window.addEventListener('unhandledrejection',e=>window.__qa.errors.push(String(e.reason)));
window.__fixtures=${encoded};
window.fetch=async function(path,options={}){
  window.__qa.calls.push({path,method:options.method||'GET'});
  let data;
  if(path==='/api/workspace')data=window.__fixtures.initial;
  else if(path==='/api/workspace/demo')data=window.__fixtures.demo;
  else if(path==='/api/plans/preview')data=window.__fixtures.preview;
  else if(path==='/api/plans/confirm')data=window.__fixtures.confirmation;
  else throw new Error('Offline fixture has no route: '+path);
  return new Response(JSON.stringify({data}),{status:200,headers:{'Content-Type':'application/json'}});
};
`;
const scenarios=[
  {name:'desktop-empty',width:1440,height:1100,stage:'empty'},
  {name:'desktop-request',width:1440,height:1200,stage:'request'},
  {name:'desktop-preview',width:1440,height:1500,stage:'preview'},
  {name:'desktop-result',width:1440,height:1200,stage:'result'},
  {name:'mobile-preview-390',width:390,height:1800,stage:'preview'},
  {name:'mobile-preview-320',width:320,height:1800,stage:'preview'},
];
const reports=[];
for(const scenario of scenarios){
  const driver=`
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  async function qaRun(){
    try{
      await wait(50);
      if('${scenario.stage}'!=='empty'){
        document.querySelector('[data-action="demo"]').click();await wait(70);
      }
      if(['preview','result'].includes('${scenario.stage}')){
        document.querySelector('#request-form').requestSubmit();await wait(70);
      }
      if('${scenario.stage}'==='result'){
        document.querySelector('[data-action="confirm-plan"]').click();await wait(70);
      }
      const root=document.documentElement;
      window.__qa.stage=state.step;
      window.__qa.viewport={width:innerWidth,height:innerHeight,scrollWidth:root.scrollWidth,scrollHeight:root.scrollHeight};
      window.__qa.horizontalOverflow=root.scrollWidth>innerWidth+1;
      window.__qa.bodyText=document.body.innerText;
      window.__qa.resultText=document.querySelector('.request-panel')?.innerText;
      window.__qa.interactiveCount=document.querySelectorAll('button,a,input,textarea,select').length;
    }catch(error){window.__qa.errors.push(String(error));}
    const node=document.createElement('pre');node.id='qa-report';node.hidden=true;node.textContent=JSON.stringify(window.__qa);document.body.append(node);
  }qaRun();`;
  const page=html.replace(/<link rel="stylesheet" href="\/styles\.css"\s*\/>/,`<style>${css}</style>`).replace(/<script type="module" src="\/app.js"><\/script>/,'').replace('</body>',`<script>${bootstrap}</script><script>${client}</script><script>${driver}</script></body>`);
  const path=join(directory,`${scenario.name}.html`),screenshot=join(directory,`${scenario.name}.png`);
  await writeFile(path,page);
  if(fixturesOnly){
    reports.push({name:scenario.name,path,status:'fixture prepared; not rendered'});
    console.log(JSON.stringify({name:scenario.name,status:'fixture prepared; not rendered'}));
    continue;
  }
  const result=spawnSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
    '--headless','--disable-gpu','--disable-background-networking','--disable-component-update','--disable-sync','--disable-breakpad','--no-first-run','--no-default-browser-check',
    `--user-data-dir=${join(directory,'chrome-profile')}`,`--window-size=${scenario.width},${scenario.height}`,'--force-device-scale-factor=1','--hide-scrollbars','--run-all-compositor-stages-before-draw','--virtual-time-budget=2000',`--screenshot=${screenshot}`,'--dump-dom',`file://${path}`
  ],{encoding:'utf8',timeout:20000,maxBuffer:5_000_000});
  const reportNode=result.stdout?.match(/<pre id="qa-report" hidden="">([\s\S]*?)<\/pre>/);
  let report;
  try{report=JSON.parse((reportNode?.[1]||'').replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'));}
  catch{report={errors:['No DOM QA report captured.'],stderr:result.stderr?.slice(0,2000)};}
  reports.push({name:scenario.name,exitCode:result.status,signal:result.signal,error:result.error?.message,screenshot,...report});
  console.log(JSON.stringify({name:scenario.name,exitCode:result.status,signal:result.signal,error:result.error?.message,errors:report.errors,viewport:report.viewport,horizontalOverflow:report.horizontalOverflow}));
  if(result.status!==0){console.log(result.stderr?.slice(0,1500));break;}
}
await writeFile(join(directory,fixturesOnly?'fixtures-only-report.json':'report.json'),JSON.stringify({type:'offline-engine-fixture-rendering-not-http-e2e',createdAt:now,reports},null,2));
