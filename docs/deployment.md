# 공통 서버 실행과 시연 점검

PC와 휴대폰이 같은 HTTPS 주소로 접속하면 같은 사번의 내역을 공유한다. 웹과 API는 `integration/start.ts`에서 함께 실행한다. 직접 TLS를 처리하므로 외부에서는 HTTPS 포트 하나만 사용한다. 개발용 `server/src/index.ts`와 Vite 개발 서버는 외부에 노출하지 않는다.

## 실서버 응답 확인

일반 리허설과 별도로 팀 노트북에서 `deploy/erp-check.cmd`를 실행한다. 로컬 전용 포트, 별도 데이터 폴더와 임시 화면 빌드를 사용한다. [관리자 연결 설정](admin-connections.md)에 검증과 적용 차이를 정리했다. 기본 실행, `deploy/local.py`, 제출 서버는 관리자 연결 요청을 차단한다.

## 실행 환경

| 항목 | 로컬 연습 | 제출용 합성 환경 | 최종 평가 노트북 |
|---|---|---|---|
| `KHUDDAK_PROFILE` | `local` 또는 생략 | `submission` | `evaluation` |
| 기본 주소 | 이 PC의 `http://127.0.0.1:8787` | HTTPS 필수 | 이 PC에서 연습과 동일, 다중 기기는 HTTPS |
| 저장소 | 사용자별 Khuddak/local | 비어 있는 전용 영속 볼륨의 절대 경로 | 사용자별 Khuddak/evaluation |
| 조직·프로젝트 | 합성 | 합성 | 합성 |
| 계정표 | 선택 | 외부 파일 거절 | 선택 |
| 사내 LLM | 꺼짐 | 꺼짐 | 최종 평가 설정과 사람이 확인한 단건 요청만 허용 |
| 엔서 | 선택 | 선택 | 선택 |

엔서는 기본으로 꺼져 있다. 실행 전 환경 변수 `KHUDDAK_ENSWER`에 `1`을 설정하면 기존 영수증 DB를 조회하는 기능이 켜진다. Compose에도 이 설정만 전달할 수 있다. 이를 바꿔도 실제 ERP나 사내 LLM 연결은 활성화되지 않는다.

**제출 서버는 합성 자료 전용으로 운영한다.** 서버가 사용자의 업로드를 실제 영수증과 합성 영수증으로 자동 구분하지는 못한다. 원본·개인정보·사내 키·회사 계정표를 이 환경에 넣지 않는다. 서버마다 데이터 폴더를 분리한다. 각 폴더에는 한 번에 한 프로세스만 쓸 수 있다.

## 연습 노트북에서 시작

Node 24, pnpm 11, Python 3.13을 사용한다. 저장소 루트의 PowerShell에서 실행한다. 모델은 연습 전에 한 번 준비한다. [로컬 인식 안내](../vision/README.md)를 참고한다.

```powershell
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r vision/requirements.txt
.\.venv\Scripts\python.exe vision/worker.py --prepare
node --disable-warning=ExperimentalWarning integration/start.ts
```

다른 터미널에서 같은 환경 변수를 설정하고 다음 명령으로 상태를 확인한다.

```powershell
node --disable-warning=ExperimentalWarning deploy/check.ts
```

상태 검사는 인증 서버 확인, 초기 세션, 비로그인 영수증 접근 거절, 첫 화면 및 JS·CSS 응답을 확인한다. 사내 LLM과 OCR을 호출하거나 영수증을 저장하지 않는다. OCR·다운로드·권한 검증은 별도 리허설에서 진행한다.

첫 실행 때 서버가 콘솔에 출력하는 경로의 `access.json`에 사원별 코드와 관리자 코드가 생성된다. 운영자는 본인에게 해당하는 코드만 개별 전달한다. 사원은 사번과 코드로, 관리자는 관리자 전용 코드로 접속한다. 같은 사번과 코드로 각 기기에서 따로 로그인한다. 서버 재시작 후 다시 로그인하면 기존 내역을 확인할 수 있다. 접근 코드나 파일 내용을 이슈·로그·스크린샷에 올리지 않는다.

