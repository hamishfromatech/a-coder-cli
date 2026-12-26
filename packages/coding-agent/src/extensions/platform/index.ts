/**
 * Built-in platform content/project tools. The platform session worker injects
 * this extension with the platform data dir and active workspace, so desktop
 * chat agents can create and edit widgets, canvases, documents and durable
 * projects instead of only talking about them.
 */

import type { ExtensionAPI, ExtensionFactory, ToolDefinition } from "../../core/extensions/types.ts";
import { PlatformClient, type PlatformClientOptions } from "./client.ts";
import { createContentTools } from "./content-tools.ts";
import { createProjectTool } from "./project-tools.ts";

export interface PlatformToolsOptions extends PlatformClientOptions {
	/** Global agent directory used for durable project files; defaults to the coding-agent agent dir. */
	readonly agentDir?: string;
	/** Override the durable projects directory (tests or custom layouts). */
	readonly projectsDir?: string;
}

export function createPlatformToolsExtension(options: PlatformToolsOptions = {}): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		const client = new PlatformClient({ dataDir: options.dataDir, workspaceId: options.workspaceId });
		for (const tool of createContentTools(client)) pi.registerTool(tool as ToolDefinition);
		const projectTool = createProjectTool({
			...(options.agentDir === undefined ? {} : { agentDir: options.agentDir }),
			...(options.projectsDir === undefined ? {} : { projectsDir: options.projectsDir }),
		});
		pi.registerTool(projectTool as ToolDefinition);
	};
}

export type { PlatformClientOptions } from "./client.ts";
export { PlatformClient } from "./client.ts";
export default createPlatformToolsExtension();
