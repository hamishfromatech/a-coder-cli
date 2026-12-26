// Single source of truth for the dependency lifecycle scripts the shipped
// installer locks intentionally allow. Both the coding-agent shrinkwrap and
// install-lock generators import this map so the two artifacts cannot drift.
export const allowedInstallScriptPackages = new Map([
	["@google/genai@2.32.0", "preinstall is a no-op in the published package"],
	["esbuild@0.28.1", "postinstall verifies or installs the platform binary from pinned optionalDependencies"],
	[
		"koffi@3.5.1",
		"transcribe-cpp dependency; install copies the pinned platform prebuild from @koromix/koffi-* (source build only when no prebuild matches)",
	],
	["protobufjs@7.6.6", "postinstall only warns about protobufjs version scheme mismatches"],
]);
