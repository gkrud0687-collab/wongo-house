# 원고 하우스 (1차)

4명의 웹소설 작가가 한컴 한글로 쓴 글자수를 집 모양 화면에서 서로 보여 주는 Windows 프로그램입니다.

## 1차에 들어간 것
- 캐릭터 고르기(2×2 카드, 이름은 직접), 다른 PC 연결(연결 비밀번호)
- 4층 집 화면: 접속하면 앞벽이 열림, 시간대 하늘(PC 시계 6·17·19시), 2명 이상 쓰면 불 켜짐
- 한글 글자수 연동(글자 햄찌 방식, 3초마다), 하루 목표(공백 포함)와 달성 공유, 작업 시간
- 쪽지: 전체·개별, 답장(전체 쪽지 답장은 모두에게, 받은 쪽지는 내 우편함에서만 지움), 최근 20개
- 모니터 가운데 알림(키보드 안 빼앗음, 마우스 있는 모니터), 한글 타자 중이면 손 멈춘 뒤 3분 뒤에
- 설정: 이름·목표·소리·창 고정·한글 연결 확인·다른 PC 연결·업데이트 확인·문제 알려 주기
- 자동 업데이트(GitHub Releases, 끌 때 설치), 테스트 판(따로 저장·따로 업데이트·시험 도구)

## 폴더
| 폴더·파일 | 하는 일 |
|---|---|
| main.js | 프로그램 시작, 집 창·알림 창, 알림 미루기, 업데이트, 진단 파일 |
| preload.js | 화면과 main.js 사이 다리 |
| src/main/hwp.js | 한글 글자수 읽기 (글자 햄찌 main.js에서 옮김) |
| src/hwp/ | 글자 세기·파일 읽기(core.js), 한글 연결(hwp-bridge.ps1, ASCII만) |
| src/house/ | 집 화면: Firebase 공유, 캐릭터, 쪽지, 설정, 시험 도구 |
| src/notify/ | 모니터 가운데 알림 창 |
| config/settings.json | 바꿀 수 있는 숫자 (시간대, 3분 미루기, 목표 범위 등) |
| config/firebase.real.json / firebase.test.json | Firebase 웹 앱 설정값 (진짜 판 / 테스트 판) |
| config/release.json | 업데이트 파일을 올릴 GitHub 저장소 |
| firebase-rules.json | Firebase 실시간 데이터베이스 규칙 (두 프로젝트 모두에 붙여 넣기) |

## 만들기
```
npm install
npm run start:test      # 개발 중 실행 (테스트 판)
npm run dist:test       # 테스트 판 설치 파일 → release/test/
npm run dist            # 진짜 판 설치 파일 → release/real/
npm run release:test    # 테스트 판을 만들고 GitHub에 올림 (GH_TOKEN 필요)
```
Linux에서도 Wine 없이 설치 파일을 만들 수 있습니다(scripts/patch-nsis.cjs, 꼬물이 마을과 같음).

## Firebase 데이터 모양
- floors/{attic|bedroom|living|study} = uid (층 주인, 한 번만 차지)
- users/{uid} = { name, floor, goal, linked }
- presence/{uid}/{PC번호} = { at, st: writing|thinking|stopped } (끄거나 끊기면 지워짐)
- days/{날짜}/{uid} = { goal, dev: { PC번호: 그 PC에서 쓴 글자수 }, doneAt } — PC 2대면 더해서 보여 줌
- mail/{받는 uid}/{쪽지번호} = { from, all, text, ts }
