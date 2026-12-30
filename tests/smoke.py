"""Offline browser regression for Workout Coach; uses synthetic data only.
Run: python -m pip install playwright; python -m playwright install chromium;
     python tests/smoke.py [path to index.html]
Set CHROMIUM_PATH for a system browser.
"""
import functools, http.server, json, os, sys, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(sys.argv[1] if len(sys.argv)>1 else 'index.html').resolve().parent
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=str(root)))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/'
with sync_playwright() as pw:
    args={'headless':True,'args':['--no-sandbox']}
    if os.getenv('CHROMIUM_PATH'): args['executable_path']=os.environ['CHROMIUM_PATH']
    browser=pw.chromium.launch(**args)
    ctx=browser.new_context(viewport={'width':360,'height':800},timezone_id='Asia/Seoul',service_workers='block')
    ctx.route('**/*',lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    p=ctx.new_page(); errs=[]; p.on('pageerror',lambda e:errs.append(str(e)))
    p.goto(url,wait_until='domcontentloaded');p.wait_for_function('window.__APP_READY && window.Chart && window.L',timeout=20000)
    assert p.evaluate('document.documentElement.scrollWidth')<=360
    assert not errs, errs
    print('PASS offline chart, map libraries and mobile boot')
    result=p.evaluate('''() => {
      const create=(id,source,avgHr=151)=>({id,source,sport:'run',name:id,date:'2026-12-17T00:00:00Z',distance:5000,duration:1800,avgHr,updated:1});
      const g=create('g-test','garmin'),c=create('cr-test','coros',153);
      const hc=(rm,id)=>hcToAct({platformId:id,sourceId:'com.sec.android.app.shealth',workoutType:'running',startDate:'2026-12-16T08:00:00Z',endDate:'2026-12-16T08:30:00Z',totalDistance:5000,recordingMethod:rm});
      const check=(x,msg)=>{if(!x)throw Error(msg)};
      for(const order of [[g,c],[c,g]]){
        ACTS=[];HID=[];SRC.hc.auto=false;order.forEach(a=>mergeActs([{...a}]));
        check(ACTS.length===1&&ACTS[0].id===g.id&&ACTS[0].source==='garmin','wrong Garmin winner');
        check(HID.length===1&&HID[0].a.id===c.id&&HID[0].a.avgHr===153,'missing COROS original');
        for(let i=0;i<4;i++)mergeActs([{...c}]);
        check(ACTS.length===1&&HID.length===1,'repeated sync duplicated record');
        mergeActs([{...c,avgHr:155}]);check(HID[0].a.avgHr===155,'hidden update not stored');
        ACTS=ACTS.filter(a=>a.id!==g.id);actsTidy();
        check(ACTS.length===1&&ACTS[0].id===c.id&&ACTS[0].avgHr===155&&!HID.length,'hidden original did not return');
      }
      ACTS=[];HID=[];const records=[0,1,2,3].map(i=>hc(i,'rm'+i));
      check(records.map(a=>a.hcAuto).join(',')==='0,0,1,0','recording method classified incorrectly');
      mergeActs(records);check(ACTS.length===3&&HID.length===1,'automatic recording not retained');
      SRC.hc.auto=true;actsTidy();check(ACTS.length===4&&!HID.length,'automatic recording did not return');
      SRC.hc.auto=false;actsTidy();check(ACTS.length===3&&HID.length===1,'auto setting repeat');
      ACTS=[];HID=[];
      mergeActs([g,{...c,name:'E',userEdit:{name:true}}]);check(ACTS.length===1&&ACTS[0].name==='E','edited record lost');
      ACTS=[];HID=[];mergeActs([g,c]);
      return {visible:ACTS.length,hidden:HID.length};
    }''')
    assert result=={'visible':1,'hidden':1},result
    print('PASS provider identity, repeated sync, recovery, classification and edited records')
    p.reload(wait_until='domcontentloaded');p.wait_for_function('window.__APP_READY')
    assert p.evaluate('ACTS.length===1&&HID.length===1&&ACTS[0].source==="garmin"')
    with p.expect_download() as d: p.evaluate('exportJSON()')
    data=json.loads(Path(d.value.path()).read_text())
    assert {a['id'] for a in data['activities']}=={'g-test','cr-test'}
    assert data['version']==5
    restored=p.evaluate('''(data)=>{ACTS=[];HID=[];const r=importJSON(data,'backup.json');mergeBackupActs(r.acts);mergeBackupActs(r.acts);return [ACTS.length,HID.length,ACTS[0]?.source,HID[0]?.a.source]}''',data)
    assert restored==[1,1,'garmin','coros'],restored
    print('PASS reload and hidden-original backup/restore')
    assert not errs, errs
    ctx.close()
    # Native bridge is simulated; no account or actual OS permission is used.
    ctx=browser.new_context(service_workers='block',timezone_id='Asia/Seoul',viewport={'width':360,'height':800})
    ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
    ctx.add_init_script('''window.hcCalls=[];window.Capacitor={isNativePlatform:()=>true,Plugins:{Health:{
      isAvailable:async()=>({available:true}),
      requestAuthorization:async(o)=>{hcCalls.push(o);if(o.requestHistoryAccess)throw Error('history denied');return {readAuthorized:['workouts','heartRate']}},
      queryWorkouts:async(o)=>({workouts:[{platformId:o.anchor?'manual':'unknown',sourceId:'com.sec.android.app.shealth',startDate:o.anchor?'2026-12-17T01:00:00Z':'2026-12-17T00:00:00Z',endDate:o.anchor?'2026-12-17T01:30:00Z':'2026-12-17T00:30:00Z',workoutType:'running',totalDistance:5000,recordingMethod:o.anchor?1:0}],...(o.anchor?{}:{anchor:'next'})}),
      readSamples:async()=>{throw Error('sample denied')}
    }}}''')
    p=ctx.new_page();p.goto(url,wait_until='domcontentloaded');p.wait_for_function('window.__APP_READY && window.Chart && window.L')
    outcome=p.evaluate('''async()=>{await hcSync();return {count:ACTS.length,hidden:HID.length,calls:hcCalls,level:HC_RES.lv,workouts:HC_RES.st.workouts,heart:HC_RES.st.heartRate}}''')
    assert outcome['count']==2 and outcome['hidden']==0,outcome
    assert 'workouts' in outcome['calls'][1]['read'] and outcome['workouts']['n']==2,outcome
    assert outcome['level']=='warn' and outcome['heart']['ok']==False,outcome
    print('PASS mocked Health Connect pagination, permission retry, and partial HR failure')
    ctx.close()
    # PWA service worker: after a successful install the app shell and libraries work offline.
    ctx=browser.new_context(timezone_id='Asia/Seoul')
    p=ctx.new_page();p.goto(url,wait_until='domcontentloaded')
    p.wait_for_function('window.__APP_READY && !!navigator.serviceWorker.controller',timeout=20000)
    ctx.set_offline(True);p.reload(wait_until='domcontentloaded')
    p.wait_for_function('window.__APP_READY && !!window.Chart && !!window.L',timeout=20000)
    print('PASS PWA offline reload with local vendor assets')
    browser.close()
server.shutdown()
