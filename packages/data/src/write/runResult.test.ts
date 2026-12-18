import { Cause, Option, pipe } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { describe, expect, it } from 'vitest';
import * as RunResult from './runResult.ts';

describe('RunResult', () => {
  it('constructs and guards every lifecycle state', () => {
    const states: ReadonlyArray<RunResult.RunResult<number, string, number>> = [
      RunResult.idle,
      RunResult.queued,
      RunResult.running(Option.some(40)),
      RunResult.success(42),
      RunResult.failure(Cause.fail('boom')),
      RunResult.interrupted,
    ];

    expect(states.map(RunResult.isIdle)).toEqual([true, false, false, false, false, false]);
    expect(states.map(RunResult.isQueued)).toEqual([false, true, false, false, false, false]);
    expect(states.map(RunResult.isRunning)).toEqual([false, false, true, false, false, false]);
    expect(states.map(RunResult.isPending)).toEqual([false, true, true, false, false, false]);
    expect(states.map(RunResult.isSettled)).toEqual([false, false, false, true, true, true]);
    expect(states.map(RunResult.isSuccess)).toEqual([false, false, false, true, false, false]);
    expect(states.map(RunResult.isFailure)).toEqual([false, false, false, false, true, false]);
    expect(states.map(RunResult.isInterrupted)).toEqual([false, false, false, false, false, true]);
    expect(RunResult.running()).toEqual({ _tag: 'Running', progress: Option.none() });
  });

  it('matches RunState without onIdle and RunResult with onIdle (data-first & data-last)', () => {
    const runStateHandlers = {
      onQueued: () => 'queued',
      onRunning: (progress: Option.Option<number>) => `running:${Option.getOrElse(progress, () => 0)}`,
      onSuccess: (value: number) => `ok:${value}`,
      onFailure: () => 'failed',
      onInterrupted: () => 'interrupted',
    };

    const runStates: ReadonlyArray<RunResult.RunState<number, string, number>> = [
      RunResult.queued,
      RunResult.running(Option.some(50)),
      RunResult.success(7),
      RunResult.failure(Cause.fail('nope')),
      RunResult.interrupted,
    ];

    expect(runStates.map((s) => RunResult.match(s, runStateHandlers))).toEqual([
      'queued',
      'running:50',
      'ok:7',
      'failed',
      'interrupted',
    ]);
    expect(runStates.map((s) => pipe(s, RunResult.match(runStateHandlers)))).toEqual([
      'queued',
      'running:50',
      'ok:7',
      'failed',
      'interrupted',
    ]);

    const runResultHandlers = { onIdle: () => 'idle', ...runStateHandlers };
    const idleResult: RunResult.RunResult<number, string, number> = RunResult.idle;
    expect(RunResult.match(idleResult, runResultHandlers)).toBe('idle');
    expect(pipe(idleResult, RunResult.match(runResultHandlers))).toBe('idle');
  });

  it('matchWithError splits typed errors and defects (data-first & data-last)', () => {
    const handlers = {
      onIdle: () => 'idle',
      onQueued: () => 'queued',
      onRunning: () => 'running',
      onSuccess: (v: number) => `ok:${v}`,
      onError: (e: string) => `error:${e}`,
      onDefect: (d: unknown) => `defect:${String(d)}`,
      onInterrupted: () => 'interrupted',
    };

    const typedFail: RunResult.RunResult<number, string, number> = RunResult.failure(Cause.fail('taken'));
    const defectFail: RunResult.RunResult<number, string, number> = RunResult.failure(Cause.die('boom'));

    expect(RunResult.matchWithError(typedFail, handlers)).toBe('error:taken');
    expect(pipe(typedFail, RunResult.matchWithError(handlers))).toBe('error:taken');
    expect(RunResult.matchWithError(defectFail, handlers)).toBe('defect:boom');
    expect(pipe(defectFail, RunResult.matchWithError(handlers))).toBe('defect:boom');

    const stateOnlyHandlers = {
      onQueued: () => 'queued',
      onRunning: () => 'running',
      onSuccess: (v: number) => `ok:${v}`,
      onError: (e: string) => `error:${e}`,
      onDefect: (d: unknown) => `defect:${String(d)}`,
      onInterrupted: () => 'interrupted',
    };
    const stateFail: RunResult.RunState<number, string, number> = RunResult.failure(Cause.fail('lost'));
    expect(RunResult.matchWithError(stateFail, stateOnlyHandlers)).toBe('error:lost');
    expect(pipe(stateFail, RunResult.matchWithError(stateOnlyHandlers))).toBe('error:lost');
  });

  it('projects to AsyncResult via toAsyncResult', () => {
    expect(RunResult.toAsyncResult(RunResult.idle)).toEqual(AsyncResult.initial(false));
    expect(RunResult.toAsyncResult(RunResult.queued)).toEqual(AsyncResult.initial(true));
    expect(RunResult.toAsyncResult(RunResult.running(Option.some(1)))).toEqual(AsyncResult.initial(true));
    const ok = RunResult.toAsyncResult(RunResult.success(42));
    expect(AsyncResult.isSuccess(ok) && ok.value).toBe(42);
    const err = RunResult.toAsyncResult(RunResult.failure(Cause.fail('bad')));
    expect(AsyncResult.isFailure(err) && Cause.findErrorOption(err.cause)).toEqual(Option.some('bad'));
    const int = RunResult.toAsyncResult(RunResult.interrupted);
    expect(AsyncResult.isInterrupted(int)).toBe(true);
  });
});
