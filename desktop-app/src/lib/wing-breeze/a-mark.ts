import aBursts from "./a-mark-bursts.json";
import type { DeepPartial, WingBreezeSettings } from "./engine";

const aPreset = aBursts as DeepPartial<WingBreezeSettings>;

/** The A-Coder mark's resting dissolve; the exit drives it to 100. */
export const A_MARK_REST_DISSOLVE = aPreset.dissolve?.strengthPct ?? 0;

/** A vertical A wants a bottom hinge, a small sway and a lot of side room. */
export const A_MARK_SETTINGS: DeepPartial<WingBreezeSettings> = {
	...aPreset,
	background: null,
	wing: { ...aPreset.wing, widthPct: 40, dotSize: 1, offsetXPct: 0, offsetYPct: -1 },
};

/** How long the A takes to shed its last dots. */
export const A_MARK_DISSOLVE_MS = 1100;
