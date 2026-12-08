# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder
WORKDIR /app/web
RUN npm install -g pnpm@10
COPY web/package.json web/pnpm-workspace.yaml web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine AS go-builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=web-builder /app/web/dist ./cmd/rex-webui/static
RUN go run ./cmd/genwasm -out ./cmd/rex-webui/static/ghostsnp.wasm
ARG TARGETOS=linux
ARG TARGETARCH=arm64
ARG APP_VERSION=0.6.0
ARG GIT_COMMIT=dev
ARG BUILD_TIME=""
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath \
    -ldflags="-s -w -X github.com/vinhthang/rex-webui/internal/version.AppVersion=${APP_VERSION} -X github.com/vinhthang/rex-webui/internal/version.GitCommit=${GIT_COMMIT} -X github.com/vinhthang/rex-webui/internal/version.BuildTime=${BUILD_TIME}" \
    -o /out/rex-webui ./cmd/rex-webui

FROM gcr.io/distroless/static-debian12:nonroot
USER nonroot:nonroot
WORKDIR /app
COPY --from=go-builder /out/rex-webui /usr/local/bin/rex-webui
ENV PORT=8767
EXPOSE 8767
ENTRYPOINT ["/usr/local/bin/rex-webui"]
