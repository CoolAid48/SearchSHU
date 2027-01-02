FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ src/
RUN npm run build -- --sourceMap false && npm prune --omit=dev

FROM node:24-bookworm-slim AS base
WORKDIR /app
ENV NODE_ENV=production SEARCHSHU_DATA_DIR=/app/data SEARCHSHU_BACKUP_DIR=/app/backups
RUN mkdir -p /app/data /app/backups && chown node:node /app/data /app/backups
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE ./

FROM base AS worker
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright BANNER_BROWSER=chromium
RUN ./node_modules/.bin/playwright-core install --with-deps chromium && chmod -R a+rX /ms-playwright
USER node
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD ["node","--input-type=module","-e","import Database from 'libsql';import {workerStatus} from './dist/database/maintenance.js';import {databasePath} from './dist/database/store.js';const db=new Database(databasePath,{readonly:true});const ok=workerStatus(db).running;db.close();process.exitCode=ok?0:1"]
CMD ["node","dist/worker.js"]

FROM base AS web
COPY public/ public/
USER node
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>{if(!r.ok)process.exitCode=1})"]
CMD ["node","dist/server.js"]
