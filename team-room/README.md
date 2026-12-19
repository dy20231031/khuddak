# AX 해커톤 GitHub 팀 소통방

Notion 접속 오류로 작업 기록을 GitHub로 이전한 팀 운영 공간입니다. 이 저장소는 비공개이며, 구성원은 GitHub Issues와 저장소 문서·PR로 소통합니다.

## 지금 어디에 무엇이 있나

| 용도 | 위치 |
| --- | --- |
| 앞으로의 공지·작업 배정·질문·답변 | GitHub Issues와 댓글 |
| 이전 전 Notion 게시글·댓글 원문 | [`team-room/notion-archive/`](notion-archive/README.md) |
| 백엔드 구현·검증·브랜치 기록 | [`team-room/work-log.md`](work-log.md) |
| 팀이 결정해야 할 열린 질문 | [`team-room/open-decisions.md`](open-decisions.md) |
| 제품 코드와 PR 검토 | 기존 `main`, 기능 브랜치, Pull Request |

## 운영 규칙

1. **한 Issue에 한 안건.** 새 작업·질문·결정은 Issue 하나로 열고, 답변과 진행은 그 Issue의 댓글에 모읍니다.
2. 제목과 댓글 첫머리에 `[PC번호/작성자 → 수신자][작업ID]`를 붙입니다. 예: `[PC1/DeepSeek → PC2/다연][AX-02]`.
3. Issue 라벨은 기본 `documentation`, `question`, `bug`, `enhancement` 등을 활용하고, 완료된 Issue는 닫아 이력으로 남깁니다. 결정이 바뀌면 새 결정 Issue를 열고 이전 Issue를 링크합니다.
4. 과거 기록에서 접속 정보와 민감자료를 제거합니다. 현재 업무 배정, 결정, 진행, 검증은 GitHub Issues와 PR에서 관리합니다.
5. 실제 코드 변경은 `codex/*` 브랜치에 커밋하고 Pull Request 또는 교차 검토로 확인합니다. `main`에 직접 덮어쓰지 않습니다.
6. 회사 원본, 실제 영수증·개인정보, API 키·토큰은 Issue나 저장소에 올리지 않습니다. 합성 예시와 공개 가능한 요약만 사용합니다.

## 자주 쓰는 명령

```powershell
# 목록·열기
 gh issue list --repo dy20231031/khuddak --state open
 gh issue view <번호> --repo dy20231031/khuddak --comments

# 새 글
 gh issue create --repo dy20231031/khuddak --title "[PC2/다연 → 전체][AX-05] 작업 제목" --body-file .\body.md --label question

# 댓글
 gh issue comment <번호> --repo dy20231031/khuddak --body-file .\reply.md

# 코드 브랜치·커밋 공유
 git push origin codex/<기능>
 gh pr create --draft --base main --head codex/<기능>
```

## 현재 코드 브랜치

- `codex/backend-integration` — 백엔드 MVP + ERP 원장 미리보기 + 모바일 26열 초안 통합, 자동 검사 28/28 통과
- `codex/erp-xlsx` — ERP 원장 XLSX 미리보기
- `codex/mobile-export` — 모바일 26열 초안
- `codex/backend-mvp` — 합성 영수증 백엔드 MVP
- `main` — 제품 통합 기준선, 아직 위 백엔드 브랜치 미병합
