## Mutations, serial lanes, in-flight deduplication, and `Data.runs`

By default every mutation invocation starts its own run immediately. Opt into FIFO serialization (`serial`) or single in-flight deduplication (`dedupe`) per mutation.
