# 명세 형식

diagram kit 명세는 JSON 한 파일(`<이름>.diagram.json`)이다. 한 파일에 여러 보기를 두고, 노드·그룹의 `drill`로 한 단계 안의 보기를 잇는다(누르면 깊이가 늘고 뒤로 가기로 돌아온다). 전체 예시는 [`assets/examples/basic.diagram.json`](../assets/examples/basic.diagram.json)이다.

```bash
node <skill-root>/scripts/diagram.mjs all <명세.json> [출력.html] [--views a,b] [--scale 2] [--out 폴더]
```

`build`(HTML만), `check`(검사만, 오류가 있으면 종료 코드 1), `png`(그림만)도 따로 쓸 수 있다. PNG 이름은 `<html 이름>-<보기 id>.png`다. 테마는 다크 한 가지다. Chrome 경로는 `CHROME` 환경변수로 바꾼다.

## 맨 위

| 필드 | 뜻 |
| --- | --- |
| `project` | 머리 위 작은 줄 |
| `title` | 문서 제목 |
| `summary` | 제목 아래 한두 문장 |
| `status` | 설계 상태: `current` 현재 구현 · `target` 승인된 목표 · `unlinked` 구현됨·앱 경로 미연결 · `unverified` 검증 전 · `proposal` 제안·승인 전. 개발·테스트·스테이징·운영 환경 이름에 재사용하지 않는다 |
| `views` | 보기 목록. 첫 보기가 처음 열린다 |

## 보기 공통

| 필드 | 뜻 |
| --- | --- |
| `id` | 보기 내부에서 쓰는 고유 영문 식별자. `drill` 연결·명세 참조·PNG 이름에 쓴다 |
| `route` | 이 보기로 직접 열리는 안정된 URI 경로. 소문자 영문·숫자·하이픈을 `/`로 나눈다(예: `system/client/composer/save`). 새 명세에는 명시한다 |
| `type` | `graph`(기본) · `sequence` · `erd` · `code` |
| `title` | 경로 표시와 PNG 제목 |
| `tab` | 탭 이름(없으면 `title`) |
| `nav` | `false`면 탭에 없고 `drill`로만 들어간다. 기본값/`true`는 탭에 보인다. 같은 보기를 `drill`로도 열 수 있다 |
| `question` | 이 그림이 답하는 질문 한 문장 |
| `caption` | 그림 위 설명 한두 문장 |
| `notes` | 그림 아래 조건·예외·미검증 목록 |
| `status` | 이 보기만 다른 상태일 때 |

## `graph`

```json
{
  "layout": { "colGap": 104, "rowGap": 80, "colGaps": { "2": 160 }, "rowGaps": {} },
  "groups": [{ "id": "device", "label": "Development · mobile device", "badge": "Mobile OS", "kind": "device", "parent": null, "drill": "client" }],
  "nodes": [{ "id": "localdb", "label": "SQLite DB", "sub": "계정별", "kind": "store", "group": "device", "col": 2, "row": 1, "drill": "erd", "state": "planned" }],
  "edges": [{ "from": "app", "to": "api", "label": "로그인", "protocol": "HTTPS · JWT", "style": "call" }]
}
```

