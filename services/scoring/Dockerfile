# Build from the repository root: docker build -f services/scoring/Dockerfile .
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
RUN npm ci -w services/scoring --include-workspace-root=false --ignore-scripts --no-audit --no-fund
COPY packages/rules packages/rules
COPY packages/platform packages/platform
COPY services/scoring services/scoring
RUN npm run build -w packages/rules && npm run build -w packages/platform && npm run build -w services/scoring \
 && npm prune --omit=dev -w services/scoring --include-workspace-root=false

FROM public.ecr.aws/docker/library/node:22-alpine
ENV NODE_ENV=production SERVICE_NAME=scoring
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/rules/package.json packages/rules/
COPY --from=build /app/packages/rules/dist packages/rules/dist
COPY --from=build /app/packages/platform/package.json packages/platform/
COPY --from=build /app/packages/platform/dist packages/platform/dist
COPY --from=build /app/services/scoring/package.json services/scoring/
COPY --from=build /app/services/scoring/dist services/scoring/dist

USER node
EXPOSE 8080
CMD ["node", "services/scoring/dist/main.js"]
