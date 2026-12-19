/* Cache only app shell and public static assets. Never cache API responses or OAuth callbacks. */
const CACHE = 'workout-coach-v5'; /* index.html의 OFFLINE_CACHE와 같은 이름 */
const CORE = ['./', 'index.html', 'manifest.json', 'icon-192.png', 'icon-512.png',
  'vendor/chart.umd.js', 'vendor/leaflet.js', 'vendor/leaflet.css',
  ...['layers-2x.png','layers.png','marker-icon-2x.png','marker-icon.png','marker-shadow.png'].map(f=>'vendor/images/'+f)];
const LIB_HOSTS = ['cdnjs.cloudflare.com','cdn.jsdelivr.net','fonts.googleapis.com','fonts.gstatic.com'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()));
});
/* Cache name v2 is retained alongside older caches: other apps can share this origin. */
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', e => {
  const req=e.request,u=new URL(req.url),scope=self.registration.scope;
  if(req.method!=='GET'||req.headers.has('Authorization')||(u.href.startsWith(scope)&&u.search))return;
  const same=u.href.startsWith(scope),rel=same?u.href.slice(scope.length).split(/[?#]/)[0]:'';
  const doc=same&&(rel===''||rel==='index.html')&&req.mode==='navigate';
  const staticAsset=same&&!u.search&&CORE.includes(rel)&&rel!=='./'&&rel!=='index.html';
  const lib=LIB_HOSTS.includes(u.hostname)&&u.protocol==='https:';
  if(!doc&&!staticAsset&&!lib)return;
  e.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const key=doc?new URL('index.html',scope).href:req;
    const hit=await cache.match(key);
    const net=async()=>{const r=await fetch(req);if(r.ok||(!doc&&r.type==='opaque'))await cache.put(key,r.clone());return r;};
    if(!doc&&hit){e.waitUntil(net().catch(()=>{}));return hit;}
    try{return await net()}catch(err){return hit||Response.error()}
  })());
});
