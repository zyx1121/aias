FROM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.26.5-bookworm AS build
WORKDIR /src
COPY server/ ./
ARG VERSION=0.3.0-dev.4
ARG REVISION=development
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${VERSION} -X main.revision=${REVISION}" -o /aias-server .

FROM docker:29-cli AS docker
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates opencc && rm -rf /var/lib/apt/lists/*
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
COPY --from=build /aias-server /usr/local/bin/aias-server
COPY --from=web /src/web/out/ /web/
ENV NVIDIA_DRIVER_CAPABILITIES=utility
EXPOSE 11400
CMD ["aias-server"]
