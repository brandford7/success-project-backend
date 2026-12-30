# syntax=docker/dockerfile:1
# Production image for the NestJS API. Railway builds it automatically (see
# RAILWAY_SETUP.md in the project root); it also runs anywhere Docker runs.
# Build:  docker build -t success-api ./backend
# Run:    docker run --env-file <prod env file> -p 8080:8080 success-api
# No secrets are baked in: every value comes from the runtime environment.

# Node 22 LTS = the version the test suite and load tests ran on.
ARG NODE_IMAGE=node:22-bookworm-slim

# ---------- build stage: full deps, compile, then prune to production deps ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV CI=true
# .npmrc carries legacy-peer-deps=true (needed for a reproducible npm ci).
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
# `nest build` applies the Swagger CLI plugin, which plain tsc would not.
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && npm cache clean --force

# ---------- runtime stage ------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    # Heap ceiling ~75% of the instance memory (1 GiB instance -> 768 MB).
    # Override per instance size via the platform env (512 MiB -> 384,
    # 2 GiB -> 1536). The readiness probe compares against this limit.
    NODE_OPTIONS=--max-old-space-size=768
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# The official image ships an unprivileged `node` user (uid 1000).
USER node
EXPOSE 8080
# Liveness only (never depends on the database). Uses node: no curl in slim.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "require('http').get({host:'127.0.0.1',port:process.env.PORT||8080,path:'/api/health/live',timeout:4000},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
# Exec form: node is PID 1 and receives SIGTERM, so enableShutdownHooks()
# drains in-flight requests on redeploys.
CMD ["node", "dist/main.js"]
