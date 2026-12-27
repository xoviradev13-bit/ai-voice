# Stage 1: Build the Vite frontend (single npm ci to avoid parallel ECONNRESET)
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=5000 --fetch-retry-maxtimeout=30000
COPY . .
RUN npm run build && npm prune --omit=dev

# Stage 2: Production server (serves dist/ + /api + /ws/live)
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001

COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/server ./server
COPY --from=builder /app/dist ./dist

EXPOSE 3001
CMD ["node", "server/index.js"]
