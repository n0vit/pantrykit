# Pantry: the data core in a real app

```sh
npm run example          # the app and its server, in Vite
npm run example:script   # the same data layer in Node, without React
npx vitest run examples  # the app against its server, and over fakes
```

- `shared/contract.ts`: the `HttpApi` and the `RpcGroup`. Knows nothing of a cache.
- `server/`: the server, in memory, with switches that slow it down or break it.
- `app/data/`: the declarations. Start here.
- `app/planner.ts`: the Effect consumer, which the screens and the script share.
- `app/layers.ts`, `app/runtime.ts`: the app without React, and what joins them.
- `app/ui/`: the React consumer.
- `app/plugins/offline.ts`: a plugin the app wrote for itself.

Things to try: click + many times with **Slow** on; rename a dish to `Paella`; start an import and close its panel; go **Offline**, change something, come back; open the app in two windows.

What each part shows: the table in [docs/data-core/design.md](../../docs/data-core/design.md).
