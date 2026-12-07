# 로컬 개발 환경

## 컨테이너 런타임: Kiri
Docker Desktop 대신 Kiri를 사용한다. Kiri는 `docker`/`compose` 호환 CLI를 `~/.kiri/bin`에 제공한다.

```sh
export PATH="$HOME/.kiri/bin:$PATH"
export DOCKER_HOST="unix://$HOME/.kiri/run/docker.sock"
docker compose up -d      # valkey + postgres(localhost:5433)
```

`~/.docker/config.json`에 `"credsStore": "desktop"`이 남아 있으면 이미지 pull이
`docker-credential-desktop not found`로 실패한다. 전역 설정을 바꾸지 않으려면
`credsStore`가 없는 설정 디렉터리를 `DOCKER_CONFIG`로 지정하거나, 해당 줄을 제거한다.

## 명령
- `pnpm build` / `pnpm typecheck`
- `pnpm check` (Biome lint+format 검사), `pnpm check:fix` (자동 수정)
- `pnpm db:migrate` (Prisma 7, `packages/database/prisma.config.ts`가 `DIRECT_URL` 사용)

## 버전 메모
- Prisma 7.10.1 (안정판 최신). npm `latest` 태그는 8.0 RC라 사용하지 않음.
- NestJS 12 (ESM 전용). `apps/api`, `apps/worker`는 `"type": "module"` + `NodeNext`이며, 상대 import에 `.js` 확장자를 붙인다.
  `packages/*`도 ESM으로 통일(`"type": "module"`, `exports` 필드, Prisma `moduleFormat = "esm"`).
- API는 `@nestjs/platform-node`의 `NodeAdapter`(Express 없음)를 사용한다. 요청/응답 타입은 `NodeRequest`/`NodeResponse`.
- TypeScript 6 (7은 Nest CLI 비호환).
