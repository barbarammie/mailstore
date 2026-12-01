# syntax=docker/dockerfile:1
# Works on any host OS (the container is Linux), but an image is tied to the CPU it was built for:
# build on the Raspberry Pi itself, or cross-build with `docker buildx build --platform linux/arm64 .`
# Everything used here (Node base image, better-sqlite3 prebuilt binaries) exists for amd64 and arm64.

FROM node:26-bookworm-slim AS build
WORKDIR /app
# Node 25+ no longer ships corepack: install the pnpm version pinned in package.json ("packageManager")
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:26-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    NUXT_DATA_DIR=/data
WORKDIR /app
COPY --from=build --chown=node:node /app/.output ./.output
# Migrations are applied from ./drizzle on startup
COPY --from=build --chown=node:node /app/drizzle ./drizzle
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", ".output/server/index.mjs"]
