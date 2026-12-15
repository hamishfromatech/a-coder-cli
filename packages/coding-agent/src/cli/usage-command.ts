/**
 * `a-coder-cli usage` — print Ollama Cloud account usage and balance.
 *
 * The interactive `/usage` command shares the same formatter; this path exists
 * for scripts and for checking usage without starting a session.
 */

import {
	fetchOllamaCloudBalance,
	fetchOllamaCloudUsage,
	OLLAMA_CLOUD_USAGE_RANGES,
	type OllamaCloudUsageRange,
} from "@earendil-works/pi-ai/providers/ollama-cloud-usage";
import { AuthStorage } from "../core/auth-storage.ts";
import { formatCloudUsage, parseCloudUsageArgs } from "../core/cloud-usage.ts";

function printUsage(): void {
	console.log(`Usage: a-coder-cli usage [options]

Show Ollama Cloud account usage and remaining credits.

Options:
  --range <24h|7d|30d>   Time range (default: 24h)
  --by-model             Break usage down by model
  --json                 Print the raw usage and balance JSON
  -h, --help             Show this help`);
}

interface UsageCommandOptions {
	range: OllamaCloudUsageRange;
	groupByModel: boolean;
	json: boolean;
}

function parseUsageCommand(args: string[]): UsageCommandOptions | { error: string } {
	let range: OllamaCloudUsageRange | undefined;
	let groupByModel = false;
	let json = false;
	const positional: string[] = [];

	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--range") {
			const value = args[++index];
			if (!value || !OLLAMA_CLOUD_USAGE_RANGES.includes(value as OllamaCloudUsageRange)) {
				return { error: `--range must be one of ${OLLAMA_CLOUD_USAGE_RANGES.join(", ")}` };
			}
			range = value as OllamaCloudUsageRange;
			continue;
		}
		if (arg === "--by-model" || arg === "--models") {
			groupByModel = true;
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg.startsWith("--")) return { error: `Unknown option: ${arg}` };
		positional.push(arg);
	}

	const parsed = parseCloudUsageArgs(positional.join(" "));
	if ("error" in parsed) return parsed;
	return {
		range: range ?? parsed.range,
		groupByModel: groupByModel || parsed.groupByModel,
		json,
	};
}

export async function handleUsageCommand(args: string[]): Promise<boolean> {
	if (args[0] !== "usage") return false;

	const rest = args.slice(1);
	if (rest.includes("--help") || rest.includes("-h")) {
		printUsage();
		return true;
	}
	const options = parseUsageCommand(rest);
	if ("error" in options) {
		console.error(options.error);
		printUsage();
		process.exitCode = 1;
		return true;
	}

	const authStorage = AuthStorage.create();
	const apiKey = await authStorage.getApiKey("ollama-cloud");
	if (!apiKey) {
		console.error("Ollama Cloud is not signed in. Run /login ollama-cloud or set OLLAMA_API_KEY.");
		process.exitCode = 1;
		return true;
	}

	try {
		const usage = await fetchOllamaCloudUsage({
			apiKey,
			range: options.range,
			groupByModel: options.groupByModel,
		});
		const balance = await fetchOllamaCloudBalance({ apiKey }).catch(() => undefined);
		if (options.json) {
			console.log(JSON.stringify({ usage, balance }, null, 2));
		} else {
			console.log(formatCloudUsage({ usage, balance }).join("\n"));
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
	return true;
}
