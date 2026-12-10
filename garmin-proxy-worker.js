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
 *   앱  ──GET /g/<가민 읽기 경로>──▶  워커  ──▶  가민   (버전 3부터)
 *        활동 원본 파일(시간별 심박·페이스·케이던스·GPS 경로), 활동 상세, 건강 데이터(수면·HRV·스트레스·바디 배터리·
 *        걸음·체중·VO₂max 등)를 읽을 때 씁니다. 아래 ALLOW 목록에 있는 읽기 전용 경로만 넘기고 나머지는 403으로 거절합니다.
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
 *      (끝의 /activities 까지 넣습니다. 빠뜨리고 워커 주소만 넣어도, 앱이 start·limit 를 붙여 부르면 활동 목록을 돌려줍니다.)
 *
 * 문제가 생기면
 *   앱의 ‘중계 서버 진단’ 버튼이 GET /diag 를 불러 ① 가민 토큰 받기 ② 활동 목록 1건 읽기를 단계별로 확인합니다.
 *   (키·토큰 값은 응답에 넣지 않습니다.) 실패하면 어느 단계에서 가민이 HTTP 몇을 돌려줬는지 앱 화면에 나옵니다.
 *
 * 보안 메모
 *   · APP_TOKEN 없이는 아무 것도 돌려주지 않습니다. ALLOW_ORIGIN 에 없는 사이트의 브라우저 요청은 응답을 읽지 못합니다.
 *   · 읽기 전용(GET)만 받고, 정해진 경로(/activities, /activity/숫자, /g/ 뒤의 허용 목록 경로)만 가민으로 넘깁니다.
 *   · 이미 쓰고 있던 워커라면: 이 파일 내용으로 코드만 통째로 바꿔 Deploy 하면 됩니다(비밀 값 3개와 주소는 그대로).
 *   · 키가 만료되면(30일~1년, 만들 때 고른 기간) 가민에서 새 키를 만들어 GARMIN_API_KEY 만 바꾸면 됩니다.
 */
const GARMIN = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const LIST_PATH = '/activitylist-service/activities/search/activities';

