# Built from the top folder:  docker build -f deploy/Dockerfile --target app .
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# With the Prisma tool, to change the database tables.
FROM base AS migrate
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/prisma ./prisma
RUN node_modules/.bin/prisma generate
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM migrate AS modules
USER root
RUN npm prune --omit=dev

FROM base AS app
ENV NODE_ENV=production
WORKDIR /app/server
COPY server/ ./
COPY --from=modules /app/server/node_modules ./node_modules
COPY --from=web /app/web/dist /app/web/dist
RUN mkdir -p /data/storage && chown node:node /data/storage && chmod 700 /data/storage
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4100/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/index.js"]
