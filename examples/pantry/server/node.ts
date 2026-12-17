import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { Server } from './web.ts';

/** Serves a web handler from Node's http server. */
export const toNode =
  ({ handler }: Server) =>
  async (request: IncomingMessage, response: ServerResponse) => {
    const abort = new AbortController();
    response.on('close', () => abort.abort());
    const body = request.method === 'GET' || request.method === 'HEAD' ? null : Readable.toWeb(request);
    const answer = await handler(
      new Request(`http://${request.headers.host}${request.url}`, {
        method: request.method ?? 'GET',
        headers: request.headers as Record<string, string>,
        body: body as ReadableStream | null,
        signal: abort.signal,
        duplex: 'half',
      } as RequestInit)
    );
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    if (answer.body === null) return void response.end();
    const stream = Readable.fromWeb(answer.body as never);
    stream.on('error', () => response.end());
    stream.pipe(response);
  };