/* 액세스 토큰은 같은 워커 인스턴스 안에서 재사용합니다(유효 시간 24시간, 만료 10분 전부터 새로 받음). */
let cached = { jwt: '', exp: 0, key: '' };
const UA = 'workout-coach-garmin-proxy/1.2';
/* 비밀 값에 실수로 들어간 공백·따옴표·‘ApiKey ’ 머리말을 걷어 냅니다 */
const apiKeyOf = env => String(env.GARMIN_API_KEY || '').trim().replace(/^['"]+|['"]+$/g, '').replace(/^ApiKey\s+/i, '').trim();
const appTokenOf = env => String(env.APP_TOKEN || '').trim().replace(/^['"]+|['"]+$/g, '').replace(/^Bearer\s+/i, '').trim();
/* 가민이 돌려준 오류 본문 앞부분(진단용). 키·토큰처럼 보이는 긴 문자열은 가립니다. */
const snip = t => String(t || '').replace(/\s+/g, ' ').replace(/[A-Za-z0-9_\-.]{40,}/g, '…').slice(0, 200);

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
  const key = apiKeyOf(env);
  if (!force && cached.jwt && cached.key === key && cached.exp - now > 600) return cached.jwt;
  const r = await fetch(GARMIN + TOKEN_PATH, { method: 'POST', headers: { Authorization: 'ApiKey ' + key, Accept: '*/*', 'User-Agent': UA } });
  const t = (await r.text()).trim().replace(/^"|"$/g, '');   /* 응답 본문이 곧 토큰(JWT, text/plain)입니다 */
  if (!r.ok || t.split('.').length !== 3) {
    const e = new Error(r.status === 401 || r.status === 403 ? 'garmin rejected the API key (expired or deleted?)' : r.ok ? 'garmin token response was not a JWT' : 'garmin token endpoint failed');
    e.stage = 'token'; e.upstream = r.status; e.body = r.ok ? '' : snip(t); throw e;
  }
  cached = { jwt: t, exp: jwtExp(t) || now + 3600, key };
  return t;
}
async function garminGet(env, pathAndQuery, accept) {
  const call = async force => fetch(GARMIN + pathAndQuery, { headers: { Authorization: 'Bearer ' + await garminToken(env, force), Accept: accept || 'application/json', 'User-Agent': UA } });
  let r = await call(false);
  if (r.status === 401) r = await call(true);              /* 토큰이 만료됐으면 한 번만 새로 받아 다시 시도 */
  return r;
}
/* 앱이 읽을 수 있는 가민 경로(허용 목록). 여기에 없는 경로는 가민으로 넘기지 않습니다. 모두 읽기(GET) 전용입니다.
   D = 날짜(YYYY-MM-DD), N = 활동 번호 */
const D = '\\d{4}-\\d{2}-\\d{2}', N = '\\d{1,20}';
const ALLOW = [
  'activitylist-service/activities/search/activities',                       // 활동 목록
  `activity-service/activity/${N}`, `activity-service/activity/${N}/workouts`, 'activity-service/activity/activityTypes/simple',
  `download-service/files/activity/${N}`,                                    // 활동 원본 파일(ZIP 안의 FIT): 시간별 심박·페이스·GPS
  'usersummary-service/v2/dailysummaries',                                   // 하루 요약(걸음·심박·스트레스·바디 배터리 등)
  `usersummary-service/stats/(stress|steps|hydration)/daily/${D}/${D}`,
  'sleep-service/sleep/dailySleep', 'sleep-service/sleep/dailySleepSummariesByDate',
  'wellness-service/wellness/bodyBattery/reports/daily', 'wellness-service/wellness/dailyHeartRate', `wellness-service/wellness/daily/spo2acclimation/${D}`,
  `hrv-service/hrv/${D}`, `hrv-service/hrv/daily/${D}/${D}`,
  `metrics-service/metrics/maxmet/daily/${D}/${D}`,                          // VO2max
  'biometric-service/heartRateZones/v2', `fitnessage-service/fitnessage/v2/${D}`,
  `weight-service/weight/(range|all)/${D}/${D}`, `goal-service/goal/user/effective/weightgoal/${D}/${D}`,
  'userprofile-service/userprofile/settings', `wellnessactivity-service/activity/summary/range/${D}/${D}`,
].map(p => new RegExp('^/' + p + '$'));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const QUERY = { start: /^\d{1,6}$/, limit: /^\d{1,3}$/, startDate: DATE_RE, endDate: DATE_RE, date: DATE_RE, includeAll: /^(true|false)$/, chunks: /^\d{1,3}$/, sport: /^[a-z_]{1,30}$/, activityType: /^[a-z_]{1,40}$/, activitySubType: /^[a-z_]{1,40}$/ };
const MAX_FILE = 30 * 1024 * 1024;
/* GET /g/<가민 경로>: 허용 목록에 있는 경로만, 정해진 질의 항목만 넘깁니다. 가민이 오류를 주면 그 상태 코드를 본문에 적어 돌려줍니다. */
async function relayAny(env, gp, search, h) {
  if (!ALLOW.some(re => re.test(gp))) return json({ error: 'path not allowed', path: gp.slice(0, 80) }, 403, h);
  const q = new URLSearchParams();
  for (const [k, v] of search) if (QUERY[k] && QUERY[k].test(v)) q.append(k, v);
  const binary = gp.startsWith('/download-service/');
  const r = await garminGet(env, gp + (q.toString() ? '?' + q : ''), binary ? 'application/zip, application/x-zip-compressed, application/octet-stream' : 'application/json');
  if (r.status === 204) return new Response(null, { status: 204, headers: h });
  if (!r.ok) {
    const extra = r.headers.get('Retry-After') ? { 'Retry-After': r.headers.get('Retry-After') } : {};
    const st = r.status === 429 ? 429 : (r.status === 404 || r.status === 400) ? 404 : 502;      /* 자료 없음(404·400)은 404로, 그 밖의 오류는 502로 */
    return json({ error: 'garmin', stage: 'data', status: r.status, detail: snip(await r.text()) }, st, { ...h, ...extra });
  }
  if (binary) {
    if (+(r.headers.get('Content-Length') || 0) > MAX_FILE) return json({ error: 'file too large' }, 502, h);
    return new Response(r.body, { status: 200, headers: { 'Content-Type': r.headers.get('Content-Type') || 'application/zip', 'Cache-Control': 'no-store', ...h } });
  }
  return new Response(await r.text(), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...h } });
}
async function relay(r, h) {
  if (!r.ok) {
    const extra = r.headers.get('Retry-After') ? { 'Retry-After': r.headers.get('Retry-After') } : {};
    return json({ error: 'garmin', stage: 'list', status: r.status, detail: snip(await r.text()) }, r.status === 429 ? 429 : 502, { ...h, ...extra });
  }
  return new Response(await r.text(), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...h } });
}

