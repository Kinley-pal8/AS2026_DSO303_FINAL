# Build from the repository root: docker build -f services/fixtures/Dockerfile .
FROM public.ecr.aws/docker/library/node:22-alpine AS build
WORKDIR /app
# Every workspace's package.json, so npm ci can read the lockfile; only this service's are installed.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/rules/package.json packages/rules/
COPY packages/platform/package.json packages/platform/
COPY services/fixtures/package.json services/fixtures/
COPY services/scoring/package.json services/scoring/
COPY lambdas/package.json lambdas/
COPY infra/package.json infra/
COPY web/package.json web/
RUN npm ci -w services/fixtures --include-workspace-root=false --ignore-scripts --no-audit --no-fund
COPY packages/rules packages/rules
COPY services/fixtures services/fixtures
RUN npm run build -w packages/rules && npm run build -w services/fixtures \
 && npm prune --omit=dev -w services/fixtures --include-workspace-root=false

FROM public.ecr.aws/docker/library/node:22-alpine
ENV NODE_ENV=production SERVICE_NAME=fixtures
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/rules/package.json packages/rules/
COPY --from=build /app/packages/rules/dist packages/rules/dist
COPY --from=build /app/services/fixtures/package.json services/fixtures/
COPY --from=build /app/services/fixtures/dist services/fixtures/dist
COPY services/fixtures/db services/fixtures/db
USER node
EXPOSE 8080
CMD ["node", "services/fixtures/dist/server.js"]
