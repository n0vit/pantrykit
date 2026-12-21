import { Option } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import { describe, expect, it } from 'vitest';
import { atomTest, successValue } from '../test/atom.ts';
import { Field } from './Field.ts';
import { atomsOf, derived, issuesOf, type FieldAtoms } from './FieldAtoms.ts';
import type { FieldIssue } from './FormError.ts';

const t = atomTest();

const makeExternalAtoms = <A>(initial: A, isRequired = false) => {
  let current = initial;
  const valueRef = { listeners: new Set<() => void>() };
  const listeners = valueRef.listeners;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  let issues: ReadonlyArray<FieldIssue> = [];
  let rejected: Option.Option<string> = Option.none();
  const atoms: FieldAtoms = {
    value: derived((get) => {
      void get(Atom.make(0));
      return AsyncResult.success(current);
    }),
    issues: () => derived(() => issues),
    status: derived(() => ({ isDirty: current !== initial, isEdited: current !== initial, isChecking: false })),
    rejected: derived(() => rejected),
    meta: { isRequired },
    set: (next) => {
      current = next as A;
      notify();
    },
    type: (next) => {
      current = next as A;
      notify();
    },
    update: (f) => {
      current = f(current) as A;
      notify();
    },
    blur: () => undefined,
    reset: () => {
      current = initial;
      notify();
      return true;
    },
    reject: (text) => {
      rejected = Option.some(text);
      notify();
    },
    accept: () => {
      rejected = Option.none();
      notify();
    },
  };
  return {
    atoms,
    get: () => current,
    setIssues: (next: ReadonlyArray<FieldIssue>) => {
      issues = next;
    },
  };
};

describe('Field.external', () => {
  it('reads and writes through the supplied FieldAtoms', () => {
    const ext = makeExternalAtoms<Option.Option<string>>(Option.some('x'), true);
    const field = Field.external<Option.Option<string>>(ext.atoms);
    const atoms = atomsOf(field);

    expect(successValue(t.registry().get(atoms.value))).toEqual(Option.some('x'));
    expect(atoms.meta.isRequired).toBe(true);

    atoms.set(Option.none());
    expect(ext.get()).toEqual(Option.none());

    atoms.update(() => Option.some('y'));
    expect(ext.get()).toEqual(Option.some('y'));

    atoms.reset();
    expect(ext.get()).toEqual(Option.some('x'));
  });

  it('exposes supplied issues and ignores revealIssues override', () => {
    const ext = makeExternalAtoms('a');
    ext.setIssues([{ message: 'Too short', path: [] }]);
    const field = Field.external<string>(ext.atoms);

    expect(t.registry().get(issuesOf(field))).toEqual([{ message: 'Too short', path: [] }]);
    expect(t.registry().get(issuesOf(Field.revealIssues(field, 'blur')))).toEqual([
      { message: 'Too short', path: [] },
    ]);
  });

  it('opens a child via external at and caches the handle per key', () => {
    const state = { n: 1, unit: 'G' };
    const nExt = makeExternalAtoms(state.n, true);
    const unitExt = makeExternalAtoms(state.unit, true);
    const parentExt = makeExternalAtoms(state, true);
    const adapted = Field.external<typeof state>(parentExt.atoms, {
      at: (key) =>
        key === 'n'
          ? Field.external(nExt.atoms)
          : Field.external(unitExt.atoms),
    });

    const n = Field.at(adapted, 'n');
    expect(Field.at(adapted, 'n')).toBe(n);
    atomsOf(n).set(2);
    expect(nExt.get()).toBe(2);
    atomsOf(Field.at(adapted, 'unit')).set('Ml');
    expect(unitExt.get()).toBe('Ml');
  });

  it('throws when opening children, some, or row on an external field without at', () => {
    const ext = makeExternalAtoms<ReadonlyArray<{ readonly a: string }>>([{ a: 'x' }]);
    const field = Field.external<ReadonlyArray<{ readonly a: string }>>(ext.atoms);

    expect(() => Field.at(field as never, 'a' as never)).toThrow(/outside a form/);
    expect(() => Field.some(field as never)).toThrow(/outside a form/);
    expect(() => Field.row(field, 'row-0' as never)).toThrow(/outside a form/);
  });
});
