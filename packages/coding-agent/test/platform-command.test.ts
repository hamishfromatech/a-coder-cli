import { describe, expect, it } from "vitest";
import { platformCliArgs } from "../src/cli/platform-command.ts";

describe("a-coder platform command routing", () => {
	it("maps server, reach, things and platform arguments to the platform CLI", () => {
		expect(platformCliArgs(["server"])).toEqual(["start"]);
		expect(platformCliArgs(["server", "--data-dir", "/tmp/x"])).toEqual(["start", "--data-dir", "/tmp/x"]);
		expect(platformCliArgs(["server", "status", "--json"])).toEqual(["status", "--json"]);
		expect(platformCliArgs(["server", "plugin", "off", "hello"])).toEqual(["plugin", "off", "hello"]);
		expect(platformCliArgs(["server", "reach", "status"])).toEqual(["reach", "status"]);
		expect(platformCliArgs(["server", "things", "list"])).toEqual(["things", "list"]);
		expect(platformCliArgs(["reach", "on", "tailscale"])).toEqual(["reach", "on", "tailscale"]);
		expect(platformCliArgs(["things", "list"])).toEqual(["things", "list"]);
		expect(platformCliArgs(["session", "turn", "s1", "hi"])).toEqual(["session", "turn", "s1", "hi"]);
		expect(platformCliArgs(["server", "session", "status", "s1"])).toEqual(["session", "status", "s1"]);
		expect(platformCliArgs(["platform", "--help"])).toEqual(["--help"]);
		expect(platformCliArgs(["server", "--help"])).toEqual(["start", "--help"]);
	});

	it("leaves unrelated commands alone", () => {
		expect(platformCliArgs(["project", "list"])).toBeUndefined();
		expect(platformCliArgs(["--version"])).toBeUndefined();
		expect(platformCliArgs([])).toBeUndefined();
	});
});
