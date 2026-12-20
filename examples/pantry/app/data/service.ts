/** The one data service of the app: its cache policy, what its runs carry, and its plugins. */
import { Stream } from 'effect';
import type { HttpClient } from 'effect/http';
import type { Reactivity } from 'effect/reactivity';
import type { RpcClient } from 'effect/rpc';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { PantryHttp, PantryRpc } from '../../shared/contract.ts';
import { journal } from '../journal.ts';
import { Connection, waitForConnection } from '../plugins/offline.ts';
import { Dish, DishList } from './tags.ts';

/** The contract's operations as functions. Declarations take them as they are, or call them. */
export const http = Api.http(PantryHttp);
export const rpc = Api.rpc(PantryRpc);

/** What a run says to whoever shows it. The library never reads it. */
export interface RunMeta {
  /** What a toast says. `null`: no toast. */
  readonly toast: { readonly doing: string; readonly done: string } | null;
  /** Closing the tab meanwhile loses work. */
  readonly blocksUnload: boolean;
}

export class Data extends Api.service<
  Data,
  | HttpClient.HttpClient
  | RpcClient.Protocol
  | Reactivity.Reactivity
  | Plugins.PersistStore
  | Connection
>()('Data', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: { toast: null, blocksUnload: false } as RunMeta,
  plugins: [
    Plugins.focusRefetch(typeof document === 'undefined' ? Stream.never : Plugins.windowFocus),
    waitForConnection,
    // The old recipe counter still listens to the key 'dishes': see ui/OldWidget.tsx.
    Plugins.reactivityBridge(() => [['dishes', [DishList, Dish]]]),
    Plugins.log(journal.write),
  ],
}) {}
