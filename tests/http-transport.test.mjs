import test from 'node:test';
import assert from 'node:assert/strict';
import { Server } from '@modelcontextprotocol/server';
import { createHttpTransport, readHttpConfig } from '../.test-dist/transports/http.js';
import { registerTools } from '../.test-dist/tools/index.js';

const TOKEN = 'x'.repeat(40);
const tools = registerTools({});

const buildServer = () => {
  const server = new Server({ name: 'timetree-mcp', version: '0.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler('tools/list', async () => ({
    tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
  }));
  return server;
};

async function start(options = {}) {
  const transport = createHttpTransport({ buildServer, authToken: TOKEN, ...options });
  await new Promise((resolve) => transport.server.listen(0, '127.0.0.1', resolve));
  return { transport, base: `http://127.0.0.1:${transport.server.address().port}` };
}

const mcpHeaders = (extra = {}) => ({
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  ...extra,
});

async function rpc(base, body, headers) {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: mcpHeaders(headers), body: JSON.stringify(body) });
  const text = await res.text();
  const data = text.startsWith('event:') || text.startsWith('data:')
    ? JSON.parse(text.split('\n').find((line) => line.startsWith('data:')).slice(5))
    : text ? JSON.parse(text) : undefined;
  return { res, data };
}

test('health is open, unknown paths 404', async () => {
  const { transport, base } = await start();
  try {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  } finally {
    await transport.close();
  }
});

test('mcp rejects missing and wrong tokens with 401', async () => {
  const { transport, base } = await start();
  try {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const none = await rpc(base, body);
    assert.equal(none.res.status, 401);
    assert.equal(none.res.headers.get('www-authenticate'), 'Bearer');
    const wrong = await rpc(base, body, { Authorization: `Bearer ${'y'.repeat(40)}` });
    assert.equal(wrong.res.status, 401);
  } finally {
    await transport.close();
  }
});

test('disallowed Host header gets 403', async () => {
  const { transport, base } = await start({ allowedHosts: ['mcp.example.com'] });
  try {
    const { res } = await rpc(base, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${TOKEN}` });
    assert.equal(res.status, 403);
  } finally {
    await transport.close();
  }
});

test('oversized body gets 413', async () => {
  const { transport, base } = await start({ maxBodyBytes: 64 });
  try {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: mcpHeaders({ Authorization: `Bearer ${TOKEN}` }),
      body: 'a'.repeat(1000),
    });
    assert.equal(res.status, 413);
  } finally {
    await transport.close();
  }
});

test('initialize and tools/list round-trip over HTTP', async () => {
  const { transport, base } = await start();
  try {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const init = await rpc(base, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    }, auth);
    assert.equal(init.res.status, 200);
    assert.equal(init.data.result.serverInfo.name, 'timetree-mcp');

    const list = await rpc(base, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, auth);
    assert.equal(list.res.status, 200);
    assert.equal(list.data.result.tools.length, tools.length);
    assert.ok(list.data.result.tools.some((tool) => tool.name === 'list_calendars'));
  } finally {
    await transport.close();
  }
});

test('readHttpConfig requires a long token and applies defaults', () => {
  assert.throws(() => readHttpConfig({}), /HTTP_AUTH_TOKEN/);
  assert.throws(() => readHttpConfig({ HTTP_AUTH_TOKEN: 'short' }), /HTTP_AUTH_TOKEN/);
  const config = readHttpConfig({ HTTP_AUTH_TOKEN: TOKEN, HTTP_ALLOWED_HOSTS: ' a.example , b.example:8080 ' });
  assert.equal(config.host, '::');
  assert.equal(config.port, 3000);
  assert.deepEqual(config.allowedHosts, ['a.example', 'b.example:8080']);
});
