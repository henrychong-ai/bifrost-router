# Build stage. By digest: it holds the tools that make the bundle, and Dependabot
# raises it. The stage that serves stays on a tag, so a rebuild takes its fixes
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder

WORKDIR /app

# pnpm comes through Corepack, at the version and hash package.json pins. Node 26
# ships no Corepack, so one release of it is installed, checked by its SHA-512
COPY scripts/install-corepack.sh /tmp/
RUN sh /tmp/install-corepack.sh

# Copy workspace root files needed for pnpm install and version
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./

# Copy package.json files for both shared and admin packages
COPY shared/package.json ./shared/
COPY admin/package.json ./admin/

# The patched dependencies pnpm-workspace.yaml names (patchedDependencies): the
# install applies them, and fails without them (v1.42.0)
COPY patches/ ./patches/

# Install dependencies for both packages
RUN pnpm install --frozen-lockfile --filter @bifrost/shared --filter bifrost-dashboard

# Copy source files for both packages
COPY shared/ ./shared/
COPY admin/ ./admin/

# Build shared package first, then admin
WORKDIR /app/shared
RUN pnpm run build

WORKDIR /app/admin

# The bundle takes no environment: it calls its own origin, and the runtime
# nginx proxies /api to the Worker with the key (v1.39.0). ADMIN_API_KEY is a
# runtime env var of the container, never a build arg.
# The build manifest (dist/.vite/, read by the size check, v1.49.0) is
# removed, so nginx never serves it.
RUN pnpm run build && rm -rf dist/.vite

# Production stage
FROM nginx:alpine

# Copy built assets
COPY --from=builder /app/admin/dist /usr/share/nginx/html

# The nginx config template and its renderer; start.sh renders it into conf.d
# at container start from the container's environment (API_PROXY_ORIGIN,
# ADMIN_API_KEY, CSP_MODE, CSP_REPORT_ORIGIN, R2_PREVIEW_ORIGINS,
# API_PROXY_RESOLVER; see the renderer).
COPY admin/nginx.conf.template /etc/nginx/bifrost/default.conf.template
COPY admin/scripts/render-nginx-conf.sh /usr/local/bin/render-nginx-conf.sh

# Copy startup script (renders the nginx config at container start)
COPY admin/scripts/start.sh /start.sh
RUN chmod +x /start.sh /usr/local/bin/render-nginx-conf.sh

# The /api proxy verifies the Worker's certificate against this CA bundle
# (proxy_ssl_trusted_certificate): the build stops if the base image lacks it.
RUN test -s /etc/ssl/certs/ca-certificates.crt

# Remove the stock nginx site: it serves the same files without the dashboard's
# CSP and security headers, so a launch that bypasses the start script must
# find no config to serve rather than that one.
RUN rm -f /etc/nginx/conf.d/default.conf

# Expose port
EXPOSE 3001

# Start via script so the config is rendered before nginx serves requests
CMD ["/start.sh"]
