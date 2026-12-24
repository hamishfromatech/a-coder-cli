/**
 * Maps workspace tool switches onto durable session family flags. Only known keys pass through, and only explicit
 * booleans count: an absent switch leaves the family at its default (on). Unknown keys are ignored.
 */
export function mapToolSwitches(switches: Readonly<Record<string, boolean>> | undefined): {
	readonly subagent?: boolean;
	readonly workflows?: boolean;
	readonly tasks?: boolean;
	readonly teams?: boolean;
	readonly codemode?: boolean;
} {
	const mapped: {
		subagent?: boolean;
		workflows?: boolean;
		tasks?: boolean;
		teams?: boolean;
		codemode?: boolean;
	} = {};
	if (switches === undefined) return mapped;
	const subagent = switches.subagent;
	if (typeof subagent === "boolean") mapped.subagent = subagent;
	const workflows = switches.workflows;
	if (typeof workflows === "boolean") mapped.workflows = workflows;
	const tasks = switches.tasks;
	if (typeof tasks === "boolean") mapped.tasks = tasks;
	const teams = switches.teams;
	if (typeof teams === "boolean") mapped.teams = teams;
	const codemode = switches.codemode;
	if (typeof codemode === "boolean") mapped.codemode = codemode;
	return mapped;
}
