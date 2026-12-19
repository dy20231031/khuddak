# 네트워크 장애에 대비한 후딱 소스 보관

평가 전에 준비한 노트북의 실행 폴더와 별도로, 개발 PC에 같은 커밋의 소스 ZIP을 남긴다. 발표 중에는 실행 중인 서비스를 먼저 유지한다. ZIP에는 실행 환경과 업무 데이터가 없다. [현장 제출 안내](session1-field-notices.md)에 따른 16:20 제출 항목은 서비스 주소, 코드 저장소 링크, 발표 자료 링크다. ZIP 생성은 제출·배포·외부 전송을 수행하지 않는다.

## 커밋 단위로 만들기

Python 3.13과 로컬 Git 객체가 있는 개발 PC에서 실행한다. Git 2.52와 Node 24로 검사했다. 저장소 루트에서 현재 커밋과 변경 사항을 확인한다. 보관할 변경은 해당 커밋에 이미 들어 있어야 한다. 스테이징과 작업 폴더의 수정본은 읽지 않는다.

```powershell
git status --short --branch
git rev-parse HEAD
python -B deploy/package-source.py
python -B deploy/package-source.py --verify
```

기본 위치는 Python이 선택한 사용자 임시 폴더다. 보관본의 경로와 SHA-256은 다음과 같이 로컬에서 확인할 수 있다. 임시 폴더는 운영체제가 정리할 수 있다. 유지해야 할 때는 두 명령에 모두 `--directory`와 이미 존재하는 저장소 밖의 비공유 로컬 폴더를 지정한다. 동기화 폴더와 네트워크 드라이브는 피한다.

```powershell
$sourceDir = python -B -c "import tempfile; print(tempfile.gettempdir())"
$revision = (git rev-parse HEAD).Substring(0,12)
$file = Join-Path $sourceDir "khuddak-source-$revision.zip"
Get-FileHash -LiteralPath $file -Algorithm SHA256
```

같은 커밋은 파일 순서와 시각을 고정해 동일한 바이트로 저장한다. 기존 파일은 덮어쓰지 않는다. `--verify`는 ZIP을 풀지 않고 현재 커밋에서 다시 만든 바이트와 처음부터 끝까지 대조한다. 불일치하면 해당 보관본을 쓰지 말고 다른 빈 로컬 폴더에서 다시 만든다. 다른 PC에서는 미리 따로 적어 둔 전체 SHA-256과 비교한 뒤 빈 폴더에 푼다. 내부 `khuddak/SOURCE-MANIFEST.json`에는 전체 커밋 번호와 각 파일의 SHA-256이 있다. 명세만으로 작성자를 인증할 수는 없다.

## 포함 범위와 검사

- `deploy/package-source.py`의 `REQUIRED`, `FIXED`, `CODE`가 포함 기준이다. 실행·웹 빌드 설정, 잠금 파일, 운영 안내, 합성 예시와 생성기, 지정한 폴더의 소스와 검사 코드가 대상이다. 새 실행 폴더나 소스 확장자를 도입하면 기준을 함께 갱신하고 보관본에서 빌드를 확인한다.
- `.git` 이력, 환경 파일과 접근 코드, TLS 파일, DB·사진·전표 원본, 생성한 합성 파일, 캡처, 개인별 경로, 가상환경·패키지·모델·캐시, `web/dist`는 보관 대상에서 제외한다. 별도 현장 자료 검증 기록 등 일부 문서는 링크만 남을 수 있다.
- 일반 파일만 읽고 링크, 중복 이름, 허용 크기 초과, 비텍스트 입력, 자주 쓰이는 비밀값·개인 경로 패턴이 감지되면 중지한다. 특정 검사의 합성 값만 예외로 처리한다. 자동 검사는 모든 개인정보나 임의의 비밀값을 찾을 수 없다. 실제 원본이나 고객 정보는 소스에도 넣지 않고 공유 전에는 포함 파일과 별도의 Git 이력도 직접 검토한다.
- `node --disable-warning=ExperimentalWarning --test test/package-source.test.mjs`는 임시 Git 저장소와 합성 파일로 수정본 제외, 허용 범위, 재현성, 손상·민감 정보·링크 차단을 검사한다. 이 검사에는 Git과 Python이 필요하다.

