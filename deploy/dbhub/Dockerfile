# DBHub MCP server over Lor's database (reference/dbhub.md). Build context is
# this folder: Railway Root Directory deploy/dbhub, or
# `docker compose --profile dbhub`.
FROM bytebase/dbhub:2.1.0
COPY dbhub.toml /app/dbhub.toml
USER node
# DBHub turns auth off when DBHUB_AUTH_TOKEN is unset; refuse to start instead.
ENTRYPOINT ["/bin/sh", "-c", "[ -n \"$DBHUB_AUTH_TOKEN\" ] || { echo 'DBHUB_AUTH_TOKEN must be set' >&2; exit 1; }; exec node dist/index.js \"$@\"", "dbhub"]
CMD ["--transport", "http", "--config", "/app/dbhub.toml"]
