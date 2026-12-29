FROM node:24-alpine AS base
RUN npm install -g pnpm@12.31.0
WORKDIR /app

FROM base AS builder
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/storage/package.json packages/storage/
COPY packages/core/package.json packages/core/
COPY packages/api/package.json packages/api/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile

COPY packages/ packages/
COPY apps/ apps/
RUN pnpm build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S featherwa && adduser -S featherwa -G featherwa

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/server ./apps/server

RUN mkdir -p /app/data && chown -R featherwa:featherwa /app/data
USER featherwa

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "apps/server/dist/index.js"]
