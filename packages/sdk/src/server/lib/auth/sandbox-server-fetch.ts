import http from 'node:http';
import https from 'node:https';

/**
 * Server-side calls to a task's sandbox server. A sandbox server URL is the
 * public preview host ({task}-sandbox-server.<preview domain>). When the
 * deployment puts an identity gate in front of preview hosts (Cloudflare
 * Access), a call from the control plane to that public URL gets the gate's
 * sign-in page instead of the sandbox. ROOMOTE_SANDBOX_INTERNAL_PROXY_URL
 * points such calls at the preview proxy on the private network, carrying the
 * sandbox host in the Host header the proxy routes on. The run token still
 * authorizes every call.
 *
 * Node's fetch drops a caller-set Host header, so the internal hop uses
 * node:http(s) directly.
 */
const SANDBOX_SERVER_HOST = /-sandbox-server\./;

export function sandboxServerInternalTarget(
  url: string,
  internalProxyUrl: string | undefined = process.env
    .ROOMOTE_SANDBOX_INTERNAL_PROXY_URL,
): { origin: URL; host: string; path: string } | null {
  if (!internalProxyUrl?.trim()) return null;
  let parsed: URL;
  let origin: URL;
  try {
    parsed = new URL(url);
    origin = new URL(internalProxyUrl.trim());
  } catch {
    return null;
  }
  if (!SANDBOX_SERVER_HOST.test(parsed.hostname)) return null;
  return {
    origin,
    host: parsed.hostname,
    path: `${parsed.pathname}${parsed.search}`,
  };
}

function headersToRecord(headers: RequestInit['headers']): Record<string, string> {
  const record: Record<string, string> = {};
  new Headers(headers ?? {}).forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

function bodyToBuffer(body: RequestInit['body']): Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') return Buffer.from(body);
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body));
  throw new Error('Unsupported sandbox request body');
}

export async function sandboxServerFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const target = sandboxServerInternalTarget(url);
  if (!target) return fetch(input, init);

  const body = bodyToBuffer(init.body);
  const headers: Record<string, string> = {
    ...headersToRecord(init.headers),
    host: target.host,
    ...(body ? { 'content-length': String(body.length) } : {}),
  };
  const transport = target.origin.protocol === 'https:' ? https : http;

  return new Promise<Response>((resolve, reject) => {
    const request = transport.request(
      {
        protocol: target.origin.protocol,
        hostname: target.origin.hostname,
        port: target.origin.port || undefined,
        method: init.method ?? 'GET',
        path: target.path,
        headers,
        signal: init.signal ?? undefined,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (value === undefined) continue;
            for (const item of Array.isArray(value) ? value : [value]) {
              responseHeaders.append(key, item);
            }
          }
          const status = response.statusCode ?? 502;
          const nullBody = [101, 204, 205, 304].includes(status);
          resolve(
            new Response(nullBody ? null : Buffer.concat(chunks), {
              status,
              headers: responseHeaders,
            }),
          );
        });
      },
    );
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}
