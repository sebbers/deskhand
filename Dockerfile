# syntax=docker/dockerfile:1
# Deskhand as one service: the API (Fastify) serving the built web app from the same origin.
# See docs/DEPLOY.md. Build: docker build -t deskhand .
ARG NODE_VERSION=22

# ---- Web build: Vite output in apps/web/dist ---------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/store/package.json packages/store/
COPY packages/agent/package.json packages/agent/
COPY evals/package.json evals/
RUN npm ci --workspace @deskhand/web --no-audit --no-fund
# Vite reads apps/web/tsconfig.json when it transforms the sources, and follows what it extends
# and references. The web app imports only types from @deskhand/agent, which are erased.
COPY tsconfig.base.json ./
COPY packages/agent/tsconfig.json packages/agent/
COPY packages/store/tsconfig.json packages/store/
COPY apps/web apps/web
RUN npm run build -w @deskhand/web

# ---- Runtime dependencies only (no dev tools, no web or eval packages) -------------------------
FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/store/package.json packages/store/
COPY packages/agent/package.json packages/agent/
COPY evals/package.json evals/
RUN npm ci --omit=dev --workspace @deskhand/api --workspace @deskhand/store --workspace @deskhand/agent \
      --no-audit --no-fund \
 && npm cache clean --force

# ---- Final image -------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    WEB_DIST_DIR=/app/apps/web/dist \
    DESKHAND_PROVIDER=fake
WORKDIR /app
COPY --from=deps /app ./
COPY packages/store/src packages/store/src
COPY packages/store/migrations packages/store/migrations
COPY packages/agent/src packages/agent/src
COPY apps/api/src apps/api/src
COPY --from=web /app/apps/web/dist apps/web/dist
# The official image's unprivileged user. The app writes nothing under /app.
USER node
# The server runs the TypeScript sources through tsx (the workspace packages export .ts). Loading
# the app once here leaves tsx's transform cache in the image, so a cold start skips that work.
RUN node --import tsx -e "await import('./apps/api/src/app.ts')"
EXPOSE 8080
CMD ["node", "--import", "tsx", "apps/api/src/server.ts"]
