/* sw.js — 오프라인용 서비스 워커 (선택 파일)
 *
 * 앱 HTML과 "같은 폴더"에 올려 두면, 한 번 연 뒤로는 인터넷이 없어도 앱이 열립니다.
 * 강의 도우미·토익 단어장·사진 보안 점검·운동 코치·운동 코치 2가 같은 내용의 이 파일을 씁니다.
 * 이 파일이 없어도 각 HTML은 그대로 동작합니다(오프라인에서 여는 것만 안 됩니다).
 *
 * 동작 방식
 *  - 같은 폴더의 파일(HTML 등): 인터넷이 되면 항상 새 파일을 받아 오고 사본을 저장해 둡니다.
 *    인터넷이 없거나 3.5초 넘게 응답이 없으면 저장해 둔 사본으로 엽니다.
 *    → HTML 파일을 새로 올리면, 다음에 인터넷이 되는 상태로 열 때 자동으로 새 버전이 됩니다.
 *  - 글꼴(Google Fonts)과 그래프·지도 라이브러리(cdnjs·jsDelivr): 저장해 둔 것을 먼저 쓰고, 뒤에서 조용히 새로 받아 둡니다.
 *  - 그 밖의 다른 사이트 요청(가민·AI 서버, 지도 타일 등)과 GET이 아닌 요청은 건드리지 않고 저장하지도 않습니다.
 */
const CACHE = 'offline-apps-v1';   /* HTML 안의 OFFLINE_CACHE 와 같은 이름이어야 합니다 */
const PREFIX = 'offline-apps-';

self.addEventListener('install', () => { self.skipWaiting(); });

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    /* 이 서비스 워커가 예전에 만든 저장소만 정리합니다(같은 주소의 다른 사이트 저장소는 건드리지 않음). */
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isFont = u => u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';
const isLib = u => u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'cdn.jsdelivr.net';

/* 글꼴: 저장본 우선, 뒤에서 갱신 */
async function fontFirst(e) {
  const c = await caches.open(CACHE);
  const hit = await c.match(e.request);
  const net = fetch(e.request).then(res => {
    if (res && (res.ok || res.type === 'opaque')) c.put(e.request, res.clone());
    return res;
  });
  if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
  return net;
}

/* 같은 폴더의 파일: 네트워크 우선, 실패하거나 너무 느리면 저장본 */
async function netFirst(e) {
  const c = await caches.open(CACHE);
  const hit = await c.match(e.request, { ignoreSearch: true });
  const net = fetch(e.request).then(res => {
    if (res && res.ok) c.put(e.request, res.clone());
    return res;
  });
  if (!hit) return net;
  e.waitUntil(net.catch(() => {}));
  return Promise.race([
    net.catch(() => hit),
    new Promise(resolve => setTimeout(() => resolve(hit), 3500))
  ]);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (isFont(u) || isLib(u)) { e.respondWith(fontFirst(e)); return; }
  if (u.origin !== self.location.origin) return;                 /* 다른 사이트 요청은 그대로 둡니다 */
  if (!u.href.startsWith(self.registration.scope)) return;        /* 이 폴더 밖은 건드리지 않습니다 */
  e.respondWith(netFirst(e));
});
