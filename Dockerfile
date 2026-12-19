# Stage 1: Build frontend
FROM node:26-alpine AS frontend-builder
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

# Stage 2: Production server (using slim for better compatibility)
FROM node:26-slim
WORKDIR /app

# canvas' prebuilt binary links libexpat, which the slim base no longer ships
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*

# Copy server files
COPY server/package*.json ./
RUN npm install --omit=dev

COPY server/ ./

# Copy built frontend
COPY --from=frontend-builder /app/dist ./public

EXPOSE 3000

CMD ["node", "index.js"]
