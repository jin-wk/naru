# 빌드 컨텍스트는 저장소 루트다. --target 으로 api, worker, migrate 중 하나를 고른다.
FROM node:24-bookworm-slim AS base
# Prisma CLI(마이그레이션 엔진)가 openssl을 쓴다.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS build
# package.json의 packageManager와 같은 버전으로 맞춘다.
RUN npm install -g pnpm@12.29.0
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@naru/api... --filter=@naru/worker...
RUN pnpm --filter @naru/api deploy --prod /prod/api \
  && pnpm --filter @naru/worker deploy --prod /prod/worker

# 마이그레이션은 앱 부팅과 분리해 배포 때 한 번 실행한다. prisma CLI는 devDependency라 빌드 단계를 쓴다.
FROM build AS migrate
CMD ["pnpm", "--filter", "@naru/database", "exec", "prisma", "migrate", "deploy"]

FROM base AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /prod/api .
USER node
EXPOSE 3000
# node를 직접 실행해야 SIGTERM이 전달되어 정상 종료한다.
CMD ["node", "dist/main.js"]

FROM base AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /prod/worker .
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
