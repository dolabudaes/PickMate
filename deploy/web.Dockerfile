FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/expo/package.json apps/expo/
RUN npm ci --no-audit --no-fund

COPY apps/expo apps/expo
ENV CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1
RUN npm run build:web

FROM caddy:2.11-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/expo/dist /srv
