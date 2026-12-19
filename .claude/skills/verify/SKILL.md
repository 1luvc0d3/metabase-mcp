---
name: verify
description: Run the built metabase-mcp server and exercise a change through a real MCP client. Use after changing server behaviour and before opening a PR, in addition to scripts/check.sh.
---

# Verify a change in metabase-mcp

The unit and integration tests mock Metabase, so they can pass while the running server is broken. Use test data only. Run commands from the repo root.

## Build

```bash
npm ci          # only if node_modules is missing
npm run build
```

## Exercise the change

Pick the smallest level that reaches the code you changed.

**1. Decided inside the server** (guardrails, validation, tool registration, modes). No Metabase needed:

```bash
node .claude/skills/verify/call-tool.mjs --list
node .claude/skills/verify/call-tool.mjs execute_query '{"database_id":1,"sql":"DROP TABLE users"}'
```

The first lists 12 tools in the default `read` mode, or 22 with `MCP_MODE=write`. The second must exit 1 with `SQL validation failed`. A `SELECT` gets past the guardrails and fails with `fetch failed`, because the default Metabase URL is unreachable.

**2. HTTP transport or auth.** Needs local port binding, which the Claude Code sandbox may block:

```bash
METABASE_URL=http://metabase.invalid METABASE_API_KEY=test-only MCP_TRANSPORT=http \
  MCP_HTTP_PORT=3999 MCP_AUTH_TOKENS=dev:dev-token-0123456789 node dist/index.js
```

Run it in the background. It is ready when `curl -sf http://127.0.0.1:3999/health` returns `"status":"ok"`. A `POST /mcp` without a token must return 401. Stop the process you started when done.

**3. Metabase requests or responses.** Needs Docker. Follow "End-to-end tests" in `CLAUDE.md`. If Docker isn't available, say so: the `e2e result` CI job covers it on the PR.

## Report

Show the real output for the changed behaviour and for one input that should fail. If a step didn't run, name it and say why; don't report the change as verified.
