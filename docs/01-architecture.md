# 아키텍처

## 구성

```text
apps/
  api/        NestJS HTTP API. 인증, 검증, 저장
  worker/     NestJS standalone. 큐 등록, 발송, 재시도, 복구, 캠페인 실행
  web/        React 19 대시보드
packages/
  database/   Prisma 스키마·마이그레이션, API와 Worker가 함께 쓰는 쓰기 로직
  contracts/  요청 스키마(zod), 에러 코드, 큐·잡 타입
  providers/  MessageProvider 인터페이스와 채널별 어댑터
  shared/     암호화, 상태 전이, 재시도 간격, 일정 계산, SSRF 방어
  sdk/        고객용 TypeScript SDK
tests/        단위 테스트와 E2E
```

의존 방향은 앱에서 패키지로 한쪽입니다. 어댑터끼리는 서로 의존하지 않습니다. 다만 Email 어댑터는 설정에 따라 SMTP 어댑터에 발송을 넘깁니다.

도메인 로직을 위한 별도 패키지나 Repository 계층은 만들지 않았습니다. 상태 전이 같은 규칙은 `shared`의 순수 함수로 두고, Prisma는 직접 사용합니다. 쿼리가 여러 곳에 흩어질 수 있어서, API와 Worker가 똑같이 해야 하는 쓰기(큐 등록 이벤트 생성, Message 상태 계산, Webhook 이벤트 발행 등)만 `database`에 모았습니다.

## API와 Worker의 책임

| 구분 | API | Worker |
|---|---|---|
| 인증 | Clerk(대시보드, 관리자·멤버 역할 검사), API Key(외부 호출) | 없음. 작업의 `organizationId`를 DB 조회 조건에 사용 |
| 한도 | API Key별 요청 한도, 조직별 월 발송 상한 | Provider별 초당 발송 한도, 동시성 |
| 쓰기 | Message, Delivery, Outbox 이벤트 | 발송 시도, 상태 변경, Webhook 이벤트 |
| 큐 | 직접 넣지 않음 | Outbox를 읽어 등록하고 처리 |
| 외부 서비스 호출 | 하지 않음 | 여기서만 함 |

API가 큐에 직접 넣지 않는 이유는 DB 저장과 큐 등록을 한 트랜잭션으로 묶을 수 없기 때문입니다. 대신 Outbox 조회 주기(500ms)만큼 발송이 늦어집니다.

API는 요청 한도를 세는 데에만 Valkey를 씁니다. Valkey가 끊기면 한도 확인을 건너뛰고 요청을 받습니다. 접수까지 막는 것보다 잠시 한도 없이 받는 편이 낫다고 판단했습니다. 접수한 요청은 DB에 저장되고, 발송 속도는 Worker의 Provider 한도가 조절합니다.

## 기술 선택의 장단점

| 선택 | 장점 | 단점 |
|---|---|---|
| Modular Monolith | 코드와 트랜잭션을 공유하면서 API와 Worker를 따로 실행 | 모듈 경계를 강제할 장치가 없음 |
| BullMQ + Valkey | 동시성, 발송 한도, 작업 지연(Circuit Breaker) | Valkey 데이터는 사라질 수 있어 복구 로직(Reconciler)이 필요 |
| Prisma | 타입 안전, 마이그레이션 | `FOR UPDATE SKIP LOCKED`는 직접 SQL로 작성 |
| Clerk | 로그인, 팀 초대, 역할 지정을 직접 만들지 않음 | 외부 서비스에 묶임. 조직 데이터는 자체 테이블에 두고 Clerk ID만 연결 |
| Outbox 폴링 | 단순함 | 조회 주기만큼의 지연, 일이 없어도 DB를 조회 |

## 보안

- 조직 격리: 모든 테이블에 `organizationId`가 있고, 서비스가 조회 조건에 넣습니다. DB 수준에서 강제하지는 않습니다.
- API Key: `nr_live_<prefix>_<secret>` 형식입니다. DB에는 prefix와 secret의 SHA-256 해시만 저장하고 timing-safe로 비교합니다.
- Provider 인증 정보와 Webhook secret: AES-256-GCM으로 암호화합니다. `keyVersion` 컬럼으로 키를 교체할 수 있습니다.
- 사용자가 입력하는 주소(Webhook URL, SMTP 서버): 내부망 주소로는 접속하지 않습니다.

## 에러 응답

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "...",
    "details": [],
    "requestId": "..."
  }
}
```

에러 코드는 `contracts` 패키지에서 관리합니다. 메시지, 대량 발송, 캠페인(실행 기록 포함), Webhook 전달 이력 목록은 커서 방식으로 페이지를 나눕니다(`?cursor=&limit=`).
