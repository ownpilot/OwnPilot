# OwnPilot Dockerfile
# Multi-stage build for optimal image size

# ============================================
# Stage 1: Build
# ============================================
FROM node:26.15.1-alpine AS builder

# Install pnpm (pinned to match packageManager field)
RUN npm install --global pnpm@12.31.0
RUN apk add --no-cache python3 make g++

WORKDIR /app

# Copy package files (layer cached when only source changes)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json ./packages/core/
COPY packages/gateway/package.json ./packages/gateway/
COPY packages/cli/package.json ./packages/cli/
COPY packages/ui/package.json ./packages/ui/

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy source code and build config
COPY tsconfig.base.json turbo.json ./
COPY packages/core/ ./packages/core/
COPY packages/gateway/ ./packages/gateway/
COPY packages/cli/ ./packages/cli/
COPY packages/ui/ ./packages/ui/

# Build all packages (Turbo builds dependencies in order, including UI).
# COPY keeps the file modes of the host: a checkout with umask 077 must stay readable for the
# user the server runs as.
RUN pnpm build \
  && chmod -R a+rX packages/*/dist packages/core/data packages/gateway/data

# ============================================
# Stage 2: Production
# ============================================
FROM node:26.15.1-alpine AS production

# Chromium for browser automation (puppeteer-core), and pg_dump and psql for backups: their
# version must not be older than the one of the database in docker-compose.yml
RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont \
  postgresql18-client

# Install pnpm (pinned to match packageManager field)
RUN npm install --global pnpm@12.31.0

WORKDIR /app

# Copy package files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json ./packages/core/
COPY packages/gateway/package.json ./packages/gateway/
COPY packages/cli/package.json ./packages/cli/
COPY packages/ui/package.json ./packages/ui/

# Install production dependencies only
RUN chmod a+r package.json pnpm-lock.yaml pnpm-workspace.yaml packages/*/package.json \
  && chmod a+rx packages packages/*
RUN apk add --no-cache --virtual .native-build-deps python3 make g++ \
  && pnpm install --frozen-lockfile --prod \
  && apk del .native-build-deps

# Copy built files from builder
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/core/data ./packages/core/data
COPY --from=builder /app/packages/gateway/dist ./packages/gateway/dist
COPY --from=builder /app/packages/gateway/data ./packages/gateway/data
COPY --from=builder /app/packages/cli/dist ./packages/cli/dist

# Copy UI static assets (no node_modules needed — pre-built by Vite)
COPY --from=builder /app/packages/ui/dist ./packages/ui/dist

# Create non-root user
RUN addgroup -g 1001 -S ownpilot && adduser -S ownpilot -u 1001 -G ownpilot

# Create data directory with proper ownership
RUN mkdir -p /app/data && chown -R ownpilot:ownpilot /app/data

# Set environment variables
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV OWNPILOT_DATA_DIR=/app/data
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser

# Switch to non-root user
USER ownpilot

# Expose port
EXPOSE 8080

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:8080/health || exit 1

# OCI labels for GHCR
LABEL org.opencontainers.image.source="https://github.com/ownpilot/ownpilot"
LABEL org.opencontainers.image.description="OwnPilot — Privacy-first personal AI assistant"
LABEL org.opencontainers.image.licenses="MIT"

# Start the application
CMD ["node", "packages/gateway/dist/server.js"]
