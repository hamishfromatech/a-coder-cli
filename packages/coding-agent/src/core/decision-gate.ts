/**
 * Unified decision-model layer.
 *
 * System One decision models answer typed questions (`choice`, `noul`, `score`)
 * in one non-autoregressive pass. This module centralises everything the
 * consumers in the coding agent share:
 *
 * - resolution and per-target caching of the decision model to use
 *   (`settings.decisions`, or a caller override such as `autoContinue`);
 * - one place to post an invocation (so every consumer goes through the same
 *   auth-aware `DecisionsModels`);
 * - a bounded decision trace (`getTrace()`) recording what each gate decided,
 *   with which model, engine and latency, for UI display and tests.
 *
 * Consumers keep their own question sets, thresholds and local guards:
 * `decision-policy.ts` (auto-continue), `permission-classifier.ts` (auto-mode
 * permission gate), `skills-triage.ts`, `mcp/triage.ts`, `cron/triage.ts`,
 * `tools/decide.ts`.
 */

import type { DecisionsApi, DecisionsModel } from "@earendil-works/pi-ai";
import type { DecisionsModels } from "@earendil-works/pi-ai/compat";
import type { DecisionsSettings } from "./settings-manager.ts";
import { resolveDecideModel } from "./tools/decide.ts";

/** What asked a decision question. */
export type DecisionUse = "auto-continue" | "permission" | "triage" | "cron-triage" | "decide" | "project-fit";

/** Which engine produced a decision. */
export type DecisionEngine = "decision" | "llm" | "local";

/** One recorded decision, newest last. */
export interface DecisionTraceEntry {
	readonly at: number;
	readonly use: DecisionUse;
	/** Served decision model id, or the main model id for the LLM fallback. */
	readonly model?: string;
	/** Decision model, LLM fallback, or local deterministic guards. */
	readonly engine: DecisionEngine;
	/** The action the gate took (auto-continue action, permission action, ...). */
	readonly action: string;
	readonly latencyMs?: number;
	readonly reason?: string;
	/** Machine-readable summary (probabilities, scores, ...). */
	readonly detail?: string;
}

export interface DecisionGateOptions {
	readonly models: DecisionsModels;
	/** Reads the effective `settings.decisions` at resolution time. */
	readonly getSettings: () => DecisionsSettings;
	/** Maximum trace entries kept in memory. Default 100. */
	readonly maxTrace?: number;
}

export interface DecisionGateResolveOptions {
	/** Overrides `settings.decisions.provider`. */
	readonly provider?: string;
	/** Overrides `settings.decisions.model`. */
	readonly model?: string;
	/** Allow the OpenRouter cloud fallback when no local server answers. Default: true. */
	readonly allowRemoteFallback?: boolean;
}

/** Cheap placeholder input: resolution must not require real state. */
const PROBE_INPUT = { state: "probe", questions: { probe: { type: "noul" as const, instructions: "probe" } } };
const DEFAULT_MAX_TRACE = 100;

export class DecisionGate {
	readonly models: DecisionsModels;
	private readonly getSettings: () => DecisionsSettings;
	private readonly maxTrace: number;
	private readonly resolved = new Map<string, DecisionsModel<DecisionsApi> | "unavailable">();
	private readonly trace: DecisionTraceEntry[] = [];

	constructor(options: DecisionGateOptions) {
		this.models = options.models;
		this.getSettings = options.getSettings;
		this.maxTrace = Math.max(1, options.maxTrace ?? DEFAULT_MAX_TRACE);
	}

	/**
	 * Resolve and cache the decision model for `options` (falls back to
	 * `settings.decisions`). Returns undefined when no model is reachable;
	 * that outcome is cached too, so callers never pay repeated probe
	 * latencies. `reset()` clears the cache after settings change.
	 */
	async resolve(options: DecisionGateResolveOptions = {}): Promise<DecisionsModel<any> | undefined> {
		const configured = this.getSettings();
		const provider = options.provider ?? configured.provider;
		const model = options.model ?? configured.model;
		const remote = options.allowRemoteFallback !== false;
		const key = `${provider ?? ""}\0${model ?? ""}\0${remote ? "any" : "local"}`;
		const cached = this.resolved.get(key);
		if (cached === "unavailable") return undefined;
		if (cached !== undefined) return cached;
		try {
			const resolved = await resolveDecideModel(
				this.models,
				{
					...PROBE_INPUT,
					...(provider ? { provider } : {}),
					...(model ? { model } : {}),
				},
				{
					models: this.models,
					settings: {
						...(provider ? { provider } : {}),
						...(model ? { model } : {}),
					},
					...(remote ? {} : { allowRemoteFallback: false }),
				},
			);
			this.resolved.set(key, resolved);
			return resolved;
		} catch {
			this.resolved.set(key, "unavailable");
			return undefined;
		}
	}

	/** Append one decision to the bounded trace. */
	record(entry: Omit<DecisionTraceEntry, "at">): void {
		this.trace.push({ at: Date.now(), ...entry });
		if (this.trace.length > this.maxTrace) this.trace.splice(0, this.trace.length - this.maxTrace);
	}

	/** Recent decisions, oldest first. */
	getTrace(): readonly DecisionTraceEntry[] {
		return [...this.trace];
	}

	clearTrace(): void {
		this.trace.length = 0;
	}

	/** Forget resolved models; the next resolve() probes again. */
	reset(): void {
		this.resolved.clear();
	}
}
