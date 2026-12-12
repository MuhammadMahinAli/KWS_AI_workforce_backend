FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

FROM base AS dependencies
COPY package.json package-lock.json ./
# Only the install steps can see the optional corporate proxy CA.
RUN --mount=type=secret,id=proxy_ca \
    if [ -r /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi && \
    npm ci --omit=dev --no-audit --no-fund --ignore-scripts

FROM base AS build
COPY package.json package-lock.json tsconfig.json ./
RUN --mount=type=secret,id=proxy_ca \
    if [ -r /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi && \
    npm ci --no-audit --no-fund --ignore-scripts
COPY src ./src
RUN npm run build -- --sourceMap false --declarationMap false --declaration false

FROM base AS runtime
ENV NODE_ENV=production KWS_PROVIDER_MODE=mock PORT=4000
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
RUN --network=none node --check dist/index.js && node -e "require('./dist/app.js')"
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health/live', {signal: AbortSignal.timeout(3000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