export default {
  async fetch(req, env) {
    const h = corsHeaders(env, req), url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });      /* 브라우저의 사전 요청 */
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, h);
    if (!apiKeyOf(env) || !appTokenOf(env)) return json({ error: 'worker secrets missing: GARMIN_API_KEY, APP_TOKEN' }, 500, h);
    if (!sameText((req.headers.get('Authorization') || '').trim(), 'Bearer ' + appTokenOf(env))) return json({ error: 'unauthorized' }, 401, h);
    try {
      const path = url.pathname.replace(/\/+$/, '') || '/';
      if (path === '/diag') {                                                   /* 단계별 진단: ① 토큰 ② 목록 1건 */
        const out = { worker: UA, version: 3, keyLength: apiKeyOf(env).length, token: null, list: null };
        let t0 = Date.now();
        try { await garminToken(env, true); out.token = { ok: true, ms: Date.now() - t0 }; }
        catch (e) { out.token = { ok: false, status: e.upstream || 0, error: String(e.message || e), detail: e.body || '', ms: Date.now() - t0 }; return json(out, 200, h); }
        t0 = Date.now();
        try { const r = await garminGet(env, LIST_PATH + '?start=0&limit=1'); const txt = await r.text(); let n = null, keys = [];
          try { const j = JSON.parse(txt); const arr = Array.isArray(j) ? j : (j && (j.activities || j.activityList)) || []; n = arr.length; keys = arr[0] && typeof arr[0] === 'object' ? Object.keys(arr[0]).slice(0, 25) : []; } catch (e) {}
          out.list = { ok: r.ok, status: r.status, count: n, fields: keys, detail: r.ok ? '' : snip(txt), ms: Date.now() - t0 };
        } catch (e) { out.list = { ok: false, status: 0, error: String(e.message || e), ms: Date.now() - t0 }; }
        return json(out, 200, h);
      }
      const paged = url.searchParams.has('start') || url.searchParams.has('limit') || url.searchParams.has('startDate');
      /* 상태 확인. 단, 앱이 워커 주소만 넣고(경로 없이) 목록을 요청한 경우에는 아래에서 활동 목록을 돌려줍니다. */
      if (path === '/health' || (path === '/' && !paged)) return json({ ok: true, service: 'garmin-proxy-worker', version: 3, list: '/activities', relay: '/g' }, 200, h);
      if (path.startsWith('/g/')) return relayAny(env, path.slice(2), url.searchParams, h);          /* 건강 데이터·활동 원본 파일 등(허용 목록) */
      if (path === '/activities' || path === '/') {
        /* 받은 값은 검사해서 정해진 항목만 가민으로 넘깁니다 */
        const q = new URLSearchParams();
        const int = (k, d, lo, hi) => { const v = parseInt(url.searchParams.get(k) || '', 10); return String(Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d); };
        q.set('start', int('start', 0, 0, 100000));
        q.set('limit', int('limit', 20, 1, 100));
        for (const k of ['startDate', 'endDate']) { const v = url.searchParams.get(k); if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) q.set(k, v); }
        const at = url.searchParams.get('activityType'); if (at && /^[a-z_]{1,40}$/.test(at)) q.set('activityType', at);
        return relay(await garminGet(env, LIST_PATH + '?' + q), h);
      }
      const m = /^\/activity\/(\d{1,20})$/.exec(path);                               /* 활동 하나의 상세(요약 값이 summaryDTO 안에 들어 있음) */
      if (m) return relay(await garminGet(env, '/activity-service/activity/' + m[1]), h);
      return json({ error: 'not found' }, 404, h);
    } catch (e) {
      return json({ error: 'upstream', stage: e && e.stage || 'network', detail: String(e && e.message || e) + (e && e.body ? ' :: ' + e.body : ''), status: e && e.upstream || 0 }, 502, h);
    }
  }
};
