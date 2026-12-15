# One image for every container; docker-compose.yml picks what each one runs.
FROM node:26-slim AS web
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web ./
RUN npm run build

FROM node:26-slim
WORKDIR /app/server
COPY server/package*.json server/prisma.config.ts ./
COPY server/prisma ./prisma
# Dev dependencies stay in: the migrate container needs the Prisma CLI. postinstall runs `prisma generate`.
RUN npm ci --include=dev
COPY server/src ./src
COPY --from=web /app/web/dist /app/web/dist
ENV NODE_ENV=production
USER node
CMD ["node", "src/server.ts"]
