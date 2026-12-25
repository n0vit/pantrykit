/**
 * Incremental persistence over a form's public reading and `commitAt` APIs.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Array as Arr,
  Cause,
  Duration,
  Effect,
  Equal,
  Exit,
  FiberSet,
  HashMap,
  Match,
  Option,
  Result,
  Schema,
  type Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from 'effect';
import {
  BindingKey,
  type FieldApi,
  Form,
  type FormApi,
  FormBindingKey,
  type ListReading,
} from '../engine/engine.ts';
import { pathKey } from '../engine/path.ts';

/**
 * Decides when the edits of a form become commands of their own. It reads the form through its
 * public API (`Form.reading(s)`, `serverIssues`) and acknowledges what the server took with
 * `commitAt`, so a part that was written reads clean and a part that was not stays dirty.
 */

// ---------------------------------------------------------------------------------------------
// Diff

/** What the input holds against the baseline, rows matched by their domain id. */
export interface Changes<Row> {
  readonly added: ReadonlyArray<Row>;
  readonly removed: ReadonlyArray<Row>;
  /** The same id on both sides with rows that are not equal. */
  readonly updated: ReadonlyArray<{ readonly before: Row; readonly after: Row }>;
}

const byId = <Row>(rows: ReadonlyArray<Row>, id: (row: Row) => string): ReadonlyMap<string, Row> =>
  new Map(rows.map((row) => [id(row), row] as const));

export const diff = <Row>(
  before: ReadonlyArray<Row>,
  after: ReadonlyArray<Row>,
  id: (row: Row) => string
): Changes<Row> => {
  const was = byId(before, id);
  const now = byId(after, id);
  return {
    added: Arr.filter(after, (row) => !was.has(id(row))),
    removed: Arr.filter(before, (row) => !now.has(id(row))),
    updated: Arr.flatMap(after, (row) =>
      Option.match(Option.fromUndefinedOr(was.get(id(row))), {
        onNone: () => [],
        onSome: (earlier) => (Equal.equals(earlier, row) ? [] : [{ before: earlier, after: row }]),
      })
    ),
  };
};

// ---------------------------------------------------------------------------------------------
// Status

/**
 * No entry for an item means nothing is being written for it. `Blocked`: its change cannot be
 * written as it is (an issue the form holds on the row, or a row the writer's codec refuses).
 */
export type ItemStatus<E> =
  | { readonly _tag: 'Saving' }
  | { readonly _tag: 'Failed'; readonly error: E }
  | { readonly _tag: 'Blocked' };

const saving: ItemStatus<never> = { _tag: 'Saving' };
const blocked: ItemStatus<never> = { _tag: 'Blocked' };

// ---------------------------------------------------------------------------------------------
// The runner

/**
 * Scheduler serializing persistence writes by key while running distinct keys concurrently.
 *
 * @stability experimental
 * @category persist
 * @since 0.1.0
 */
