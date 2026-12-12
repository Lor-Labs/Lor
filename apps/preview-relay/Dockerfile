FROM node:22-slim AS deps
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.0.0 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches/ ./patches/
COPY apps/preview-relay/ ./apps/preview-relay/
COPY packages/ ./packages/
RUN pnpm install --frozen-lockfile

FROM oven/bun:1-slim
WORKDIR /app
COPY --from=deps /app /app
ENV NODE_ENV=production
USER bun
EXPOSE 4180
CMD ["bun", "run", "apps/preview-relay/src/index.ts"]
