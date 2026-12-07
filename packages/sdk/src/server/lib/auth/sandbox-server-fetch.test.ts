import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  sandboxServerFetch,
  sandboxServerInternalTarget,
} from './sandbox-server-fetch';

describe('sandboxServerInternalTarget', () => {
  it('maps a sandbox server host to the internal proxy', () => {
    expect(
      sandboxServerInternalTarget(
        'https://2jlpwb61ztizb-sandbox-server.aeero.dev/trpc/commands.steer?batch=1',
        'http://preview-proxy:8081',
      ),
    ).toEqual({
      origin: new URL('http://preview-proxy:8081'),
      host: '2jlpwb61ztizb-sandbox-server.aeero.dev',
      path: '/trpc/commands.steer?batch=1',
    });
  });

  it('leaves every call on the public URL when no internal proxy is set', () => {
    expect(
      sandboxServerInternalTarget(
        'https://abc-sandbox-server.aeero.dev/trpc',
        undefined,
      ),
    ).toBeNull();
  });

  it('never reroutes a host that is not a sandbox server', () => {
    expect(
      sandboxServerInternalTarget(
        'https://abc-website.aeero.dev/',
        'http://preview-proxy:8081',
      ),
    ).toBeNull();
  });
});

describe('sandboxServerFetch', () => {
  let server: http.Server;
  let seen: { host?: string; method?: string; path?: string; body: string; auth?: string };

  beforeEach(async () => {
    seen = { body: '' };
    server = http.createServer((req, res) => {
      seen.host = req.headers.host;
      seen.method = req.method;
      seen.path = req.url;
      seen.auth = req.headers.authorization;
      req.on('data', (chunk: Buffer) => (seen.body += chunk.toString()));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    process.env.ROOMOTE_SANDBOX_INTERNAL_PROXY_URL = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    delete process.env.ROOMOTE_SANDBOX_INTERNAL_PROXY_URL;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends the call to the internal proxy with the sandbox host and the run token', async () => {
    const response = await sandboxServerFetch(
      'https://abc-sandbox-server.aeero.dev/trpc/commands.steer?batch=1',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer run-token',
          'content-type': 'application/json',
        },
        body: '{"0":{"json":{"message":"hi"}}}',
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(seen).toEqual({
      host: 'abc-sandbox-server.aeero.dev',
      method: 'POST',
      path: '/trpc/commands.steer?batch=1',
      auth: 'Bearer run-token',
      body: '{"0":{"json":{"message":"hi"}}}',
    });
  });
});
