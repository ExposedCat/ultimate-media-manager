FROM docker.io/oven/bun:1.4.5-alpine AS extension

WORKDIR /extension
ARG WXT_STASH_ORIGIN=https://ummr.mercat-pumpkinseed.ts.net
ENV WXT_STASH_ORIGIN=${WXT_STASH_ORIGIN}

COPY extension/package.json extension/bun.lock ./
RUN bun install --frozen-lockfile
COPY extension ./
RUN bun run zip \
	&& mkdir /archives \
	&& cp .output/*-chrome.zip /archives/stash-chromium.zip \
	&& cp .output/*-firefox.zip /archives/stash-firefox.zip

FROM docker.io/oven/bun:1.4.5-alpine AS deps

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production \
	&& bun -e 'import { MongoClient } from "mongodb"; if (typeof MongoClient !== "function") throw new Error("MongoDB import failed")'

FROM docker.io/oven/bun:1.4.5-alpine

WORKDIR /app

USER root

RUN apk add --no-cache ffmpeg

COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock tsconfig.json ./
COPY src ./src
COPY --from=extension /archives/ ./src/stash/public/

USER bun

CMD ["bun", "run", "src/index.ts"]
