# Built once for all platforms: nothing in here is compiled for one.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM build AS production-deps
RUN npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production
# Runs the optional MONITOR_CONFIG file.
RUN apk add --no-cache python3
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY python ./python
USER node
EXPOSE 4100
HEALTHCHECK --start-period=30s --start-interval=1s CMD wget -qO- "http://127.0.0.1:${PORT:-4100}/healthz" || exit 1
# Arguments go to the monitor: docker run ... --playground
ENTRYPOINT ["node", "dist/server/index.js"]