## 같은 HTTPS 주소 사용

공개 전에는 로컬 검증만 수행한다. 외부 공개, 방화벽 변경, 유료 인프라, 실제 자료 업로드는 승인받은 범위에서만 진행한다. 두 기기가 신뢰하는 인증서와 해당 인증서에 포함된 호스트 이름을 사용한다. 운영 환경의 인증서 파일은 저장소 바깥에 두며 실행 계정에만 읽기 권한을 준다.

| 환경 변수 | 값 |
|---|---|
| `KHUDDAK_PUBLIC_ORIGIN` | HTTPS 주소 전체. 기본 443 이외의 포트는 포함하고 하위 경로·검색 조건은 제외 |
| `KHUDDAK_TLS_CERT` | PEM 서버 인증서와 중간 인증서 체인 파일 경로 |
| `KHUDDAK_TLS_KEY` | 해당 PEM 개인키 파일 경로 |
| `KHUDDAK_TLS_CA` | 상태 검사기에서 별도 신뢰 루트가 필요한 경우에만 지정. 클라이언트 신뢰 설정은 별도 |
| `KHUDDAK_BIND` | 기본 127.0.0.1. 네트워크 공유가 승인되면 서버의 지정 IP만 사용 |
| `KHUDDAK_PORT` | 서버가 실제 수신하는 포트. 기본 8787 |
| `KHUDDAK_DATA_DIR` | 영속 볼륨 경로. 제출 환경은 절대 경로가 필수 |
| `KHUDDAK_PYTHON` | 별도 Python 경로. 생략하면 저장소의 .venv와 시스템 Python 순으로 확인 |

아래는 운영자가 준비한 환경 변수로 시작하는 예시다. 기본 값은 루프백이다. 다른 기기에서 접근하려면 승인된 내부 주소와 접근 범위를 적용한다. 공개 주소와 실제 포트가 다를 때는 TLS를 유지하는 TCP 포트 매핑을 사용한다. 서버는 설정된 Host와 Origin을 확인하고 HTTPS 쿠키에는 Secure를 설정한다. HTTP로 변환하는 프록시나 브라우저의 인증서 경고 무시는 지원하지 않는다.

```powershell
$env:KHUDDAK_PROFILE = 'submission'
$env:KHUDDAK_PUBLIC_ORIGIN = 'https://localhost:8443'
$env:KHUDDAK_PORT = '8443'
$env:KHUDDAK_TLS_CERT = Read-Host 'PEM 체인 절대 경로'
$env:KHUDDAK_TLS_KEY = Read-Host 'PEM 개인키 절대 경로'
$env:KHUDDAK_DATA_DIR = Read-Host '제출용 영속 폴더 절대 경로'
node --disable-warning=ExperimentalWarning integration/start.ts
```

휴대폰으로 검사할 때는 휴대폰과 PC에서 **동일한 공통 주소**를 연다. 휴대폰의 localhost는 휴대폰 자체를 가리킨다. 두 기기에서 인증서 경고 없이 로그인되는지 확인한다. 촬영은 기기 기본 사진 선택기를 사용한다. 카메라 사용을 허용하고 직접 촬영이 제공되지 않으면 사진 파일 선택이나 직접 입력을 이용한다.

## 단일 인스턴스 컨테이너

[Dockerfile](../Dockerfile)에서 웹 빌드와 인식 모델 준비를 수행하고 통합 서버만 실행한다. [Compose 설정](../deploy/compose.yaml)은 기본적으로 호스트 루프백 8443에 컨테이너 8787을 연결한다. 영속 볼륨은 `/data`이며 실행 사용자는 UID/GID 10001이다. 인증서는 읽기 전용으로 연결한다. 외부 바인딩은 승인된 호스트에서만 `KHUDDAK_PUBLISH_IP`와 `KHUDDAK_PUBLISH_PORT`로 명시한다. 최종 사용자 주소는 `KHUDDAK_PUBLIC_ORIGIN`과 일치해야 한다.