export interface Runner {
  readonly run: <A, E>(key: string, write: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

interface KeyLock {
  readonly sem: Semaphore.Semaphore;
  active: number;
}

/**
 * Creates a default per-key serial `Runner` that evicts idle key locks via ref-counting so
 * long-lived forms with dynamic row ids do not retain unbounded semaphore entries.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const makeRunner = (): Runner => {
  const locks = new Map<string, KeyLock>();
  return {
    run: (key, write) =>
      Effect.suspend(() => {
        let entry = locks.get(key);
        if (entry === undefined) {
          entry = { sem: Semaphore.makeUnsafe(1), active: 0 };
          locks.set(key, entry);
        }
        entry.active++;
        const current = entry;
        return current.sem.withPermits(1)(write).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              current.active--;
              if (current.active === 0 && locks.get(key) === current) {
                locks.delete(key);
              }
            })
          )
        );
      }),
  };
};

// ---------------------------------------------------------------------------------------------
// A list

export type ListPolicy = 'none' | 'submit' | 'live';

export interface ListOptions<Held, Row, E> {
  /** How a row the form holds (its Input) becomes the domain row the writers are given. */
  readonly row: Schema.Codec<Row, Held>;
  /**
   * `none`: nothing is written here, the form's own save carries the value. `submit`: `flush`
   * writes. `live`: every change is written as it is made.
   */
  readonly policy: ListPolicy;
  /** For `live`: how long the list must stand still before its changes are written; none by default. */
  readonly debounce?: Duration.Input;
  /** Optional custom write scheduler; defaults to a self-evicting per-key serial runner. */
  readonly runner?: Runner;
  /** A kind of change with no writer is not persisted here: its rows stay dirty. */
  readonly write: {
    readonly add?: (row: Row) => Effect.Effect<void, E>;
    readonly remove?: (row: Row) => Effect.Effect<void, E>;
    readonly update?: (after: Row, before: Row) => Effect.Effect<void, E>;
  };
}

export interface ListPersist<Row, E> {
  /**
   * The baseline against the input now, as domain rows: what a save would send, or the preview of
   * it. A row the `row` codec cannot take is left out; its status says `Blocked` once a write
   * reaches it.
   */
  readonly changes: Effect.Effect<Changes<Row>>;
  /** By row id, from the list's schema identity. */
  readonly status: SubscriptionRef.SubscriptionRef<HashMap.HashMap<string, ItemStatus<E>>>;
  /**
   * Writes every change now, removals first, then updates, then additions; one that fails stays
   * dirty with status `Failed` and does not stop the others, nor does a `Blocked` row. A change the
   * length bounds held back is tried again after the others, so a removal under a minimum goes once
   * the addition that makes room is acknowledged. A `Failed` item is tried again. For `live` it is
   * "retry all".
   */
  readonly flush: Effect.Effect<{
    readonly done: ReadonlyArray<string>;
    readonly failed: ReadonlyArray<string>;
    readonly blocked: ReadonlyArray<string>;
  }>;
  /** Writes the item's current change again, after it `Failed` or to take a fix made since. */
  readonly retry: (id: string) => Effect.Effect<void>;
}

/**
 * One row's change. `held` is the form's row it is acknowledged with: the input's, or the
 * baseline's for a removal. A domain row is `None` where the `row` codec refused it; `blocked`
 * also covers an issue the form holds at or under the row.
 */
type Op<Held, Row> = { readonly id: string; readonly held: Held; readonly blocked: boolean } & (
  | { readonly _tag: 'Add'; readonly row: Option.Option<Row> }
  | { readonly _tag: 'Remove'; readonly row: Option.Option<Row> }
  | {
      readonly _tag: 'Update';
      readonly after: Option.Option<Row>;
      readonly before: Option.Option<Row>;
    }
);

/**
 * The baseline after the server took `op`. An added row goes where the input has it (after the
 * nearest row before it that the baseline holds), so a list that is saved row by row ends in the
 * order it was entered; an id the baseline already holds is replaced, not doubled.
 */
const acknowledged =
  <Held, Row>(op: Op<Held, Row>, id: (held: Held) => string, input: ReadonlyArray<Held>) =>
  (initial: ReadonlyArray<Held>): ReadonlyArray<Held> => {
    const is = (held: Held) => id(held) === op.id;
    return Match.value(op).pipe(
      Match.tag('Add', ({ held: row }) => {
        if (initial.some(is)) return initial.map((held) => (is(held) ? row : held));
        const position = input.findIndex(is);
        const before = new Set(input.slice(0, Math.max(position, 0)).map(id));
        const after = Arr.findLastIndex(initial, (held) => before.has(id(held)));
        return Option.match(after, {
          onNone: () => (position < 0 ? [...initial, row] : [row, ...initial]),
          onSome: (index) => [...initial.slice(0, index + 1), row, ...initial.slice(index + 1)],
        });
      }),
      Match.tag('Remove', () => Arr.filter(initial, (held) => !is(held))),
      Match.tag('Update', ({ held: row }) => initial.map((held) => (is(held) ? row : held))),
      Match.exhaustive
    );
  };

type Attempt = 'done' | 'failed' | 'blocked' | 'idle';

/** A write ready to run: the change, its writer, and the input the change was read from. */
interface Ready<Held, Row, E> {
  readonly op: Op<Held, Row>;
  readonly run: Effect.Effect<void, E>;
  readonly input: ReadonlyArray<Held>;
}

/**
 * Writes a list of the form row by row, keyed by the list's schema identity (`rows(…, { id })`,
 * `values({ id })`), which a list without one lacks: that is a defect. A row is written only when
 * the form holds no issue at or under it and the `row` codec takes it; otherwise its status is
 * `Blocked` and the other rows go on. A change that would take the server's list past the
 * schema's length bounds is `Blocked` too, until the writes around it make room; the list's
 * other rules are the server's.
 */
export const list = <I, O, Held, Row, E>(
  form: FormApi<I, O>,
  field: FieldApi<ReadonlyArray<Held>>,
  options: ListOptions<Held, Row, E>
): Effect.Effect<ListPersist<Row, E>, never, Scope.Scope> =>
  Effect.gen(function* () {
    if (field[BindingKey] !== form[FormBindingKey]) {
      return yield* Effect.die(
        new Error('Persist.list: the field belongs to another form or to no form')
      );
    }
    const found = Form.identity(field);
    if (Option.isNone(found)) {
      return yield* Effect.die(
        new Error('Persist.list: the list has no row identity in its schema')
      );
    }
    const id = found.value;
    const { policy, write } = options;
    const decode = Schema.decodeOption(options.row);
    const runner = options.runner ?? makeRunner();
    const status = yield* SubscriptionRef.make(HashMap.empty<string, ItemStatus<E>>());
    const fibers = yield* FiberSet.make();
    /** The change an item last failed with: it is not written again until it differs. */
    const failed = new Map<string, Op<Held, Row>>();
    /** Items with a write waiting its turn: one more would read the same current change. */
    const waiting = new Set<string>();
    const length = Form.lengthBounds(field);
    /** Read and changed under `gate` only, with the acknowledged list beside them. */
    const inFlight: Record<Op<Held, Row>['_tag'], Set<string>> = {
      Add: new Set(),
      Remove: new Set(),
      Update: new Set(),
    };
    /** Items the length bounds held back: an acknowledged write may have made room for them. */
    const heldBack = new Set<string>();
    const gate = Semaphore.makeUnsafe(1);

    /**
     * The changes a write may be made for. A list the input or the baseline has no place for (a
     * removed parent row, a row the user added) has none: `commitAt` could not acknowledge a
     * write there, so it would be sent again on every model change.
     */
    const opsOf = (reading: ListReading<Held>): ReadonlyArray<Op<Held, Row>> => {
      if (Option.isNone(reading.input) || Option.isNone(reading.initial)) return [];
      const input = reading.input.value;
      const blockedIds = new Set(
        Arr.filterMap(input, (held, index) =>
          reading.blockedRows.has(index) ? Result.succeed(id(held)) : Result.failVoid
        )
      );
      const changed = diff(reading.initial.value, input, id);
      const op = (held: Held) => ({ id: id(held), held, blocked: blockedIds.has(id(held)) });
      return [
        ...changed.removed.map((held): Op<Held, Row> => {
          const row = decode(held);
          const base = op(held);
          return { ...base, blocked: base.blocked || Option.isNone(row), _tag: 'Remove', row };
        }),
        ...Arr.filterMap(changed.updated, ({ before, after }) => {
          const was = decode(before);
          const now = decode(after);
          // The domain row did not change: what the user changed is nothing the server keeps.
          if (Option.isSome(was) && Equal.equals(was, now)) return Result.failVoid;
          const base = op(after);
          return Result.succeed<Op<Held, Row>>({
            ...base,
            blocked: base.blocked || Option.isNone(was) || Option.isNone(now),
            _tag: 'Update',
            after: now,
            before: was,
          });
        }),
        ...changed.added.map((held): Op<Held, Row> => {
          const row = decode(held);
          const base = op(held);
          return { ...base, blocked: base.blocked || Option.isNone(row), _tag: 'Add', row };
        }),
      ];
    };

    /** The write for `op`; `None` for a kind with no writer, or a row the codec refused. */
    const writes = (op: Op<Held, Row>): Option.Option<Effect.Effect<void, E>> =>
      Match.value(op).pipe(
        Match.tag('Add', ({ row }) =>
          Option.flatMap(row, (value) => Option.fromUndefinedOr(write.add?.(value)))
        ),
        Match.tag('Remove', ({ row }) =>
          Option.flatMap(row, (value) => Option.fromUndefinedOr(write.remove?.(value)))
        ),
        Match.tag('Update', ({ after, before }) =>
          Option.flatMap(Option.all({ after, before }), (rows) =>
            Option.fromUndefinedOr(write.update?.(rows.after, rows.before))
          )
        ),
        Match.exhaustive
      );

    const hasWriter = (op: Op<Held, Row>): boolean =>
      Match.value(op).pipe(
        Match.tag('Add', () => write.add !== undefined),
        Match.tag('Remove', () => write.remove !== undefined),
        Match.tag('Update', () => write.update !== undefined),
        Match.exhaustive
      );

    const opsIn = (reading: ListReading<Held>) => Arr.filter(opsOf(reading), hasWriter);

    const setStatus = (key: string, next: Option.Option<ItemStatus<E>>) =>
      SubscriptionRef.update(status, (held) =>
        Option.match(next, {
          onNone: () => HashMap.remove(held, key),
          onSome: (value) => HashMap.set(held, key, value),
        })
      );

    /**
     * Whether the server's list stays inside the length bounds once `op` lands, with what is in
     * flight counted as landed. Only a removal can break a minimum and only an addition a maximum,
     * so a list the server already holds out of bounds can still be brought back.
     */
    const withinLength = (op: Op<Held, Row>, acknowledged: number): boolean =>
      Match.value(op).pipe(
        Match.tag('Add', () => acknowledged + inFlight.Add.size + 1 <= length.max),
        Match.tag('Remove', () => {
          const left = acknowledged - inFlight.Remove.size - 1;
          return left >= length.min || (left === 0 && length.emptyAllowed);
        }),
        Match.tag('Update', () => true),
        Match.exhaustive
      );

    /**
     * The item's write, counted in flight before the gate opens again; how the attempt ends when
     * there is none to make.
     */
    const decide = (key: string): Effect.Effect<Result.Result<Ready<Held, Row, E>, Attempt>> =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const reading = yield* Form.listReading(field);
          const op = Arr.findFirst(opsIn(reading), (candidate) => candidate.id === key);
          heldBack.delete(key);
          if (Option.isNone(op)) {
            failed.delete(key);
            yield* setStatus(key, Option.none());
            return Result.fail('idle');
          }
          const fits = withinLength(
            op.value,
            Option.match(reading.initial, { onNone: () => 0, onSome: (rows) => rows.length })
          );
          if (!fits) heldBack.add(key);
          const run = op.value.blocked || !fits ? Option.none() : writes(op.value);
          if (Option.isNone(run)) {
            yield* setStatus(key, Option.some(blocked));
            return Result.fail('blocked');
          }
          const before = failed.get(key);
          if (before !== undefined && Equal.equals(before, op.value)) return Result.fail('failed');
          inFlight[op.value._tag].add(key);
          yield* setStatus(key, Option.some(saving));
          return Result.succeed({
            op: op.value,
            run: run.value,
            input: Option.getOrElse(reading.input, () => []),
          });
        })
      );

    /** The item's current change, written under its key; what the server took is acknowledged. */
    const attempt = (key: string): Effect.Effect<Attempt> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.flatMap(
          decide(key),
          Result.match({
            onFailure: Effect.succeed,
            onSuccess: ({ op, run, input }) => {
              let landed = false;
              const release = gate.withPermits(1)(
                Effect.sync(() => {
                  if (!landed) {
                    landed = true;
                    inFlight[op._tag].delete(op.id);
                  }
                })
              );
              return Effect.flatMap(
                Effect.exit(restore(Effect.suspend(() => run))),
                Exit.match({
                  onSuccess: () =>
                    gate
                      .withPermits(1)(
                        form.commitAt(field, acknowledged(op, id, input)).pipe(
                          Effect.ensuring(
                            Effect.sync(() => {
                              landed = true;
                              inFlight[op._tag].delete(op.id);
                            })
                          )
                        )
                      )
                      .pipe(
                        Effect.andThen(setStatus(key, Option.none())),
                        Effect.as<Attempt>('done')
                      ),
                  onFailure: (cause) =>
                    release.pipe(
                      Effect.andThen(
                        Result.match(Cause.findError(cause), {
                          onSuccess: (error) =>
                            Effect.sync(() => failed.set(key, op)).pipe(
                              Effect.andThen(
                                setStatus(
                                  key,
                                  Option.some<ItemStatus<E>>({ _tag: 'Failed', error })
                                )
                              ),
                              Effect.as<Attempt>('failed')
                            ),
                          onFailure: (defectCause) =>
                            setStatus(key, Option.none()).pipe(
                              Effect.andThen(Effect.failCause(defectCause))
                            ),
                        })
                      )
                    ),
                })
              ).pipe(
                Effect.onExit((exit) =>
                  Exit.isFailure(exit)
                    ? release.pipe(Effect.andThen(setStatus(key, Option.none())))
                    : Effect.void
                )
              );
            },
          })
        )
      );

    const isolate = (effect: Effect.Effect<Attempt>): Effect.Effect<Attempt> =>
      Effect.fiberId.pipe(
        Effect.flatMap((myId) =>
          Effect.exit(effect).pipe(
            Effect.flatMap(
              Exit.match({
                onSuccess: Effect.succeed,
                onFailure: (cause) =>
                  Cause.hasInterruptsOnly(cause) &&
                  [...Cause.interruptors(cause)].some((id) => id !== myId)
                    ? Effect.failCause(cause)
                    : Effect.logError('Persist.list write threw', cause).pipe(
                        Effect.as<Attempt>('failed')
                      ),
              })
            )
          )
        )
      );

    const attemptUnderKey = (key: string) => isolate(runner.run(key, attempt(key)));

    const changes = Effect.map(Form.listReading(field), (reading): Changes<Row> => {
      const ops = opsOf(reading);
      return {
        added: Arr.flatMap(ops, (op) => (op._tag === 'Add' ? Option.toArray(op.row) : [])),
        removed: Arr.flatMap(ops, (op) => (op._tag === 'Remove' ? Option.toArray(op.row) : [])),
        updated: Arr.flatMap(ops, (op) =>
          op._tag === 'Update'
            ? Option.toArray(Option.all({ before: op.before, after: op.after }))
            : []
        ),
      };
    });

    /** Items blocked in a pass that wrote something are tried again: it may have made room. */
    const pass = (
      keys: ReadonlyArray<string>
    ): Effect.Effect<ReadonlyArray<readonly [string, Attempt]>> =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(keys, (key) =>
          Effect.map(attemptUnderKey(key), (outcome) => [key, outcome] as const)
        );
        const again = outcomes.flatMap(([key, outcome]) => (outcome === 'blocked' ? [key] : []));
        if (again.length === 0 || !outcomes.some(([, outcome]) => outcome === 'done')) {
          return outcomes;
        }
        const retried = new Map(yield* pass(again));
        return outcomes.map(([key, outcome]) => [key, retried.get(key) ?? outcome] as const);
      });

    const flush = Effect.gen(function* () {
      if (policy === 'none') return { done: [], failed: [], blocked: [] };
      failed.clear();
      const outcomes = yield* pass(opsIn(yield* Form.listReading(field)).map((op) => op.id));
      const keysWhere = (wanted: Attempt) =>
        outcomes.flatMap(([key, outcome]) => (outcome === wanted ? [key] : []));
      return {
        done: keysWhere('done'),
        failed: keysWhere('failed'),
        blocked: keysWhere('blocked'),
      };
    });

    const retry = (key: string) =>
      policy === 'none'
        ? Effect.void
        : isolate(
            runner.run(
              key,
              Effect.sync(() => {
                failed.delete(key);
              }).pipe(Effect.andThen(attempt(key)))
            )
          ).pipe(Effect.asVoid);

    if (policy === 'live') {
      const kick = (key: string): Effect.Effect<void> =>
        waiting.has(key)
          ? Effect.void
          : Effect.sync(() => waiting.add(key)).pipe(
              Effect.andThen(
                FiberSet.run(
                  fibers,
                  isolate(
                    runner.run(
                      key,
                      Effect.suspend(() => {
                        waiting.delete(key);
                        return attempt(key);
                      })
                    )
                  ).pipe(
                    // Not left to the next reading: a debounce would hold the held-back items too.
                    Effect.tap((outcome) =>
                      outcome === 'done'
                        ? Effect.forEach([...heldBack], kick, { discard: true })
                        : Effect.void
                    )
                  )
                )
              ),
              Effect.asVoid
            );

      const delay = Duration.fromInputUnsafe(options.debounce ?? Duration.zero);
      yield* Form.listReadings(field).pipe(
        (readings) => (Duration.isZero(delay) ? readings : Stream.debounce(readings, delay)),
        Stream.runForEach((reading) =>
          Effect.gen(function* () {
            // A `Blocked` item whose change went away is visited once more to clear its status.
            const held = yield* SubscriptionRef.get(status);
            const keys = new Set([
              ...opsIn(reading).map((op) => op.id),
              ...failed.keys(),
              ...HashMap.keys(HashMap.filter(held, (item) => item._tag === 'Blocked')),
            ]);
            yield* Effect.forEach([...keys], kick, { discard: true });
          })
        ),
        Effect.forkScoped
      );
    }

    return { changes, status, flush, retry };
  });