- **그룹** `kind`: `device` · `cloud` · `server` · `os` · `compute` · `store`. `kind`는 패널의 시각 분류이며 provider·환경·서비스 종류를 대신하지 않는다. 구성원(노드의 `group`, 하위 그룹의 `parent`)을 감싸는 상자를 도구가 계산한다. `label`에는 실제 경계·실행 위치를 쓰고, `badge`에는 provider나 리전 같은 짧은 보조 정보를 쓴다.
- 배포 환경은 한 환경만 나타내면 보기 제목·캡션에 명시한다. 여러 환경을 한 보기에서 비교하면 환경별 상위 group을 두고 label에 `development`, `test`, `staging`, `production` 등 실제 환경명을 쓴다. Provider와 environment를 한 단어·색으로 합치지 않는다. 예를 들어 `label: "Production · AWS account"`, `badge: "AWS"`로 구분할 수 있다. 환경별 실제 endpoint·계정·database가 다르면 자원 카드를 각각 둔다. 환경 간 선은 실제 공유·복사·배포 흐름이 있을 때만 그린다.
- 배포 환경은 현재 group label/badge 규칙으로 표기한다. 전용 JSON 필드와 자동 환경 누락 검사는 아직 없으므로, 환경 비교의 정합성은 요구 반영표와 PNG 확인에서 검토한다. 필요가 반복되면 typed 필드와 kit 검사를 별도 설계한다.
- 실행 경계 group은 실제 포함 관계만 나타낸다. 예: device → OS → app process/container → code components. Cloud에서는 account → region → 실제 network boundary(있는 경우) → service resource → runtime/function code 순으로 둔다. DB·bucket·queue 같은 자원은 함수 코드의 하위 계층으로 넣지 않고, 접근하는 resource node로 연결한다.
- `label`은 물리 장소·실행 경계·resource instance를 구체적으로 식별하고, `sub`는 역할·실행기·배포 artifact 같은 보조 정보를 적는다. `Lambda`는 service/runtime 이름, `summarize-report`는 배포된 function, handler는 code 책임처럼 서비스·resource·코드를 구별한다.

예를 들어 테스트용 서버가 별도 AWS 계정·리전·DB를 쓴다면 기기, 앱 프로세스, 계정, 리전, 함수 실행, DB를 실제 포함 관계로 나눈다.

```json
{
  "groups": [
    { "id": "device", "label": "iPhone", "badge": "development", "kind": "device" },
    { "id": "ios", "label": "iOS", "badge": "OS", "kind": "os", "parent": "device" },
    { "id": "client", "label": "Client app process", "badge": "test build", "kind": "compute", "parent": "ios" },
    { "id": "staging-account", "label": "Staging account", "badge": "AWS", "kind": "cloud" },
    { "id": "staging-region", "label": "us-east-1", "badge": "region", "kind": "cloud", "parent": "staging-account" }
  ],
  "nodes": [
    { "id": "feature", "label": "Report feature", "kind": "process", "group": "client", "col": 0, "row": 0 },
    { "id": "api", "label": "report-api", "sub": "API Gateway resource", "kind": "external", "group": "staging-region", "col": 2, "row": 0 },
    { "id": "function", "label": "build-report", "sub": "Lambda function", "kind": "process", "group": "staging-region", "col": 3, "row": 0 },
    { "id": "database", "label": "staging-reports", "sub": "RDS PostgreSQL", "kind": "store", "group": "staging-region", "col": 4, "row": 0 }
  ],
  "edges": [
    { "from": "feature", "to": "api", "label": "submit report", "protocol": "HTTPS · JSON" },
    { "from": "api", "to": "function", "label": "invoke", "protocol": "AWS service API" },
    { "from": "function", "to": "database", "label": "write result", "protocol": "SQL" }
  ]
}
```

여러 환경을 비교할 때는 각 환경의 계정·endpoint·DB를 별도 그룹과 자원으로 표현한다. 개발과 운영이 DB를 실제 공유하면 그 공유 연결을 그리고, 공유 여부를 모르면 확인 전까지 선을 만들지 않는다. 배지에 `AWS`가 보인다는 이유만으로 실제 서비스나 네트워크 구성을 가정하지 않는다.

