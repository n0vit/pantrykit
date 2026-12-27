import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { toNode } from './server/node.ts';
import { makeServer } from './server/web.ts';

const coreSrc = fileURLToPath(new URL('../../packages/core/src/', import.meta.url));
const dataSrc = fileURLToPath(new URL('../../packages/data/src/', import.meta.url));

/** The app's own server, inside Vite's. Its state lives as long as the process. */
const kitchen: Plugin = {
  name: 'kitchen',
  configureServer: ({ middlewares }) => {
    const serve = toNode(makeServer());
    middlewares.use((request, response, next) => {
      if (!/^\/(api|rpc)\b/.test(request.url ?? '')) return next();
      serve(request, response).catch(next);
    });
  },
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [kitchen],
  resolve: {
    alias: [
      { find: /^@pantrykit\/core$/, replacement: `${coreSrc}index.ts` },
      { find: /^@pantrykit\/data\/plugins$/, replacement: `${dataSrc}plugins/index.ts` },
      { find: /^@pantrykit\/data\/react$/, replacement: `${dataSrc}react.ts` },
      { find: /^@pantrykit\/data$/, replacement: `${dataSrc}index.ts` },
    ],
  },
});
