# Dev / Compose image: Node 22 (matches functions runtime) + Java + Firebase CLI
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends openjdk-17-jre-headless curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g firebase-tools@14.26.0

WORKDIR /app

COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY functions/package.json functions/
COPY scripts/package.json scripts/
COPY web/package.json web/

RUN npm ci

COPY . .

RUN npm run build -w functions

ENV GCLOUD_PROJECT=lifeline-hybrid