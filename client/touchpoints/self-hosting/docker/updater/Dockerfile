# Minimal updater service: only this container receives /var/run/docker.sock.
# Release trust keys are baked read-only from the verified release bundle.
FROM node:24.18.0-bookworm-slim
WORKDIR /app/updater
COPY updater/*.mjs ./
COPY --from=release release.json /etc/memex-updater/release.json
COPY --from=release secrets/memex-release-public-key.pem /etc/memex-updater/release-public-key.pem
RUN chmod 0444 /etc/memex-updater/release.json /etc/memex-updater/release-public-key.pem
ENV MEMEX_UPDATER_CONFIG_DIR=/etc/memex-updater \
    MEMEX_UPDATER_STATE_DIR=/var/lib/memex-updater \
    MEMEX_SECRETS_DIR=/run/memex-secrets \
    MEMEX_UPDATER_PORT=8090
EXPOSE 8090
ENTRYPOINT ["node", "/app/updater/server.mjs"]
HEALTHCHECK --start-period=15s --timeout=5s --interval=15s --start-interval=1s \
    CMD node -e "fetch('http://127.0.0.1:8090/healthz').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
