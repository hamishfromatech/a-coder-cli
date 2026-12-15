import { describe, expect, it } from "vitest";
import { PredictionRequestRegistry } from "../src/core/prediction/request-registry.ts";

describe("PredictionRequestRegistry", () => {
	it("registers a request and reports its size", () => {
		const registry = new PredictionRequestRegistry();
		registry.register("a");
		expect(registry.size()).toBe(1);
	});

	it("cancels by token and returns whether anything was in flight", () => {
		const registry = new PredictionRequestRegistry();
		registry.register("a");
		expect(registry.cancel("a")).toBe(true);
		expect(registry.cancel("a")).toBe(false); // already gone
	});

	it("actually aborts the controller a caller handed out", () => {
		const registry = new PredictionRequestRegistry();
		const controller = registry.register("a");
		registry.cancel("a");
		expect(controller.signal.aborted).toBe(true);
	});

	it("treats a re-registered token as stale and aborts the earlier request", () => {
		const registry = new PredictionRequestRegistry();
		const first = registry.register("a");
		registry.register("a"); // same token, newer request
		expect(first.signal.aborted).toBe(true);
		expect(registry.size()).toBe(1); // replaced, not doubled
	});

	it("cancelAll aborts every in-flight request", () => {
		const registry = new PredictionRequestRegistry();
		const a = registry.register("a");
		const b = registry.register("b");
		expect(registry.cancelAll()).toBe(2);
		expect(a.signal.aborted).toBe(true);
		expect(b.signal.aborted).toBe(true);
		expect(registry.size()).toBe(0);
	});

	it("cancelAll on an empty registry is a no-op", () => {
		const registry = new PredictionRequestRegistry();
		expect(registry.cancelAll()).toBe(0);
	});

	it("remembers a cancel that arrived before the request existed", () => {
		// A client cancels as soon as it starts a replacement request, and registration happens
		// after an await. If the cancel is dropped the abandoned request runs to its full timeout,
		// and on a single-slot local server it blocks whatever comes next.
		const registry = new PredictionRequestRegistry();
		expect(registry.cancel("token")).toBe(false); // nothing in flight yet

		const controller = registry.register("token");
		expect(controller.signal.aborted).toBe(true);
	});

	it("only applies a remembered cancel to the token it named", () => {
		const registry = new PredictionRequestRegistry();
		registry.cancel("a");
		const other = registry.register("b"); // never cancelled
		expect(other.signal.aborted).toBe(false);
	});

	it("releasing by identity does not touch a newer request that reused the token", () => {
		// Token counters restart when a client remounts, so "same token" does not mean "same
		// request". Without the identity check, one finishing request aborts its replacement.
		const registry = new PredictionRequestRegistry();
		const first = registry.register("t");
		const second = registry.register("t"); // replaces and aborts the first
		expect(first.signal.aborted).toBe(true);
		expect(second.signal.aborted).toBe(false);

		registry.release("t", first); // stale cleanup from a request that is now dead
		expect(second.signal.aborted).toBe(false);
		expect(registry.size()).toBe(1);

		registry.release("t", second);
		expect(registry.size()).toBe(0);
	});
});