// ---------------------------------------------------------------------------------------------
// A field

export interface FieldOptions<A, E> {
  /** Writes the value the user picked or typed. */
  readonly write: (value: A) => Effect.Effect<void, E>;
  /** How long a value must stand still before it is written; none for a pick, a few hundred ms for text. */
  readonly debounce?: Duration.Input;
  /** Optional custom write scheduler; defaults to a self-evicting per-key serial runner. */
  readonly runner?: Runner;
  /** What the field shows when the write failed. */
  readonly message?: (error: E) => string;
}

export interface FieldPersist<E> {
  /** `None` when nothing is being written for the field. */
  readonly status: SubscriptionRef.SubscriptionRef<Option.Option<ItemStatus<E>>>;
  /**
   * Immediately writes the field's current pending change (bypassing debounce).
   * Closing the enclosing `Scope` cancels any pending debounced write that has not flushed yet.
   */
  readonly flush: Effect.Effect<void>;
  /** Writes the field's current value again, after it `Failed`. */
  readonly retry: Effect.Effect<void>;
}

/**
 * Writes the field as it changes: when the input differs from its baseline and nothing holds the
 * field back, the value is written and then acknowledged with `commitAt`. A value the user changed
 * again meanwhile stays dirty and is written next. A failed write leaves the field dirty with a
 * server issue on it, and the same value is not written again until it changes or `retry`.
 * Closing the enclosing `Scope` cancels any pending debounced write; call `flush` first to save it.
 */
