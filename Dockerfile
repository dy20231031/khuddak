FROM node:24-bookworm-slim AS frontend
WORKDIR /build/web
RUN npm install -g pnpm@11.25.0
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY web/index.html web/tsconfig.json ./
COPY web/src/ ./src/
RUN pnpm build

FROM python:3.13-slim-bookworm AS service
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libatomic1 libgomp1 libglib2.0-0 ca-certificates \
    && rm -rf /var/lib/apt/lists/* && node --version
COPY vision/requirements.txt vision/
RUN python -m pip install --no-cache-dir -r vision/requirements.txt
COPY vision/ vision/
RUN python vision/worker.py --prepare
COPY deploy/ deploy/
COPY integration/ integration/
COPY server/ server/
COPY --from=frontend /build/web/dist/ web/dist/
RUN mkdir /data && chown 10001:10001 /data && chmod 700 /data
USER 10001:10001
ENV HOME=/tmp KHUDDAK_PROFILE=submission KHUDDAK_DATA_DIR=/data KHUDDAK_BIND=0.0.0.0 KHUDDAK_PORT=8787 \
    KHUDDAK_TLS_CERT=/etc/khuddak/fullchain.pem KHUDDAK_TLS_KEY=/etc/khuddak/privkey.pem
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 CMD ["node","--disable-warning=ExperimentalWarning","deploy/check.ts"]
CMD ["node","--disable-warning=ExperimentalWarning","integration/start.ts"]