- 한 보기의 `nav`와 `drill`은 함께 쓸 수 있다. 예를 들어 앱 카드는 `drill: "client-code"`로 그 안에서 들어가게 하고, 같은 `client-code` 보기에는 `nav: true`를 둬 탭에서도 바로 열 수 있다. `drill`은 계속 내부 `id`를 가리킨다. 탭은 현재 깊이 경로를 해당 보기의 시작점으로 바꾸며, 클릭 경로의 뒤로 가기는 유지된다.
- 주소에는 내부 `id` 대신 보기의 `route`를 쓴다. 주소 모양은 `#/system/client/composer/save`처럼 `#/` 다음에 전체 경로를 둔다. 각 보기의 `route`는 중복될 수 없고, 깊은 경로의 각 상위 경로는 실제 보기여야 하며 그 보기에서 다음 깊이 보기로 가는 `drill`이 있어야 한다. `check`는 이 조건과 경로 문법을 검사한다.
- `route`를 생략한 기존 명세는 내부 `id`를 기본 경로로 사용한다. 이전의 `#id/id` 깊이 링크도 계속 열 수 있지만, 새 명세에는 `route`를 명시해 내부 식별자를 바꾸어도 공유 링크가 유지되도록 한다. 한 보기가 여러 부모에서 열려도 주소는 그 보기의 대표 `route`를 쓰며, 브라우저 뒤로 가기는 실제로 들어온 이전 보기로 돌아간다.
- **노드** `kind`: `process`(기본, 처리·실행 코드) · `store`(영속 저장소) · `queue`(대기열·outbox) · `doc`(이동·보존 자료) · `external`(외부·OS 제공자, 회색 카드) · `actor`(사람). 모두 같은 카드이고 종류는 왼쪽 아이콘 타일로 구분한다.
  - `col`·`row`: 격자 칸(0부터). 같은 칸의 노드 폭이 맞춰진다. 칸 사이 간격은 `layout`과 라벨 폭으로 정해진다.
  - `state`: `planned`(점선 테두리, 그림자 없음) · `unverified`("검증 전" 꼬리표).
  - `drill`: 누르면 그 자리에서 확대되며 들어갈 보기 id. 카드가 "들어갈 수 있는 카드" 모양(겹친 뒷장, 파란 테두리, 오른쪽 원 `›` 단추)으로 바뀌고 폭·높이가 그만큼 커진다. 그룹에 달면 테두리가 파래지고 제목 옆에 "들어가기 ›" 칩이 붙는다. 상세가 없으면 달지 않는다. 모양이 "더 볼 것이 있다"는 약속이 되기 때문이다.
  - 드물게 `w`(폭 고정), `dx`·`dy`(미세 이동), `align`(`top`·`bottom`).
- **선** `protocol`: 경계(최상위 그룹)를 넘는 선은 필수다. 알약 왼쪽 칸에 고정폭 글꼴로 보인다(예: `HTTPS · OAuth`, `HTTPS · JSON`, `SQL`, `OS API`). 사람(actor)에서 나가는 선과 같은 그룹 안의 선은 적지 않는다.
- **선** `style`: `call`(기본) · `async`(커밋 뒤 비동기) · `return`(응답) · `dep`(의존·주입). `tone`: `accent` · `danger`. `both: true`는 양쪽 화살촉.
  - 면은 도구가 경로 비용으로 고른다. 꼭 정해야 할 때만 `fromSide`/`toSide`(`left`·`right`·`top`·`bottom`).
  - 통로를 직접 지정하려면 `via: [[col, row], …]`. 정수는 칸 가운데, `.5`는 칸 사이 통로 가운데다(예: `[2.5, 0.5]`).

## `code`

`code` 보기는 목표 구현 예시나 현재 구현의 근거 코드를 화면 안에 보여 준다. 코드 언어는 프로젝트에 맞춘다. 상위 카드의 `drill`로 열고 `nav: true`로 두면 탭에서도 바로 열 수 있다.

```json
{
  "type": "code",
  "status": "proposal",
  "snippets": [{
    "title": "확정 저장 UseCase",
    "path": "src/application/CommitConfirmedDraftUseCase · 제안 위치",
    "language": "typescript",
    "status": "proposal",
    "basis": "INTEGRATED-SCHEMA-CANDIDATE.md · 저장 전 초안에서 확정 업무 행까지",
    "code": "class CommitConfirmedDraftUseCase {\\n  // target example\\n}"
  }]
}
```

| `snippets` 필드 | 뜻 |
| --- | --- |
| `title` | 코드 조각의 책임 이름 |
| `path` | 실제 경로 또는 목표 파일 위치 제안. 존재하지 않는 파일은 `제안 위치`라고 표시한다 |
| `language` | 코드 글꼴/언어 표시(예: `swift`, `typescript`, `python`) |
| `status` | 이 조각의 상태. `current`·`target`·`proposal`·`unverified` 중 하나 |
| `basis` | 설계 근거가 있는 승인 문서·결정 ID |
| `code` | 보일 코드. 줄 번호는 kit이 만든다 |

