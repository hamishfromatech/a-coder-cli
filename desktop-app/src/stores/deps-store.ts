import { create } from "zustand";

/**
 * Bundled-tool status shared by the boot surface, the boot-failure card, and
 * Settings > General > Bundled tools. The Rust side stages the bundle on first
 * launch (`ensure_dependencies`) and reports the same shape read-only
 * (`dependencies_status`), so both paths feed this store.
 */

export type DepsFix = "restage" | "xcodeCommandLineTools" | "manual";

export interface ToolStatus {
	id: string;
	label: string;
	required: boolean;
	available: boolean;
	source: "bundled" | "system" | null;
	version: string | null;
	bundled: boolean;
	/** What the user loses without this tool, in their language. */
	blocks: string;
	fix: DepsFix | null;
}

export interface DependencyReport {
	firstRun: boolean;
	staged: boolean;
	tools: ToolStatus[];
}

interface DepsState {
	report: DependencyReport | null;
	setReport: (report: DependencyReport) => void;
	clear: () => void;
}

export const useDepsStore = create<DepsState>((set) => ({
	report: null,
	setReport: (report) => set({ report }),
	clear: () => set({ report: null }),
}));

/** Missing required tools, i.e. the ones worth surfacing in the boot card. */
export function missingRequired(report: DependencyReport | null): ToolStatus[] {
	return report?.tools.filter((tool) => tool.required && !tool.available) ?? [];
}
