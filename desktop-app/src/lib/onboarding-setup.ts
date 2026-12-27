/** Applies the user's selected onboarding cards: toggles built-in extensions,
 *  writes the tailored Claude profile plugin and installs it through the
 *  platform extension store. Every step is best effort and reported back as a
 *  progress list for the simulated chat. */

import {
	buildProfilePluginPlan,
	type OnboardingProfileInput,
	type OnboardingSuggestion,
} from "./onboarding-plan";
import {
	platformExtensions,
	platformInfo,
	platformInstallExtension,
	platformToggleExtension,
} from "./platform-server";
import { writeFileBase64 } from "./rpc";

export type SetupItemStatus = "pending" | "running" | "done" | "error" | "skipped";

export interface SetupProgressItem {
	readonly id: string;
	readonly label: string;
	readonly status: SetupItemStatus;
	readonly detail?: string;
}

export interface OnboardingSetupResult {
	readonly enabled: readonly string[];
	readonly disabled: readonly string[];
	readonly plugin?: string;
	readonly errors: readonly string[];
	readonly items: readonly SetupProgressItem[];
}

/** Optional built-in features the "Keep the workspace calm" card can trim
 *  when no selected card asked for them. Core workspace features stay on. */
const OPTIONAL_TRIM_EXTENSIONS = ["office", "learn", "widgets", "documents", "review", "workflows"];

function textToBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function applyOnboardingSetup(input: {
	readonly profile: OnboardingProfileInput;
	readonly selected: readonly OnboardingSuggestion[];
	readonly onProgress?: (items: readonly SetupProgressItem[]) => void;
}): Promise<OnboardingSetupResult> {
	const items: SetupProgressItem[] = [];
	const update = (item: SetupProgressItem) => {
		const index = items.findIndex((entry) => entry.id === item.id);
		if (index >= 0) items[index] = item;
		else items.push(item);
		input.onProgress?.([...items]);
	};
	const enabled: string[] = [];
	const disabled: string[] = [];
	const errors: string[] = [];
	let installedPlugin: string | undefined;

	// ---- extension toggles -------------------------------------------------
	const requestedEnable = new Set<string>();
	const requestedDisable = new Set<string>();
	for (const suggestion of input.selected) {
		for (const name of suggestion.actions.enable ?? []) requestedEnable.add(name);
		for (const name of suggestion.actions.disable ?? []) requestedDisable.add(name);
	}
	if (input.selected.some((suggestion) => suggestion.actions.trimOptional === true)) {
		for (const name of OPTIONAL_TRIM_EXTENSIONS) {
			if (!requestedEnable.has(name)) requestedDisable.add(name);
		}
	}
	for (const name of requestedEnable) requestedDisable.delete(name);

	const desired = new Map<string, boolean>();
	for (const name of requestedEnable) desired.set(name, true);
	for (const name of requestedDisable) desired.set(name, false);

	let installedExtensions: Awaited<ReturnType<typeof platformExtensions>>["extensions"] = [];
	try {
		const list = await platformExtensions();
		installedExtensions = list.extensions;
	} catch (error) {
		errors.push(`Could not read extensions: ${errorText(error)}`);
	}

	const byName = new Map(installedExtensions.map((extension) => [extension.name, extension]));
	for (const [name, wantEnabled] of [...desired.entries()].sort(([a], [b]) => a.localeCompare(b))) {
		const id = `extension:${name}`;
		const label = wantEnabled ? `Enable ${byName.get(name)?.title ?? name}` : `Disable ${byName.get(name)?.title ?? name}`;
		const extension = byName.get(name);
		if (extension?.required) {
			update({ id, label, status: "skipped", detail: "Required by A-Coder" });
			continue;
		}
		if (extension && extension.enabled === wantEnabled) {
			update({ id, label, status: "skipped", detail: wantEnabled ? "Already enabled" : "Already disabled" });
			continue;
		}
		update({ id, label, status: "running" });
		try {
			await platformToggleExtension(name, wantEnabled);
			update({ id, label, status: "done", detail: wantEnabled ? "Enabled" : "Disabled" });
			if (wantEnabled) enabled.push(name);
			else disabled.push(name);
		} catch (error) {
			const detail = errorText(error);
			errors.push(`${label}: ${detail}`);
			update({ id, label, status: "error", detail });
		}
	}

	// ---- tailored Claude plugin --------------------------------------------
	const plan = buildProfilePluginPlan(input.profile, input.selected);
	if (plan !== null) {
		const id = `plugin:${plan.name}`;
		const label = `Create profile plugin "${plan.title}"`;
		const existing = installedExtensions.find((extension) => extension.name === plan.name);
		if (existing) {
			update({ id, label, status: "skipped", detail: "Profile plugin already installed" });
		} else {
			update({ id, label, status: "running" });
			try {
				const info = await platformInfo();
				if (!info.dataDir) throw new Error("Platform data folder unavailable");
				const folder = `${info.dataDir.replace(/\/+$/, "")}/onboarding-plugins/${plan.name}`;
				for (const file of plan.files) {
					await writeFileBase64(`${folder}/${file.path}`, textToBase64(file.content));
				}
				const result = await platformInstallExtension({ source: { kind: "claude-local", path: folder } });
				const pluginName = result.extension?.name ?? plan.name;
				installedPlugin = pluginName;
				update({
					id,
					label,
					status: "done",
					detail: `Installed ${plan.files.filter((file) => file.path.endsWith("SKILL.md")).length} skills`,
				});
			} catch (error) {
				const detail = errorText(error);
				errors.push(`${label}: ${detail}`);
				update({ id, label, status: "error", detail });
			}
		}
	}

	return { enabled, disabled, plugin: installedPlugin, errors, items };
}
