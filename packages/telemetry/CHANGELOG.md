# Changelog

## [Unreleased]

## [0.81.0] - 2026-12-26

### Added

- Ported upstream v1.x telemetry updates: `telemetryNow()` anchored microsecond wall clock shared with Chord SQLite stores, memory/render span updates and the in-memory context export.

## [0.85.1] - 2026-09-05

## [0.85.0] - 2026-09-04

## [0.84.4] - 2026-08-28

## [0.84.3] - 2026-08-24

## [0.84.2] - 2026-08-14

## [0.84.1] - 2026-08-07

## [0.84.0] - 2026-08-06

### Added

- Ported from upstream Pi 1.4: `metrics.ts` (typed metrics), `render.ts`, propagation/carrier types, stored traces/spans and `TelemetryStore` queries, and the expanded conformance suite. Adds the `./render` export.

- Added the callback-based telemetry context contract, shared no-op context, deterministic in-memory reference adapter, reusable adapter conformance suite, typed serializable schema utilities, and multi-schema typed span starters with explicit child propagation.