## 평가 전에 준비할 것

| 환경 | 미리 준비한 경우 할 수 있는 일 |
|---|---|
| 평가 노트북 | 동일한 커밋의 웹 빌드, Node 24, 실제로 확인한 실행 프로필과 전용 데이터 폴더가 있으면 로컬 로그인·직접 입력·합성 대조·검수·엑셀을 이어갈 수 있다. |
| OCR을 쓸 노트북 | Python 3.13 가상환경에 `vision/requirements.txt`를 설치하고 탐지·방향·한국어 인식 모델을 미리 준비한다. 모델과 Python 패키지는 ZIP에 없다. |
| 초기 상태의 새 PC | ZIP만으로 완전 오프라인 설치가 불가능하다. 온라인 준비 시간이나 운영체제·CPU에 맞는 별도 런타임, pnpm 11과 모든 의존성, Python 패키지와 모델이 필요하다. Docker 빌드에도 기반 이미지와 다운로드가 필요하다. |

[설치와 실행](deployment.md), [로컬 OCR](../vision/README.md)을 따라 네트워크가 있는 준비 시간에 웹 빌드, Python 설치와 모델 준비를 마친다. 노트북에서 다음 순서로 연습한다. 합성 파일 생성은 Windows의 맑은 고딕과 Pillow를 사용하며 같은 상위 폴더의 `demo-samples`를 갱신한다. 전용 연습 폴더를 쓴다.

```powershell
.\.venv\Scripts\python.exe vision/worker.py --prepare
node demo/generate.mjs --ocr
node --disable-warning=ExperimentalWarning web/e2e/rehearsal.mjs --ocr
node --disable-warning=ExperimentalWarning web/e2e/resilience.mjs
```

브라우저 검사는 로컬 Edge와 설치된 웹 개발 의존성을 사용한다. 평가 직전에 다른 PC에서 복사한 가상환경이나 캐시에 의존하지 않는다. 발표할 기기에서 준비된 빌드와 합성 파일로 고립된 두 브라우저 세션을 연습한다.

## 네트워크가 끊겼을 때

1. 이미 실행 중인 평가 노트북에서는 같은 로컬 주소를 유지한다. 재시작해야 하면 [기존 프로필과 데이터 폴더](deployment.md)를 그대로 사용한다. 평가용 폴더와 제출용 영속 볼륨을 섞지 않는다. 재시작 후 로그인하고 월별 내역과 저장한 검토 기록을 확인한다.
2. 별도의 합성 연습본은 준비된 실행 폴더에서 `python -B deploy/local.py`로 시작한다. 이 명령은 루프백과 `local` 프로필을 사용하고 사내 LLM을 끈다. 기본 포트는 8787이다. 다른 서버와 포트를 겹치지 않게 한다. 평가 프로필의 사진·계정·기록이 자동으로 옮겨지지 않는다.
3. 같은 실행 설정을 가진 다른 터미널에서 `node --disable-warning=ExperimentalWarning deploy/check.ts`로 웹과 세션 보호를 확인한다. 상태 검사에는 OCR·모델 테스트가 포함되지 않는다. 접근 코드가 보이는 콘솔과 파일은 화면 공유에서 제외한다.
4. 공통 HTTPS 접속이 끊기면 노트북의 별도 브라우저 프로필에서 사원과 관리자 역할을 나눈다. 휴대폰 실기기 검증과 구분한다. 로컬 OCR 실패 시 사진과 입력을 유지하고 직접 입력으로 전환한다. 합성 예시는 모의 판독으로 설명한다. [장애 복구 순서](rehearsal.md)를 따른다.
5. 사내 모델은 오프라인 복구에 필요하지 않다. 개발 중 호출하지 않는다. 최종 평가에서 지정된 사내 Wi-Fi가 복구됐을 때만 별도 환경 변수 설정과 동의를 확인한 뒤 관리자가 비식별 금액 한 건을 직접 요청한다. 단순 판독의 추론은 끄고 제한 시간 90초, 자동 재시도 금지를 유지한다.
