/**
 * Scoped controller definitions separating immutable identity `props` from local or URL-backed `state`.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Array as Arr,
  BigDecimal,
  DateTime,
  Effect,
  Equal,
  HashMap,
  HashSet,
  Option,
  type Schema,
  Scope,
  Struct,
} from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';
import { CurrentPlace, type PlaceScope } from './place.ts';

/**
 * Context passed to a controller's `setup` function inside the opening's child `Scope`.
 *
 * `AtomRegistry`, `CurrentPlace`, and `Scope.Scope` are provided in `setup`'s Effect context.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ControllerSetupContext<Props, State> {
  readonly props: Props;
  readonly state: Atom.Writable<State>;
  readonly scope: PlaceScope;
  readonly registry: AtomRegistry.AtomRegistry;
  /**
   * Mounts `atom` in `registry` for the lifetime of this controller's `scope` and returns it unchanged,
   * so controller-scoped state survives tab switches or unmounted readers without leaking after close.
   */
  readonly mount: <A extends Atom.Atom<any>>(atom: A) => A;
}

/**
 * Configuration passed to `defineController`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface ControllerOptions<
  Params extends object,
  K extends keyof Params,
  Value,
  R,
> {
  readonly params: Schema.Schema<Params>;
  /** Param keys identifying an instance. Remaining keys form the mutable `state`. */
  readonly props: ReadonlyArray<K>;
  /** Optional custom identity encoder for `props` (defaults to a deterministic serializer supporting `undefined`, `null`, and `bigint`). */
  readonly key?: ((props: Pick<Params, K>) => string) | undefined;
  /** Scoped initialization executed once per opening; released when the place closes. */
  readonly setup: (
    ctx: ControllerSetupContext<Pick<Params, K>, Omit<Params, K>>
  ) => Effect.Effect<Value, never, R>;
}

/**
 * Materialized instance of a controller stored inside a `PlaceScope`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ControllerInstance<Props, State, Value> {
  readonly scope: PlaceScope;
  readonly props: Props;
  readonly state: Atom.Writable<State>;
  readonly value: Value;
}

/**
 * Reusable controller definition serving both URL-backed routes and local window/drawer hosts.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ControllerDef<Params, Props, State, Value, R> {
  /** Unique symbol key inside `PlaceScope.store` (safe across HMR reloads). */
  readonly id: symbol;
  readonly name: string;
  readonly params: Schema.Schema<Params>;
  /** Equal for params that differ only in `state`; different keys identify separate instances. */
  readonly key: (params: Params) => string;
  /** Opens (or retrieves) the controller instance inside `scope`. */
  readonly open: (
    scope: PlaceScope,
    params: Params,
    url?: Option.Option<Atom.Writable<Params>>
  ) => Effect.Effect<ControllerInstance<Props, State, Value>, never, R | AtomRegistry.AtomRegistry>;
}

const makeUrlState = <Params, State>(
  scope: PlaceScope,
  url: Atom.Writable<Params>,
  initial: State,
  stateOf: (params: Params) => State,
  join: (whole: Params, state: State) => Params,
  isOwn: (params: Params) => boolean
): Effect.Effect<Atom.Writable<State>, never, Scope.Scope> =>
  Effect.gen(function* () {
    let open = true;
    let last = initial;
    const stopClose = scope.onClose(() => {
      open = false;
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        open = false;
        stopClose();
      })
    );
    return Atom.writable(
      (get) => {
        const whole = get(url);
        if (open && isOwn(whole)) last = stateOf(whole);
        return last;
      },
      (ctx, next: State) => {
        const whole = ctx.get(url);
        if (!open || !isOwn(whole)) return;
        const joined = join(whole, next);
        if (!Equal.equals(whole, joined)) ctx.set(url, joined);
      }
    );
  });

