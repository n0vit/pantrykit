import { RegistryProvider } from '@effect/atom-react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { App } from '../app/ui/App.tsx';
import { makeServer, type Server } from '../server/web.ts';

const realFetch = globalThis.fetch;
let server: Server;
let asked: Array<string> = [];
/** How many requests had `part` in their address. */
export const requests = (part: string) => asked.filter((url) => url.includes(part)).length;

/** `fetch` is a whole server of its own for each test; nothing of the app is replaced. */
export const useServer = () => {
  beforeEach(async () => {
    localStorage.clear();
    server = makeServer();
    asked = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(
        typeof input === 'string' ? new URL(input, location.origin) : input,
        init
      );
      asked.push(request.url);
      return server.handler(request);
    }) as typeof fetch;
    await makeTrouble({ latency: 5 });
  });
  afterEach(async () => {
    cleanup();
    globalThis.fetch = realFetch;
    await server.dispose();
  });
};

export const request = (method: string, path: string, body?: unknown) =>
  fetch(`${location.origin}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
  });

export const makeTrouble = (trouble: {
  readonly latency?: number;
  readonly failReads?: boolean;
  readonly failWrites?: boolean;
}) => request('POST', '/chaos', { latency: 5, failReads: false, failWrites: false, ...trouble });

export const open = (initialValues?: Iterable<readonly [any, any]>) =>
  render(
    <RegistryProvider {...(initialValues === undefined ? {} : { initialValues })}>
      <App />
    </RegistryProvider>
  );

export const region = (name: string) => screen.getByRole('region', { name });
export const see = (text: string | RegExp, where = document.body) =>
  waitFor(() => {
    const shown = where.textContent ?? '';
    if (typeof text === 'string' ? !shown.includes(text) : !text.test(shown)) {
      throw new Error(`No ${text} in: ${shown}`);
    }
  });
export const click = (name: string | RegExp, where: HTMLElement = document.body) =>
  act(async () => {
    const buttons = Array.from(where.querySelectorAll('button, input[type=checkbox]'));
    const named = buttons.find((button) => {
      const text = `${button.getAttribute('aria-label') ?? ''} ${(button.closest('label') ?? button).textContent}`;
      return typeof name === 'string' ? text.includes(name) : name.test(text);
    });
    if (named === undefined) throw new Error(`No button ${name}`);
    (named as HTMLElement).click();
  });
