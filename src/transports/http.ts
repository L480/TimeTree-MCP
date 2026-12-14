import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { McpServerFactory } from '@modelcontextprotocol/server';

export const MIN_TOKEN_LENGTH = 32;
export const MAX_BODY_BYTES = 1024 * 1024;

export interface HttpTransportOptions {
  buildServer: McpServerFactory;
  authToken: string;
  allowedHosts?: string[];
  maxBodyBytes?: number;
  onerror?: (error: Error) => void;
}

export interface HttpTransport {
  server: HttpServer;
  close: () => Promise<void>;
}

class BodyTooLargeError extends Error {}

const digest = (value: string) => createHash('sha256').update(value).digest();

function isAuthorized(header: string | undefined, token: string): boolean {
  const match = /^Bearer (.+)$/i.exec(header ?? '');
  const supplied = digest(match?.[1] ?? '');
  const expected = digest(token);
  return timingSafeEqual(supplied, expected) && match !== null;
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = body === undefined ? undefined : JSON.stringify(body);
  res.writeHead(status, payload === undefined ? headers : { 'Content-Type': 'application/json', ...headers });
  res.end(payload);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (declared > limit) {
    throw new BodyTooLargeError();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      throw new BodyTooLargeError();
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function toWebRequest(req: IncomingMessage, signal: AbortSignal, limit: number): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) {
      headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
  }
  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await readBody(req, limit) : undefined;
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, {
    method,
    headers,
    body: body && body.length > 0 ? new Uint8Array(body) : undefined,
    signal,
  });
}

async function writeWebResponse(response: Response, res: ServerResponse, signal: AbortSignal): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    headers['set-cookie'] = cookies;
  }
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  const stream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  signal.addEventListener('abort', () => stream.destroy(), { once: true });
  await new Promise<void>((resolve) => {
    stream.on('data', (chunk: Buffer) => {
      if (!res.write(chunk)) {
        stream.pause();
        res.once('drain', () => stream.resume());
      }
    });
    stream.on('end', () => {
      res.end();
      resolve();
    });
    stream.on('error', () => {
      res.destroy();
      resolve();
    });
    stream.on('close', resolve);
  });
}

export function createHttpTransport(options: HttpTransportOptions): HttpTransport {
  const limit = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const allowedHosts = options.allowedHosts?.map((host) => host.toLowerCase());
  const handler = createMcpHandler(options.buildServer, { onerror: options.onerror });

  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        controller.abort();
      }
    });
    try {
      const path = (req.url ?? '/').split('?')[0];

      if (path === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        send(res, 200, { status: 'ok' });
        return;
      }
      if (path !== '/mcp') {
        send(res, 404, { error: 'Not found' });
        return;
      }
      if (allowedHosts && !allowedHosts.includes((req.headers.host ?? '').toLowerCase())) {
        send(res, 403, { error: 'Host not allowed' });
        return;
      }
      if (!isAuthorized(req.headers.authorization, options.authToken)) {
        send(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
        return;
      }

      const request = await toWebRequest(req, controller.signal, limit);
      const response = await handler.fetch(request);
      await writeWebResponse(response, res, controller.signal);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        send(res, 413, { error: 'Request body too large' }, { Connection: 'close' });
        return;
      }
      options.onerror?.(error instanceof Error ? error : new Error(String(error)));
      send(res, 500, { error: 'Internal server error' });
    }
  });

  return {
    server,
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

export function readHttpConfig(env: NodeJS.ProcessEnv): { host: string; port: number; authToken: string; allowedHosts?: string[] } {
  const authToken = env.HTTP_AUTH_TOKEN ?? '';
  if (authToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(`HTTP_AUTH_TOKEN is required with TRANSPORT=http and must be at least ${MIN_TOKEN_LENGTH} characters`);
  }
  const port = Number((env.HTTP_PORT ?? '').trim() || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('HTTP_PORT must be an integer between 0 and 65535');
  }
  const allowedHosts = (env.HTTP_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  return {
    host: (env.HTTP_HOST ?? '').trim() || '::',
    port,
    authToken,
    allowedHosts: allowedHosts.length > 0 ? allowedHosts : undefined,
  };
}