const isPlainObject = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value);
  if (proto === null || proto === Object.prototype) return true;
  if (Object.getPrototypeOf(proto) !== null) return false;
  const ctor = (proto as { readonly constructor?: unknown }).constructor;
  return typeof ctor === 'function' && ctor.name === 'Object';
};

const encodeKeyValue = (value: unknown, normalizeZero = false): string => {
  if (value === undefined) return 'u';
  if (value === null) return 'n';
  switch (typeof value) {
    case 'boolean':
      return value ? 'b:1' : 'b:0';
    case 'number':
      if (Number.isNaN(value)) return 'd:NaN';
      if (Object.is(value, -0)) return normalizeZero ? 'd:0' : 'd:-0';
      return `d:${String(value)}`;
    case 'bigint':
      return `i:${value.toString()}`;
    case 'string':
      return `s:${JSON.stringify(value)}`;
    case 'symbol':
      return value.description === undefined ? 'y:u' : `y:${JSON.stringify(value.description)}`;
    case 'function':
      throw new Error('Controller key props cannot contain functions');
    default: {
      if (value instanceof Date) {
        return `t:${Number.isNaN(value.getTime()) ? 'NaN' : value.toISOString()}`;
      }
      if (DateTime.isDateTime(value)) {
        const zone = DateTime.isZoned(value)
          ? value.zone._tag === 'Offset'
            ? `offset:${String(value.zone.offset)}`
            : `named:${JSON.stringify(value.zone.id)}`
          : 'utc';
        return `dt:${String(DateTime.toEpochMillis(value))}:${zone}`;
      }
      if (BigDecimal.isBigDecimal(value)) {
        return `dec:${BigDecimal.format(BigDecimal.normalize(value))}`;
      }
      if (value instanceof RegExp) {
        return `r:${JSON.stringify(value.source)}:${value.flags}`;
      }
      if (value instanceof URL) {
        return `url:${JSON.stringify(value.href)}`;
      }
      if (value instanceof Set) {
        return `set:[${Array.from(value, (v) => encodeKeyValue(v, true)).sort().join(',')}]`;
      }
      if (value instanceof Map) {
        const entries = Array.from(
          value.entries(),
          ([k, v]) => `[${encodeKeyValue(k, true)},${encodeKeyValue(v, normalizeZero)}]`
        ).sort();
        return `map:[${entries.join(',')}]`;
      }
      if (ArrayBuffer.isView(value)) {
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return `bin:${value.constructor.name}:[${bytes.join(',')}]`;
      }
      if (Option.isOption(value)) {
        return Option.isSome(value)
          ? `opt:some(${encodeKeyValue(value.value, normalizeZero)})`
          : 'opt:none';
      }
      if (HashSet.isHashSet(value)) {
        return `hset:[${Array.from(value, (v) => encodeKeyValue(v, true)).sort().join(',')}]`;
      }
      if (HashMap.isHashMap(value)) {
        const entries = Array.from(
          value,
          ([k, v]) => `[${encodeKeyValue(k, true)},${encodeKeyValue(v, normalizeZero)}]`
        ).sort();
        return `hmap:[${entries.join(',')}]`;
      }
      if (Array.isArray(value)) {
        return `[${value.map((v) => encodeKeyValue(v, normalizeZero)).join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.length === 0 && !isPlainObject(value)) {
        const proto = Object.getPrototypeOf(value);
        const name = (proto?.constructor as { readonly name?: string } | undefined)?.name || 'Object';
        throw new Error(
          `Controller key props cannot encode ${name} instances without enumerable properties; provide a custom key function`
        );
      }
      const entries = keys
        .sort()
        .map((k) => `${JSON.stringify(k)}:${encodeKeyValue(record[k], normalizeZero)}`);
      return `{${entries.join(',')}}`;
    }
  }
};

/**
 * Defines a scoped controller splitting `params` into immutable `props` and mutable `state`.
 * Passing `url` to `controller.open` stores `state` in the URL atom with stale-write protection;
 * omitting `url` stores `state` locally inside the place opening.
 *
 * `setup` receives `Scope.Scope`, `CurrentPlace`, and `AtomRegistry.AtomRegistry` in its Effect context,
 * so Effect-native `Atom.get`, `Atom.set`, `Atom.update`, `Atom.refresh`, and `Atom.mount` work directly.
 *
 * @stability experimental
 * @category constructors
 * @since 0.2.0
 */
export const defineController = <
  Params extends object,
  K extends keyof Params,
  Value,
  R = never,
>(
  name: string,
  options: ControllerOptions<Params, K, Value, R>
): ControllerDef<
  Params,
  Pick<Params, K>,
  Omit<Params, K>,
  Value,
  Exclude<R, Scope.Scope | CurrentPlace | AtomRegistry.AtomRegistry>
> => {
  type Props = Pick<Params, K>;
  type State = Omit<Params, K>;
  type CleanR = Exclude<R, Scope.Scope | CurrentPlace | AtomRegistry.AtomRegistry>;
  const id = Symbol(name);
  const split = (params: Params) => ({
    props: Struct.pick(params, options.props) as Props,
    state: Struct.omit(params, options.props) as State,
  });
  const keyOfProps = (props: Props): string =>
    options.key !== undefined
      ? options.key(props)
      : encodeKeyValue(Arr.map(options.props, (prop) => props[prop]));
  const key = (params: Params): string => keyOfProps(split(params).props);

  const ensureSameKey = (instance: ControllerInstance<Props, State, Value>, expectedKey: string) => {
    const actualKey = keyOfProps(instance.props);
    if (actualKey !== expectedKey) {
      return Effect.die(
        new Error(
          `${name}: controller is already open in this place for key ${actualKey} (requested ${expectedKey})`
        )
      );
    }
    return Effect.succeed(instance);
  };

  const def: ControllerDef<Params, Props, State, Value, CleanR> = {
    id,
    name,
    params: options.params,
    key,
    open: (scope, params, url = Option.none()) =>
      Effect.gen(function* () {
        const expectedKey = key(params);
        const existing = scope.store.peek<ControllerInstance<Props, State, Value>>(id);
        if (Option.isSome(existing)) {
          return yield* ensureSameKey(existing.value, expectedKey);
        }
        const registry = yield* AtomRegistry.AtomRegistry;
        const services = yield* Effect.context<CleanR>();
        const instance = yield* scope.store.get(
          id,
          Effect.gen(function* () {
            const opened = split(params);
            const join = (whole: Params, next: State): Params =>
              ({ ...next, ...Struct.pick(whole, options.props) }) as Params;
            const state = yield* Option.match(url, {
              onNone: () => Effect.succeed(Atom.make<State>(opened.state)),
              onSome: (urlAtom) =>
                makeUrlState(
                  scope,
                  urlAtom,
                  opened.state,
                  (whole) => split(whole).state,
                  join,
                  (whole) => key(whole) === expectedKey
                ),
            });
            yield* Effect.acquireRelease(
              Effect.sync(() => registry.mount(state)),
              (unmount) => Effect.sync(unmount)
            );
            const innerScope = yield* Effect.scope;
            const mount = <A extends Atom.Atom<any>>(atom: A): A => {
              const unmount = registry.mount(atom);
              Effect.runSync(Scope.addFinalizer(innerScope, Effect.sync(unmount)));
              return atom;
            };
            const value = yield* (options
              .setup({ props: opened.props, state, scope, registry, mount })
              .pipe(
                Effect.provideService(Scope.Scope, innerScope),
                Effect.provideService(CurrentPlace, scope),
                Effect.provideService(AtomRegistry.AtomRegistry, registry),
                Effect.provideContext(services)
              ) as Effect.Effect<Value, never, Scope.Scope>);
            return {
              scope,
              props: opened.props,
              state,
              value,
            };
          })
        );
        return yield* ensureSameKey(instance, expectedKey);
      }),
  };

  return Equal.byReferenceUnsafe(def);
};
