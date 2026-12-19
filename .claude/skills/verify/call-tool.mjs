#!/usr/bin/env node
// Calls one tool on the built server through a real MCP client and prints the result.
//   node .claude/skills/verify/call-tool.mjs --list
//   node .claude/skills/verify/call-tool.mjs execute_query '{"database_id":1,"sql":"SELECT 1"}'
// Defaults to an unreachable Metabase and a fake key, which is enough for anything that is
// decided before the request leaves the server. Set METABASE_URL, METABASE_API_KEY and
// MCP_MODE to override. Exits 1 if the tool reports an error.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

const [tool, args = '{}'] = process.argv.slice(2);
if (!tool) {
  console.error("usage: call-tool.mjs --list | TOOL '{json args}'");
  process.exit(2);
}
const client = new Client({ name: 'verify', version: '0.0.0' });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../../../dist/index.js', import.meta.url))],
  env: {
    METABASE_URL: 'http://127.0.0.1:9',
    METABASE_API_KEY: 'test-only',
    LOG_LEVEL: 'error',
    ...process.env,
  },
}));
try {
  if (tool === '--list') {
    for (const t of (await client.listTools()).tools) console.log(t.name);
  } else {
    const res = await client.callTool({ name: tool, arguments: JSON.parse(args) });
    console.log((res.content ?? []).map((c) => c.text ?? '').join('\n'));
    if (res.isError) process.exitCode = 1;
  }
} finally {
  await client.close();
}
