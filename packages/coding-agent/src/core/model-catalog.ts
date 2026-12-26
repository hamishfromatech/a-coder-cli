// Lightweight available-model listing for hosts that only need model labels (for example the Office coworker editor).
// Keeps the full coding-agent entrypoint (and MCP/extension modules) out of those plugin facets.

import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import { AuthStorage } from "./auth-storage.ts";
import { AuthStorageCredentialStore } from "./auth-storage-credential-store.ts";
import { ModelRegistry } from "./model-registry.ts";
import { ModelRuntime } from "./model-runtime.ts";

export type AvailableModelSummary = {
	readonly provider: string;
	readonly id: string;
	readonly name?: string;
};

export async function listAvailableModels(
	options: { readonly agentDir?: string } = {},
): Promise<AvailableModelSummary[]> {
	const agentDir = options.agentDir ?? getAgentDir();
	const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
	const registry = ModelRegistry.create(authStorage, join(agentDir, "models.json"));
	const runtime = await ModelRuntime.create({
		credentials: new AuthStorageCredentialStore(authStorage),
		modelsPath: join(agentDir, "models.json"),
	});
	registry.setModelRuntime?.(runtime);
	return registry.getAvailable().map((model) => ({
		provider: model.provider,
		id: model.id,
		...(model.name === undefined ? {} : { name: model.name }),
	}));
}