인증서와 개인키 파일 경로, 공통 HTTPS 주소를 환경 변수로 준비한 뒤 Docker가 있는 승인된 환경에서 다음을 수행한다. 컨테이너의 실행 계정이 읽을 수 있도록 인증서와 개인키의 권한을 설정한다. 기본 구성은 Node가 신뢰하는 인증서를 사용한다. 별도 신뢰 루트가 필요하면 CA 인증서도 읽기 전용으로 연결하고 컨테이너 내부의 `KHUDDAK_TLS_CA`에 경로를 설정한다. 빌드에는 패키지와 모델 다운로드용 네트워크가 필요하다.

```powershell
docker compose -f deploy/compose.yaml config --quiet
docker compose -f deploy/compose.yaml build
docker compose -f deploy/compose.yaml up -d
docker compose -f deploy/compose.yaml exec khuddak node --disable-warning=ExperimentalWarning deploy/check.ts
docker compose -f deploy/compose.yaml ps
```

실행 중인 폴더 전체를 유지한다. `khuddak.sqlite`, 사진 `uploads/`, 검토 기록 `review.sqlite`, 환경 구분과 잠금 `instance.sqlite`, `access.json`과 다른 영속 파일이 포함된다. 복제본은 한 대만 유지한다. 이전 인스턴스를 종료하고 백업한 뒤 같은 볼륨으로 새 버전을 시작한다. 볼륨을 지우는 종료 명령은 사용하지 않는다. 비정상 종료 후 SQLite의 작업 파일을 임의로 지우지 않는다.

## 평가 노트북과 실패 대응

- 평가 노트북에서는 `KHUDDAK_PROFILE=evaluation`을 설정한다. 사내 모델은 최종 평가 때만 지정된 Wi-Fi에서 사용한다. `KHUDDAK_LLM_PROVIDER=onsite`, `KHUDDAK_FINAL_EVALUATION=1`, `KHUDDAK_LLM_MODEL=qwen3.5:27b`와 행사에서 제공한 기본 URL 및 키를 각각 `KHUDDAK_LLM_BASE_URL`, `KHUDDAK_LLM_API_KEY`에 환경 변수로 주입한다. URL은 OpenAI 호환 기본 경로까지 지정한다. 실제 주소와 키는 파일과 명령 기록에 남기지 않는다.
- 사람이 비식별 금액 한 건을 확인한 뒤 요청한다. 생각 과정은 끄고 요청 제한은 90초로 둔다. 실패 시 자동 반복하지 않는다. 기존 로컬 판독값과 수동 검토로 시연을 이어간다.
- 연결 문제는 상태 검사, 서버 주소·인증서·두 기기의 네트워크, 로그인 순으로 확인한다. 공통 주소가 막히면 평가 노트북에서 두 개의 분리된 브라우저 세션으로 전환한다. 이 경우 실제 휴대폰 연결은 미검증으로 남긴다.
- 실기기 확인 순서는 사원 A 모바일 등록, 같은 사원 PC 재조회, 사원 B 로그인 및 A 자료 미노출, 관리자 월별 통합 조회 및 확인 저장, 엑셀 재열기, 서버 재시작 후 재로그인과 기록 재조회다.

## 로컬 재현

OpenSSL이 설치된 검증 PC에서 아래 검사를 실행한다. 테스트는 루프백에 임시 인증서를 만들고 운영 키를 사용하지 않는다. 인증서가 없는 환경에서 TLS 검사가 건너뛰어지지 않았는지 결과의 skipped를 확인한다.

```powershell
$env:KHUDDAK_TEST_BUNDLE = '1'
node --disable-warning=ExperimentalWarning --test test/deployment.test.mjs
```

개발 PC에서 실제 웹 빌드와 임시 HTTPS 서버로 확인한 범위는 브라우저 파일, 독립 HTTP 세션, 사원 접근 제한, 세션 만료, 재시작 후 데이터·사진·검수 이력, 제출 모드 모델 차단이다. Docker 이미지 실행, 외부 공통 주소 및 실물 휴대폰 카메라는 별도 환경에서 확인해야 한다.
