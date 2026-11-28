FROM node:22-bookworm-slim AS build
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci
COPY . .
RUN npm --prefix server run db:generate
ENV VITE_API_URL=http://localhost:5173
RUN npm run build
RUN touch /app/empty.db && DATABASE_URL=file:/app/empty.db node server/node_modules/prisma/build/index.js db push --schema server/prisma/schema.prisma --skip-generate
RUN npm --prefix server prune --omit=dev

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates libgomp1 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=3007 VITE_PORT=5173
ENV SAKHI_DATA_DIR=/data/.data DATABASE_URL=file:/data/sakhi.db
ENV SAKHI_SECURITY_DIR=/data/security SAKHI_JOBS_FILE=/data/scheduled-jobs.json
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/src ./server/src
COPY --from=build /app/extensions ./extensions
COPY --from=build /app/empty.db ./empty.db
COPY scripts/docker-start.mjs ./scripts/docker-start.mjs
RUN mkdir /data && chown node:node /data && ln -s /data/.data /app/server/.data
USER node
EXPOSE 5173
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:3007/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "scripts/docker-start.mjs"]
