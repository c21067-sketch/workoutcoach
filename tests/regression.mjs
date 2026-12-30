// Headless logic regression; runs without Chromium or external connections.
// It executes the production functions extracted from the inline HTML.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import vm from 'node:vm';
const path=process.argv[2]||'index.html',html=readFileSync(path,'utf8');
for(const [,script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g))new vm.Script(script);
const section=(from,to)=>{const a=html.indexOf(from),b=html.indexOf(to,a+from.length);assert.ok(a>=0&&b>a,from);return html.slice(a,b)};
const context=vm.createContext({console,Map,Set,Date,Math,JSON,Intl});
const __h=html.split("\n");const __pick=re=>__h.find(l=>re.test(l))||"";
vm.runInContext(`
let ACTS=[],HID=[],SRC={hc:{auto:false}},UI={},CACHE=new Map();const pendingDetails=new Map();
const HID_LOSER={hc:1,strava:1,svfile:1,nrc:1,coros:1};
const saveActs=()=>{},hidSave=()=>{},sortActs=()=>ACTS.sort((a,b)=>new Date(b.date)-new Date(a.date));
const sanitizeAct=a=>({...a}),SP=()=>({n:'running'}),guessSport=()=>null;
const hcT=v=>Date.parse(v),hashStr=s=>s.replace(/[^a-z0-9]/gi,'');
const HC_SPORT={running:'run'},HC_SUB={},HC_INDOOR={};
const detKeep=()=>{},detAttach=()=>{},detMerge=()=>{};
`+'const TX_SEG=null;'+__pick(/^(const txG|function txG)/)+'\n'+__pick(/^function cutTx\(/)+'\n'+section('function actSig(', '/* ---------- 백업(JSON)')+
section('function hcPkgOf(', '/* 운동 구간의 심박 표본')+
section('function mergeBackupActs(', 'function mergeRec('),context);
vm.runInContext(`
const must=(ok,msg)=>{if(!ok)throw Error(msg)};
const make=(id,source,avgHr)=>({id,source,sport:'run',name:id,date:'2026-12-17T00:00:00Z',distance:5000,duration:1800,avgHr,updated:1});
const g=make('g1','garmin',151),c=make('cr1','coros',153);
for(const order of [[g,c],[c,g]]){
 ACTS=[];HID=[];for(const a of order)mergeActs([{...a}]);
 must(ACTS.length===1&&ACTS[0].id==='g1'&&ACTS[0].source==='garmin','Garmin priority');
 must(HID.length===1&&HID[0].a.id==='cr1'&&HID[0].a.source==='coros','hidden original');
 for(let i=0;i<4;i++){const r=mergeActs([{...c}]);must(r.add===0,'repeated import counted as new')}
 mergeActs([{...c,avgHr:155}]);must(HID[0].a.avgHr===155,'hidden update');
 ACTS=ACTS.filter(a=>a.id!=='g1');actsTidy();
 must(ACTS.length===1&&ACTS[0].id==='cr1'&&ACTS[0].avgHr===155&&!HID.length,'recover hidden original');
}
ACTS=[];HID=[];
const rows=[0,1,2,3].map(rm=>hcToAct({platformId:'test'+rm,sourceId:'com.sec.android.app.shealth',startDate:'2026-12-17T00:00:00Z',endDate:'2026-12-17T00:30:00Z',workoutType:'running',totalDistance:5000,recordingMethod:rm}));
must(rows.map(a=>a.hcAuto).join(',')==='0,0,1,0','HC classification');
mergeActs(rows);must(ACTS.length===3&&HID.length===1,'hide without loss');
SRC.hc.auto=true;actsTidy();must(ACTS.length===4&&!HID.length,'show automatic record');
SRC.hc.auto=false;actsTidy();must(ACTS.length===3&&HID.length===1,'toggle automatic record');
ACTS=[];HID=[];mergeActs([g,{...c,name:'E',userEdit:{name:true}}]);must(ACTS.length===1&&ACTS[0].name==='E','edited record priority');
ACTS=[];HID=[];mergeBackupActs([g,c]);mergeBackupActs([g,c]);must(ACTS.length===1&&HID.length===1,'restore dedup');
`,context);
for(const file of ['vendor/chart.umd.js','vendor/leaflet.js','vendor/leaflet.css','vendor/images/marker-icon.png','vendor/images/layers.png','vendor/images/marker-shadow.png'])assert.ok(existsSync(join(dirname(path),file)),file);
assert.match(html,/entries=\[\.\.\.HID\.map\(h=>h\.a\),\.\.\.ACTS\]/); // 백업 v5: 숨긴 원본도 백업에 포함
assert.match(html,/requestAuthorization',\{read:HC_READ,write:\[\]\}/);
console.log('PASS inline JavaScript syntax, provider identity and merge order, repeated hidden sync, record recovery, HC classification/toggle, edited records, backup restore and local vendor asset paths');
