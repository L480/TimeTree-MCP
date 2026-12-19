# syntax=docker/dockerfile:1.7
FROM node:26-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts

FROM deps AS build
WORKDIR /app
COPY . .
RUN npm run build

FROM node:26-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ARG APP_UID=8863
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts
ARG VERSION=0.0.0
RUN apk upgrade --no-cache && npm pkg set version="${VERSION}" && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v1.22.22
COPY --from=build /app/dist ./dist
RUN addgroup -S -g ${APP_UID} timetree-mcp && adduser -S -D -H -u ${APP_UID} -G timetree-mcp timetree-mcp
# Nothing needs a shell or apk at runtime; keep this the last RUN.
# hadolint ignore=DL3018
RUN apk add --no-cache alpine-baselayout-data ca-certificates-bundle \
  && apk del --no-cache alpine-baselayout apk-tools busybox busybox-binsh musl-utils
ENV TRANSPORT=http
ENV HTTP_HOST=::
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:'+((process.env.HTTP_PORT||'').trim()||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
USER 8863
ENTRYPOINT ["node", "dist/index.js"]
