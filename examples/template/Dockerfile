# The game's production image (docs/deploy.md in the Flagstone repository).
# docker build -t mygame .   then   docker run -p 3000:3000 -v mygame-data:/game/data mygame
FROM node:26-slim AS build
WORKDIR /game
COPY . .
RUN npm ci --no-audit --no-fund \
 && npx flagstone build \
 && npm prune --omit=dev --no-audit --no-fund

FROM node:26-slim
ENV NODE_ENV=production
# Returns freed blocks of 1 MB and up to the system; without it glibc keeps about
# 70 MB of password-hashing buffers after players log in (docs/deploy.md).
ENV MALLOC_MMAP_THRESHOLD_=1048576
WORKDIR /game
COPY --from=build --chown=node:node /game /game
RUN mkdir -p /game/data && chown node:node /game/data
USER node
EXPOSE 3000
VOLUME ["/game/data"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "node_modules/@flagstone-engine/cli/dist/bin.js", "start", "--host", "0.0.0.0", "--port", "3000", "--json"]