각 code 보기에는 짧은 예시만 둔다. 이름이나 API가 승인되지 않았다면 `proposal`로 표시하고, 컴파일되거나 구현됐다고 주장하지 않는다. 한 화면을 넘게 길어지면 책임 단위로 여러 보기를 만들고 같은 함수의 작은 helper까지 그림에 늘어놓지 않는다.

## `sequence`

```json
{
  "participants": [{ "id": "database", "label": "Application database", "kind": "store", "zone": "device" }, { "id": "api", "label": "Remote API", "kind": "external", "zone": "cloud" }],
  "gap": 168,
  "steps": [
    { "call": ["feature", "localdb", "save(command)"] },
    { "frame": "tx", "label": "SQLite transaction", "over": ["localdb"], "owner": "local", "end": "COMMIT", "steps": [
      { "self": ["localdb", "업무 행 쓰기"] }
    ] },
    { "return": ["localdb", "feature", "저장 결과"] },
    { "frame": "alt", "branches": [{ "guard": "성공", "steps": [] }, { "guard": "실패", "steps": [] }] },
    { "note": "남는 상태\n다음 동작", "over": ["a", "b"], "tone": "danger" },
    { "divider": "COMMIT 이후" },
    { "async": ["localdb", "sync", "sync_outbox"], "activate": true },
    { "call": ["client", "api", "Fetch changes", "HTTPS · JSON"] }
  ]
}
```

- 메시지 값은 `[보내는 쪽, 받는 쪽, 라벨, 통신 방식]`이다. 참여자의 `zone`이 서로 다르면 네 번째 값이 필수다.
- 메시지: `call`(받는 쪽 활성 막대 열림) · `async` · `return`(보낸 쪽 막대 닫힘) · `self`. 모두 `tone`을 받는다. `call`에 `activate: false`를 주면 막대를 열지 않는다.
- 프레임 `frame`: `tx`(BEGIN … `end`) · `alt` · `opt` · `loop` · `par`. 분기는 `branches[].guard`. `over`는 안쪽 단계가 닿지 않는 참여자까지 넓힐 때만. `owner`: `local`(기본) · `remote` · `server`로 tx 색을 고른다.
- 참여자 간격은 라벨 폭에 맞춰 자동으로 넓어진다.

## `erd`

```json
{
  "tables": [{ "id": "contacts", "label": "contacts", "col": 0, "row": 0, "group": "people", "columns": [["id", "TEXT", "PK"], ["revision", "INTEGER"]] }],
  "relations": [{ "from": "schedule_people.person_id", "to": "contacts.id", "card": "N:1", "enforced": false, "fromOptional": false, "toOptional": false }],
  "groups": [{ "id": "people", "label": "사람", "kind": "store" }]
}
```

- `columns`: `[이름, 타입, 키]`. 키 칸은 `PK`(열쇠 아이콘)·`FK`(고리 아이콘)·`UQ`(작은 `UQ` 글자)·`PK·FK` 등 짧게. 타입 뒤 `?`는 NULL 허용이다.
- `card`: `from:to` 쪽의 개수(`N:1`, `1:1`, `1:N`). `enforced: false`는 앱 수준 ID 연결(점선, DB 제약 없음).
- 같은 칸(세로로 쌓인) 표 사이 관계는 왼쪽 바깥으로 돌아 나간다.
- `layout.pack: "columns"`: 줄을 맞추지 않고 칸마다 위에서부터 쌓는다. 키가 크게 다른 표가 섞인 ERD에서 빈 땅을 없앤다. 이때 `rowGap`은 위아래 표 사이 간격이다.
- `generatedBy: "erd.py"`가 있는 보기는 생성기가 만든 것이다. 손으로 고치지 않는다.

## ERD 생성 설정(`*.erd.json`)

`scripts/erd.py`가 읽는다. 경로는 설정 파일 기준이다. 각 프로젝트는 이 설정을 해당 DB diagram spec 옆에 두며, 정본 위치는 프로젝트 문서 지침에서 찾는다.

