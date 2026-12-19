# 운동 코치 (웹/PWA)

멀티스포츠 운동 · 회복 · 건강 기록 분석용 웹앱입니다. 앱 본체는 `index.html`, 안드로이드 앱 래퍼는 별도 저장소 `workoutcoachapp`에 있습니다. 두 HTML은 같은 버전으로 유지합니다.

## 로컬 실행
`python -m http.server 8000` 실행 후 `http://localhost:8000/`으로 접속합니다.
Chart.js 및 Leaflet은 로컬 `vendor/`에서 먼저 로드합니다. 오프라인에서는 한 번 열린 화면 및 기존 그래프를 표시하지만 지도 배경 타일, 실시간 동기화·날씨·외부 AI는 인터넷이 필요합니다.

## 검증
- `node tests/regression.mjs`: 데이터 병합·분류·백업 병합과 JS 구문 검사
- `python -m pip install playwright && python -m playwright install chromium`
- `python tests/smoke.py`: 모바일 화면, 오프라인 파일, 중복 기록, 백업 복원과 모의 Health Connect 시험

## 기록 보존
가민·코로스·Health Connect 원본은 출처별로 따로 유지하고, 중복으로 판단된 기록은 숨김 목록에 보관합니다. 이미 잘못 덮어쓰인 과거 기록은 자동 복구되지 않으므로 원본 기록을 다시 동기화하세요.
JSON 백업에는 숨긴 운동의 요약도 들어가지만 연결 키, IndexedDB의 고해상도 그래프 및 GPS 경로는 제외됩니다. 원본 FIT 등의 파일을 별도로 보관하세요. 실계정·실기기 연동은 실제 기기에서 확인해야 합니다.
