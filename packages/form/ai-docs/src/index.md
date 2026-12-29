# `@pantrykit/form` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/form` is an Effect-first schema-driven form engine built around immutable `FormModel` state, memoized node-tree validation, keyed row trees, fine-grained atoms, and incremental persistence:

- **`@pantrykit/form`**: `Form`, `FormSchema`, `FormModel` (with monotonic `revision`, `sourceStream`, and `bindSubmit`), `FormSpec`, `FormCommand` / `FormEvent`, `FormFact`, `applyFact`, `replayFacts`, `FormPath`, `PathTopic`, `RowTarget`, `Segment`, `Field` (including `Field.external`), `FormPlugin` (with `onFact`), `BoundSubmit`, `Subscribable`, `PickOrNew`, form error classes (`FormNotReady`, `FormAlreadySeeded`, `FormInvalid`, `FormSaving`, `FieldAbsent`), and path-indexed atom builders (`atomsOf`, `issuesOf`, `rowKeysOf`, `rowEditsOf`, `initialOf`, `submitStateOf`, `formIssuesOf`, `sourceStatusOf`, `derived`, `byValue`).
- **`@pantrykit/form/persist`**: `Persist` (`diff`, `list`, `field`), `Runner`, and `makeRunner` for incremental `commitAt`-backed writes under `none`, `submit`, and `live` policies.
- **`@pantrykit/form/react`**: `useForm`, `useSubmit` (supporting both `(form, save, options?)` and pre-bound `(bound, options?)`), `useField`, `useFieldValue`, `useFieldResult`, `useFieldIssues`, `useFieldStatus`, `useFieldMeta`, `useFieldActions`, `useFieldRows`, `useRowActions`, `useFieldVariant`, `useSubmitState`, `useFormIssues`, `useSourceStatus`, `useTextField`, and text codecs (`NumberText`, `IntegerText`, `BigDecimalText`).
- **`@pantrykit/form/testing`**: `FormTest` (`make`, `gateCheck`, `gateRowCheck`, `replay`), `FormHarness`, `GatedCheck`, `GatedRowCheck`, `GateInvocation`, `NotificationTracker`, and `TrackTopic` for deterministic tests with `TestClock`, `Deferred`-gated async checks, path notification tracking, and `FormFact` replay.

Use the compiled TypeScript examples linked below as canonical patterns. Decide every nested struct, union, and list of structs explicitly in `FormSchema.fromStruct`.
