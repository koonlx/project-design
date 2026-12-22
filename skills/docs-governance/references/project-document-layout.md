# 프로젝트 문서 구조 기준

새 프로젝트의 문서 구조를 정하거나 사용자가 이 구조를 명시적으로 선택했을 때 적용한다. 저장소가 이미 정한 문서 구조를 사용자가 바꾸라고 하지 않았다면 유지한다. 이 구조를 채택하면 `docs/` 바로 아래에는 지정된 네 폴더 외에 다른 폴더를 만들지 않는다.

```text
docs/
├── PROJECT.md                 # 프로젝트와 문서 owner 진입점
├── product/                   # 승인된 제품·기술 현재 정본
│   ├── README.md
│   ├── verification.md
│   ├── project/                # 업무 도메인·요구사항·규칙
│   │   ├── README.md
│   │   └── <business-domain>/
│   └── architecture/           # 기술 도메인과 구현 사실
│       ├── README.md
│       └── <technical-domain>/
├── work/                       # 진행 중인 작업과 보존하는 작업 기록
│   ├── <task>/
│   │   ├── README.md
│   │   ├── project/
│   │   ├── architecture/
│   │   └── changes.md
│   └── records/                # 종료된 Work Record와 증거
├── adr/                        # 승인된 장기 결정
│   └── README.md
└── ops/                        # 배포와 반복 운영 절차
```

`PROJECT.md`는 저장소 경계, 읽기 순서, 문서 owner를 안내한다. 제품·아키텍처 사실을 복사하지 않는다. `AGENTS.md`는 실행·권한 경계를 맡고 프로젝트 지도에 연결한다.

## 정본 domain

- `product/project/<business-domain>/`은 해당 domain의 사용자 결과, 업무 용어, 요구사항, 규칙, 인가 정책, 예외와 수용 기준을 소유한다. account, membership, ledger, employee, workplace, work-log, settlement 등이 예다.
- `product/architecture/<technical-domain>/`은 확인된 시스템 경계, component, 통신, 상태, 자료, 보안 집행과 기술 구현 사실을 소유한다.
- 인증 정책은 account 업무 domain에 두고 token 검증·session 구현은 architecture/security에 둔다. 인가 정책은 관련 업무 domain에 두고 API·DB·realtime 집행은 architecture/security에 둔다.
- HTML, JSON, PNG 등 다이어그램 산출물은 프로젝트 지침과 `system-architecture-design`을 따라 정본 architecture owner 옆이나 작업 중인 architecture 폴더에 둔다. 과업에 필요하지 않은 다이어그램 형식을 강제하지 않는다.

## 진행 중인 작업과 정착

프로젝트의 Work Record 기준에 해당하는 주요 설계·구현 작업은 `docs/work/<task>/`에 둔다. 검토자가 업무 변화와 기술 변화를 구분할 수 있게 `project/`와 `architecture/` 폴더를 모두 둔다. 한쪽에 변화가 없으면 README에 `not_applicable`이라고 적고 내용을 만들지 않는다. `changes.md`에서 변경과 정착 상태를 추적한다.

작업 폴더에는 domain별 변경분과 현재 정본 링크를 기록한다. 정본 문서 전체를 복사하지 않는다. 제안, 승인, 구현, 검증, 정착 상태를 서로 구분한다. 종료할 때는 다음을 수행한다.

1. 최신 정본 owner와 각 변경분을 대조한다. 오래된 snapshot이 최신 변경을 덮지 않게 한다.
2. 승인된 제품 요구·규칙을 `product/project/<domain>/`에 정착한다. 구현이 끝나지 않았으면 승인·계획 상태도 함께 표시한다.
3. 코드·설정·관련 증거가 뒷받침하는 현재 아키텍처 사실만 `product/architecture/<technical-domain>/`에 정착한다. 승인됐지만 미구현인 기술 설계는 목표 설계 상태로 구분한다.
4. `changes.md`와 종료 Work Record에 정본 수정 경로, 구현 파일, 결정, 검증 결과와 남은 범위를 연결한다.
5. 여러 작업에 오래 영향을 주는 승인 결정은 `adr/`, 배포와 반복 가능한 운영 절차는 `ops/`에 둔다.

진행 중 작업 폴더와 종료 Work Record는 단계가 다르다. 정본 정착만으로 증거를 삭제하거나 옮기지 말고 저장소의 이력·증거 보존 규칙을 따른다.
