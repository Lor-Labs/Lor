# DBHub MCP server over Lor's database (reference/dbhub.md). Build context is
# this folder: Railway Root Directory deploy/dbhub, or
# `docker compose --profile dbhub`.
FROM bytebase/dbhub:2.1.0
COPY dbhub.toml /app/dbhub.toml
USER node
# DBHub turns auth off when DBHUB_AUTH_TOKEN holds no token; refuse to start
# instead. Commas separate tokens for rotation; entries are trimmed as in
# JavaScript, so "," or whitespace count as none.
ENTRYPOINT ["/bin/sh", "-c", "node -e \"process.exit((process.env.DBHUB_AUTH_TOKEN ?? '').split(',').some((t) => t.trim()) ? 0 : 1)\" || { echo 'DBHUB_AUTH_TOKEN must hold at least one token' >&2; exit 1; }; exec node dist/index.js \"$@\"", "dbhub"]
CMD ["--transport", "http", "--config", "/app/dbhub.toml"]
