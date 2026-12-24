/**
 * Codemode
 *
 * The `codemode` tool as an extension: the model writes JavaScript that calls other tools and
 * runs non-LLM models (classifiers, image generation). The CLI loads it as a built-in extension;
 * SDK sessions add `createCodemodeExtension()` to the resource loader's extension factories.
 *
 * `codemode` is registered inactive. Enable it through the `defaultTools` setting (as below) or
 * `setActiveTools()`.
 */

import {
	createAgentSession,
	createCodemodeExtension,
	DefaultResourceLoader,
	getAgentDir,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

const cwd = process.cwd();
const settingsManager = SettingsManager.create(cwd, getAgentDir());

const resourceLoader = new DefaultResourceLoader({
	cwd,
	agentDir: getAgentDir(),
	extensionFactories: [createCodemodeExtension({ mode: "on" })],
});
await resourceLoader.reload();

// `+name` adds to the configured default tools instead of replacing them.
settingsManager.applyOverrides({ defaultTools: ["+codemode"] });

await createAgentSession({
	cwd,
	agentDir: getAgentDir(),
	settingsManager,
	resourceLoader,
	sessionManager: SessionManager.create(cwd, getAgentDir()),
});
