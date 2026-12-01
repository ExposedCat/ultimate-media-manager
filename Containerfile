FROM docker.io/library/node:24-alpine AS extension

WORKDIR /extension
ARG WXT_STASH_ORIGIN=https://ummr.mercat-pumpkinseed.ts.net
ENV WXT_STASH_ORIGIN=${WXT_STASH_ORIGIN}

COPY extension/package.json extension/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY extension ./
RUN npm run zip \
	&& mkdir /archives \
	&& cp .output/*-chrome.zip /archives/stash-chromium.zip \
	&& cp .output/*-firefox.zip /archives/stash-firefox.zip

FROM docker.io/denoland/deno:alpine-2.9.5 AS cache

ENV DENO_DIR=/deno-dir

WORKDIR /app

COPY deno.json deno.lock ./
COPY src ./src

# Type checks do not execute CommonJS dependencies; verify the cached MongoDB
# driver can load before shipping the image.
RUN deno cache --lock=deno.lock --frozen src/index.ts src/migrations/add-chat-settings.ts \
	&& deno eval --cached-only 'import { MongoClient } from "mongodb"; if (typeof MongoClient !== "function") throw new Error("MongoDB import failed")'

FROM docker.io/denoland/deno:alpine-2.9.5

ENV DENO_DIR=/deno-dir

WORKDIR /app

USER root

RUN apk add --no-cache ffmpeg

COPY --from=cache /deno-dir /deno-dir
COPY deno.json deno.lock ./
COPY src ./src
COPY --from=extension /archives/ ./src/stash/public/

USER deno

CMD ["deno", "run", "--cached-only", "-A", "src/index.ts"]
