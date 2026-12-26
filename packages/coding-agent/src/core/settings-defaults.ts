/**
 * Runtime defaults shared by settings accessors and extensions. Values match the defaults the
 * settings manager applies when a key is absent.
 */
export const SETTINGS_DEFAULTS = {
	codemode: {
		mode: "on",
		inlineBudget: 0,
	},
} as const;
