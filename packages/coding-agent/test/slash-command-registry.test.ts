import { describe, expect, it } from "vitest";
import {
	BUILTIN_SLASH_COMMANDS,
	resolveSlashCommand,
	SLASH_COMMAND_HANDLER_NAMES,
	SLASH_COMMANDS,
} from "../src/core/slash-commands.ts";

describe("slash command registry", () => {
	it("lists exactly the non-hidden registry rows", () => {
		const advertised = SLASH_COMMANDS.filter((command) => !command.hidden).map((command) => ({
			name: command.name,
			description: command.description,
		}));
		expect(BUILTIN_SLASH_COMMANDS).toEqual(advertised);
	});

	it("uses every handler exactly once and no handler outside the table", () => {
		const handlerNames = new Set<string>(SLASH_COMMAND_HANDLER_NAMES);
		const used = new Map<string, number>();
		for (const command of SLASH_COMMANDS) {
			expect(handlerNames.has(command.handler), `${command.name} -> ${command.handler}`).toBe(true);
			used.set(command.handler, (used.get(command.handler) ?? 0) + 1);
		}
		for (const handler of SLASH_COMMAND_HANDLER_NAMES) {
			expect(used.get(handler), `${handler} has a command row`).toBe(1);
		}
	});

	it("has unique canonical names and alias spellings", () => {
		const spellings = new Set<string>();
		for (const command of SLASH_COMMANDS) {
			expect(spellings.has(command.name), `/ ${command.name}`).toBe(false);
			spellings.add(command.name);
			for (const alias of command.aliases ?? []) {
				expect(spellings.has(alias), `/ ${alias}`).toBe(false);
				spellings.add(alias);
			}
		}
	});
});

describe("resolveSlashCommand", () => {
	it("resolves a no-argument command", () => {
		const resolved = resolveSlashCommand("/settings");
		expect(resolved?.command.name).toBe("settings");
		expect(resolved?.arg).toBeUndefined();
	});

	it("resolves an optional-argument command with and without its argument", () => {
		const withArg = resolveSlashCommand("/diff 3");
		expect(withArg?.command.name).toBe("diff");
		expect(withArg?.arg).toBe("3");
		expect(resolveSlashCommand("/diff")?.arg).toBeUndefined();
	});

	it("resolves a required-argument command and leaves validation to its handler", () => {
		const withArg = resolveSlashCommand("/name release checklist");
		expect(withArg?.command.name).toBe("name");
		expect(withArg?.arg).toBe("release checklist");
		expect(resolveSlashCommand("/name")?.arg).toBeUndefined();
	});

	it("does not resolve a no-argument command that carries an argument", () => {
		// Matches the old ladder: `/settings foo` was never dispatched and fell
		// through to the model as an ordinary prompt.
		expect(resolveSlashCommand("/settings foo")).toBeUndefined();
	});

	it("does not resolve unknown names or absolute paths", () => {
		expect(resolveSlashCommand("/nope")).toBeUndefined();
		expect(resolveSlashCommand("/tmp/file.txt")).toBeUndefined();
	});

	it("resolves aliases to their canonical command", () => {
		const resolved = resolveSlashCommand("/models sonnet");
		expect(resolved?.command.name).toBe("model");
		expect(resolved?.command.handler).toBe("model");
		expect(resolved?.arg).toBe("sonnet");
	});
});
