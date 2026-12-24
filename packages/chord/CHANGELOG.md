# Changelog

## [Unreleased]

### Added

- Upstream v1.x delta/sqlite surface needed by Durable v1.11: `@earendil-works/chord/watch` (`Watch`, `NativeWatch`, `WatchHandle`, `WatchCall`, `WatchEnd`, `NativeWatchHandle`), the `./json` export, delta `PendingOps` (`delta/pending.ts`), `opAt()` and `ownedSlice()`, and sqlite `BOUND_LIMIT` (`LIMIT +?`). Durable uses these directly; the rest of this fork's Chord stays on its existing architecture.

- Vendored from upstream Pi v1.4.0 (`packages/chord`), versioned in lockstep with this fork.
