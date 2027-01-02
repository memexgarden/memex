# The release context is the extracted, verified Memex release bundle.
FROM node:24.18.0 AS base
WORKDIR /opt/memex/current
ENV MEMEX_LAUNCHER_MODE=self-hosted \
    MEMEX_HOME=/data MEMEX_LAUNCHER_HOME=/data \
    MEMEX_STATE_ROOT=/data/state MEMEX_ENV_FILE=/data/memex.env \
    MEMEX_LAUNCHER_CACHE_DIR=/opt/memex/programs
RUN install -d -m 0700 -o node -g node /data /backups && \
    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/keyrings/pgdg.asc && \
    echo 'deb [signed-by=/usr/share/keyrings/pgdg.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main' >/etc/apt/sources.list.d/pgdg.list && \
    sed -i "s|http://deb.debian.org|https://deb.debian.org|g" /etc/apt/sources.list.d/debian.sources && \
    apt-get update && \
    apt-get install -y --no-install-recommends postgresql-client-17 && \
    rm -rf /var/lib/apt/lists/*

FROM base AS programs
COPY --from=release server/launcher server/launcher
COPY --from=release server/database/local.config.json server/database/local.config.json
# Postgres and Qdrant run in sibling Compose containers.
RUN node server/launcher/cli.mjs install realtime postgrest caddy versitygw ffmpeg muse --skip-node-deps

FROM base
COPY --from=release . .
RUN test -f dist/server/self-hosted/build.json && \
    node server/launcher/cli.mjs install node-deps && \
    rm -rf /root/.local/share/pnpm /root/.cache
COPY --from=programs /opt/memex/programs /opt/memex/programs
COPY start.sh /usr/local/bin/memex-start
USER node
EXPOSE 8080 80 443
ENTRYPOINT ["/bin/bash", "/usr/local/bin/memex-start"]
# The gateway rejects anonymous access. Probing it leaves idle workers asleep.
HEALTHCHECK --start-period=3m --timeout=6s --interval=30s --start-interval=3s \
    CMD test -e /tmp/memex-ready && test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:54321/)" = 403
