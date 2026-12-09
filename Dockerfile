FROM node:24.22.1-bookworm-slim AS aligner-build
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl git && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git -c advice.detachedHead=false clone --depth 1 --branch v1.7.1 \
      https://github.com/ggerganov/whisper.cpp.git . && \
    test "$(git rev-parse HEAD)" = "ebca09a3d1033417b0c630bbbe607b0f185b1488" && \
    if [ "$(uname -m)" = "x86_64" ]; then \
      sed -i 's/-march=native -mtune=native/-mavx2 -mfma -mf16c -mbmi2/g' Makefile; \
    fi && \
    make -j"$(nproc)" main && \
    mkdir -p /opt/studio-aligner && \
    install -m 755 main /opt/studio-aligner/align-cli && \
    curl -fsSL --retry 3 -o /opt/studio-aligner/model.bin \
      https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin && \
    echo "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898  /opt/studio-aligner/model.bin" | sha256sum --check

FROM node:24.22.1-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html ./
COPY src ./src
COPY public ./public
RUN node node_modules/vite/bin/vite.js build

FROM node:24.22.1-bookworm-slim AS api
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg libgomp1 && rm -rf /var/lib/apt/lists/*
COPY --from=aligner-build /opt/studio-aligner /opt/studio-aligner
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs ./
COPY server ./server
COPY src ./src
COPY --chown=node:node public ./public
ENV NODE_ENV=production STUDIO_HOST=0.0.0.0 PORT=8080 STUDIO_DATA_DIR=/var/lib/music-video-studio
USER node
CMD ["node", "server.mjs"]

FROM caddy:2.11.6-alpine AS web
COPY --from=build /app/dist/ /srv/
COPY deploy/Caddyfile deploy/studio-basic.caddy deploy/studio-editframe.caddy /etc/caddy/