```json
{
  "spec": "system.diagram.json",
  "root": "../..",
  "databases": [
    { "id": "localdb", "engine": "sqlite", "title": "SQLite DB", "badge": "LocalSchemaV1", "status": "target",
      "sources": { "dir": "…/LocalSchemaV1", "orderFrom": "…/Schema.swift", "orderPattern": "fragments = \\[([^\\]]*)\\]", "ext": ".sql" },
      "expectTables": 150,
      "map": { "caption": "…", "notes": ["…"] },
      "areas": [{ "id": "schedule-delete", "label": "삭제 · 복구", "file": "schedule", "match": "^(deletion_|recovered_)", "col": 1, "row": 3 }],
      "entries": [{ "view": "overview", "node": "localdb" }, { "view": "client", "group": "db" }] },
    { "id": "postgres", "engine": "postgres", "title": "PostgreSQL", "prelude": ["…/bootstrap.sql"], "migrations": "…/migrations",
      "schemas": ["public"], "group": { "label": "public", "badge": "application migration", "kind": "server" },
      "schemaGroups": { "identity": { "badge": "provider managed" } }, "question": "…", "caption": "…", "notes": ["…"],
      "entries": [{ "view": "server", "node": "pg" }] }
  ]
}
```

| 필드 | 뜻 |
| --- | --- |
| `spec` · `root` | 바꿀 명세, DDL 경로의 기준 폴더 |
| `id` | 보기 id가 `erd-<id>`가 된다(영역이 있으면 영역 지도, 없으면 ERD 한 장) |
| `engine` | `sqlite` · `postgres` |
| `sources` | sqlite DDL. 파일 목록 배열, 또는 `dir` + 순서(`orderFrom` 파일에서 `orderPattern`으로 이름 목록을 뽑음, 없으면 이름순) |
| `prelude` · `migrations` · `schemas` | postgres. 대역 SQL, migration 폴더(이름순 실행), 그릴 스키마. 다른 스키마의 참조 대상은 키 열만 스키마별 묶음에 둔다. `PG_BIN`으로 PostgreSQL bin 폴더를 지정할 수 있다 |
| `expectTables` | 읽은 표 수가 다르면 멈춘다(DDL 순서·누락 감지) |
| `areas` | 영역 나누기. 표는 원본 파일(`file`)이 같은 영역 중 `match` 정규식이 맞는 영역, 없으면 `match` 없는 영역에 든다. 영역마다 보기 `erd-<영역 id>`가 생긴다. `col`·`row`는 영역 지도 칸 |
| `map` · `question` · `caption` · `notes` · `layout` | 생성 문구를 바꾸거나 손으로만 알 수 있는 사실을 더한다 |
| `entries` | 이 ERD로 들어가는 카드(`node`)·영역(`group`). 생성기가 `drill`을 단다 |

생성기가 정하는 것: 참조받는 표를 왼쪽, 참조하는 표를 오른쪽 칸에 두고 이웃 위치로 줄 순서를 맞춘다. 외래 키 열이 PK이거나 UNIQUE면 `1:1`, 아니면 `N:1`, NULL 허용 FK는 `toOptional`. 자기 참조는 선 대신 노트로 적는다.

## 검사 항목

`check`가 오류로 막는 것: 경계를 넘는데 `protocol`이 없는 선·메시지, 노드 겹침(8px 이내), 노드가 자기 그룹 밖이거나 남의 그룹에 걸침, 그룹끼리 걸침, 선이 노드·그룹 제목을 지남, 알약이 노드·그룹 제목·다른 알약을 가림, 라벨 없는 선, 없는 상세 보기, 중복·빈 route, 잘못된 route 문법, 상위 route 또는 상위 보기에서의 `drill`이 빠진 깊이 경로, 순서도 라벨이 화살표보다 김, 깊이 경로 띠가 그림을 덮거나 무대 맨 위에 있지 않음, 명세 오류.

경고: 알약이 자기 선 위에 없거나 다른 선을 덮음, 그룹 간격 24px 미만, 같은 길을 겹쳐 달리는 선, 마지막 직선 12px 미만, 교차 3개 이상, 크게 돌아가는 선, 노드 14개 초과, 긴 노드 이름·라벨.