export const field = <I, O, A, E>(
  form: FormApi<I, O>,
  target: FieldApi<A>,
  options: FieldOptions<A, E>
): Effect.Effect<FieldPersist<E>, never, Scope.Scope> =>
  Effect.gen(function* () {
    if (target[BindingKey] !== form[FormBindingKey]) {
      return yield* Effect.die(
        new Error('Persist.field: the field belongs to another form or to no form')
      );
    }
    const runner = options.runner ?? makeRunner();
    const status = yield* SubscriptionRef.make(Option.none<ItemStatus<E>>());
    let failedWith: Option.Option<A> = Option.none();

    const runnerKey = `field:${pathKey(target.path)}`;
    const attempt = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const reading = yield* Form.reading(target);
        const pending =
          Option.isSome(reading.input) &&
          Option.isSome(reading.initial) &&
          !Equal.equals(reading.initial.value, reading.input.value)
            ? reading.input
            : Option.none<A>();
        if (Option.isNone(pending)) {
          failedWith = Option.none();
          return yield* SubscriptionRef.set(status, Option.none());
        }
        const value = pending.value;
        if (reading.blocked || Option.exists(failedWith, (was) => Equal.equals(was, value))) return;
        yield* SubscriptionRef.set(status, Option.some(saving));
        const exit = yield* Effect.exit(restore(Effect.suspend(() => options.write(value))));
        const postExit = yield* Effect.exit(
          Exit.match(exit, {
            onSuccess: () =>
              Effect.sync(() => {
                failedWith = Option.none();
              }).pipe(
                Effect.andThen(form.commitAt(target, () => value)),
                Effect.andThen(SubscriptionRef.set(status, Option.none()))
              ),
            onFailure: (cause) =>
              Result.match(Cause.findError(cause), {
                onSuccess: (error) =>
                  Effect.gen(function* () {
                    // The user moved on while the write ran: the next pass writes or settles what is
                    // there now, and a failure for a value the field no longer holds says nothing
                    // (and must not suppress writing it again if the user returns to it).
                    const now = yield* Form.reading(target);
                    if (!Option.exists(now.input, (held) => Equal.equals(held, value))) {
                      failedWith = Option.none();
                      return yield* SubscriptionRef.set(status, Option.none());
                    }
                    failedWith = Option.some(value);
                    // The empty path is the form's root, which is not under the field: the issue lands on it.
                    yield* form.serverIssues(
                      [{ path: [], message: options.message?.(error) ?? 'Could not save' }],
                      { under: target }
                    );
                    yield* SubscriptionRef.set(
                      status,
                      Option.some<ItemStatus<E>>({ _tag: 'Failed', error })
                    );
                  }),
                onFailure: (defectCause) =>
                  Cause.hasInterruptsOnly(defectCause)
                    ? SubscriptionRef.set(status, Option.none()).pipe(
                        Effect.andThen(Effect.failCause(defectCause))
                      )
                    : Effect.sync(() => {
                        failedWith = Option.none();
                      }).pipe(
                        Effect.andThen(SubscriptionRef.set(status, Option.none())),
                        Effect.andThen(Effect.logError('Persist.field write threw', defectCause))
                      ),
              }),
          })
        );
        if (Exit.isFailure(postExit)) {
          const postCause = postExit.cause;
          if (Cause.hasInterruptsOnly(postCause)) {
            yield* SubscriptionRef.set(status, Option.none());
            return yield* Effect.failCause(postCause);
          }
          failedWith = Option.none();
          yield* SubscriptionRef.set(status, Option.none());
          yield* Effect.logError('Persist.field write threw', postCause);
        }
      })
    );

    const run = runner.run(runnerKey, attempt);
    const delay = Duration.fromInputUnsafe(options.debounce ?? Duration.zero);

    yield* Form.readings(target).pipe(
      Stream.changesWith((a, b) => Equal.equals(a, b)),
      Stream.tap((reading) =>
        Effect.sync(() => {
          const prev = failedWith;
          if (
            Option.isSome(prev) &&
            !Option.exists(reading.input, (held) => Equal.equals(held, prev.value))
          ) {
            failedWith = Option.none();
          }
        })
      ),
      (readings) => (Duration.isZero(delay) ? readings : Stream.debounce(readings, delay)),
      Stream.mapEffect(() => Effect.exit(run)),
      Stream.runDrain,
      Effect.forkScoped
    );

    return {
      status,
      flush: run,
      retry: runner.run(
        runnerKey,
        Effect.sync(() => {
          failedWith = Option.none();
        }).pipe(Effect.andThen(attempt))
      ),
    };
  });

/**
 * Namespace for diffing keyed lists and persisting lists or fields incrementally via `commitAt`.
 *
 * @stability experimental
 * @category persist
 * @since 0.1.0
 */
export const Persist = { diff, list, field };
