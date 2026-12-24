import { describe, expect, it } from "vitest";
import { mapToolSwitches } from "../plugins/session/tool-switches.ts";

describe("mapToolSwitches", () => {
	it("maps known family keys and ignores everything else", () => {
		expect(
			mapToolSwitches({
				subagent: false,
				workflows: true,
				tasks: false,
				teams: true,
				codemode: true,
				bogus: false,
			}),
		).toEqual({ subagent: false, workflows: true, tasks: false, teams: true, codemode: true });
	});

	it("returns an empty mapping for absent switches", () => {
		expect(mapToolSwitches(undefined)).toEqual({});
		expect(mapToolSwitches({})).toEqual({});
	});
});
