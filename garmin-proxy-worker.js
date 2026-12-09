/* garmin-proxy-worker.js — ‘운동 코치’ 앱용 가민 중계 서버 (Cloudflare Workers)
 *
 * 왜 필요한가
 *   가민 Personal API 키를 휴대폰 브라우저에 두지 않고 싶을 때, 또는 가민 서버가 브라우저의 직접 호출(CORS)을
 *   받아 주지 않을 때 씁니다. 키는 이 워커의 비밀 값으로만 보관하고, 앱은 내가 정한 APP_TOKEN만 가집니다.
 *
 * 하는 일
 *   앱  ──GET /activities?start=0&limit=20&startDate=2026-09-01──▶  워커  ──▶  가민 Personal API
 *        (Authorization: Bearer APP_TOKEN)                           │  ① 키로 24시간짜리 액세스 토큰을 받고(재사용)
 *                                                                    │  ② 활동 목록을 받아 그대로 돌려줌
 *
 * 설치 (5분)
 *   1. 가민 커넥트 웹 → 설정 → Personal API Key → Create Key 로 키를 만듭니다(만든 직후 한 번만 보입니다).
 *   2. dash.cloudflare.com → Workers & Pages → Create → Worker → 이 파일 내용을 통째로 붙여 넣고 Deploy.
 *   3. 그 워커의 Settings → Variables and Secrets 에 아래 세 값을 ‘Secret’으로 추가합니다.
 *        GARMIN_API_KEY  가민 Personal API 키
 *        APP_TOKEN       내가 정하는 긴 임의 문자열(32자 이상 권장). 앱의 ‘중계 서버 토큰’ 칸에 같은 값을 넣습니다.
 *        ALLOW_ORIGIN    앱을 올린 주소의 출처. 예) https://내아이디.github.io   (여러 개면 쉼표로 구분)
 *                        앱의 ‘연결이 안 될 때’ 도움말에 이 앱의 주소(Origin)가 표시됩니다.
 *   4. 앱 → 회복·관리 → 데이터 → ‘개인 중계 주소’ → 엔드포인트에  https://<워커 주소>/activities  를 넣고 ‘연결 테스트’.
 *
 * 보안 메모
 *   · APP_TOKEN 없이는 아무 것도 돌려주지 않습니다. ALLOW_ORIGIN 에 없는 사이트의 브라우저 요청은 응답을 읽지 못합니다.
 *   · 읽기 전용(GET)만 받고, 정해진 경로(/activities, /activity/숫자)만 가민으로 넘깁니다.
 *   · 키가 만료되면(30일~1년, 만들 때 고른 기간) 가민에서 새 키를 만들어 GARMIN_API_KEY 만 바꾸면 됩니다.
 */
const GARMIN = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const LIST_PATH = '/activitylist-service/activities/search/activities';

/* 액세스 토큰은 같은 워커 인스턴스 안에서 재사용합니다(유효 시간 24시간, 만료 10분 전부터 새로 받음). */
let cached = { jwt: '', exp: 0, key: '' };

function corsHeaders(env, req) {
  const allow = String(env.ALLOW_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  const origin = req.headers.get('Origin') || '';
  const h = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Accept',
    'Access-Control-Expose-Headers': 'Retry-After',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store'
  };
  if (allow.includes('*')) h['Access-Control-Allow-Origin'] = '*';
  else if (origin && allow.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
const json = (obj, status, headers) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

/* 글자 수가 같으면 끝까지 비교해, 걸린 시간으로 토큰을 추측하기 어렵게 합니다. */
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function jwtExp(t) {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp || 0; } catch (e) { return 0; }
}
async function garminToken(env, force) {
  const now = Date.now() / 1000;
  if (!force && cached.jwt && cached.key === env.GARMIN_API_KEY && cached.exp - now > 600) return cached.jwt;
  const r = await fetch(GARMIN + TOKEN_PATH, { method: 'POST', headers: { Authorization: 'ApiKey ' + env.GARMIN_API_KEY } });
  const t = (await r.text()).trim();                      /* 응답 본문이 곧 토큰(JWT, text/plain)입니다 */
  if (!r.ok || t.split('.').length !== 3) {
    const e = new Error(r.status === 401 || r.status === 403 ? 'garmin rejected the API key (expired or deleted?)' : 'garmin token endpoint failed');
    e.upstream = r.status; throw e;
  }
  cached = { jwt: t, exp: jwtExp(t) || now + 3600, key: env.GARMIN_API_KEY };
  return t;
}
async function garminGet(env, pathAndQuery) {
  const call = async force => fetch(GARMIN + pathAndQuery, { headers: { Authorization: 'Bearer ' + await garminToken(env, force), Accept: 'application/json' } });
  let r = await call(false);
  if (r.status === 401) r = await call(true);              /* 토큰이 만료됐으면 한 번만 새로 받아 다시 시도 */
  return r;
}
async function relay(r, h) {
  if (!r.ok) {
    const extra = r.headers.get('Retry-After') ? { 'Retry-After': r.headers.get('Retry-After') } : {};
    return json({ error: 'garmin', status: r.status }, r.status === 429 ? 429 : 502, { ...h, ...extra });
  }
  return new Response(await r.text(), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...h } });
}

export default {
  async fetch(req, env) {
    const h = corsHeaders(env, req), url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });      /* 브라우저의 사전 요청 */
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, h);
    if (!env.GARMIN_API_KEY || !env.APP_TOKEN) return json({ error: 'worker secrets missing: GARMIN_API_KEY, APP_TOKEN' }, 500, h);
    if (!sameText(req.headers.get('Authorization') || '', 'Bearer ' + env.APP_TOKEN)) return json({ error: 'unauthorized' }, 401, h);
    try {
      if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true }, 200, h);
      if (url.pathname === '/activities') {
        /* 받은 값은 검사해서 정해진 항목만 가민으로 넘깁니다 */
        const q = new URLSearchParams();
        const int = (k, d, lo, hi) => { const v = parseInt(url.searchParams.get(k) || '', 10); return String(Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d); };
        q.set('start', int('start', 0, 0, 100000));
        q.set('limit', int('limit', 20, 1, 100));
        for (const k of ['startDate', 'endDate']) { const v = url.searchParams.get(k); if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) q.set(k, v); }
        const at = url.searchParams.get('activityType'); if (at && /^[a-z_]{1,40}$/.test(at)) q.set('activityType', at);
        return relay(await garminGet(env, LIST_PATH + '?' + q), h);
      }
      const m = /^\/activity\/(\d{1,20})$/.exec(url.pathname);                               /* 활동 하나의 상세(요약 값이 summaryDTO 안에 들어 있음) */
      if (m) return relay(await garminGet(env, '/activity-service/activity/' + m[1]), h);
      return json({ error: 'not found' }, 404, h);
    } catch (e) {
      return json({ error: 'upstream', detail: String(e && e.message || e), status: e && e.upstream || 0 }, 502, h);
    }
  }
};
