/**
 * Build a ProjectService from the CLI's model registry and settings: the
 * registry-backed models adapter plus a DecisionGate wired to the app's stored
 * credentials (`auth.json`), so decision models signed in through the CLI work
 * for project-fit, the permission gate and the supervisor.
 */

import { join } from "node:path";
import { builtinDecisionsModels } from "@earendil-works/pi-ai/compat";
import { AuthStorageCredentialStore } from "../auth-storage-credential-store.ts";
import { DecisionGate } from "../decision-gate.ts";
import { createRegistryModels } from "../durable/models.ts";
import { ModelRegistry } from "../model-registry.ts";
import type { SettingsManager } from "../settings-manager.ts";
import { ProjectService, type ProjectServiceOptions } from "./service.ts";

export interface ProjectRuntimeOptions {
	/** Directory holding project folders; defaults to `<agentDir>/projects`. */
	readonly projectsDir: string;
	readonly registry: ModelRegistry;
	readonly settings: SettingsManager;
	/** Extra ProjectService options (policies, autoContinue, execution env hook). */
	readonly options?: Partial<Omit<ProjectServiceOptions, "projectsDir" | "models" | "decisions">>;
}

export function agentProjectsDir(agentDir: string): string {
	return join(agentDir, "projects");
}

export async function createProjectService(options: ProjectRuntimeOptions): Promise<ProjectService> {
	// Durable runs resolve models by provider/id, including dynamically discovered
	// catalogs (ollama-cloud, local servers). A dedicated registry without the
	// session's ModelRuntime refreshes those through the built-in per-provider
	// path, which uses the stored auth.json credentials reliably.
	const registry = ModelRegistry.create(options.registry.authStorage);
	await registry.refreshDynamicModels().catch(() => undefined);
	const decisions = new DecisionGate({
		models: builtinDecisionsModels({
			credentials: new AuthStorageCredentialStore(options.registry.authStorage),
		}),
		getSettings: () => options.settings.getDecisionsSettings(),
	});
	return new ProjectService({
		projectsDir: options.projectsDir,
		models: createRegistryModels(registry),
		decisions,
		...options.options,
	});
}
