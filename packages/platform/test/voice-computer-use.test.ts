import { describe, expect, it } from "vitest";
import {
	COMPUTER_READ_ACTIONS,
	describeApprovalRequest,
	parseApprovalAnswer,
	voiceApprovalPolicy,
} from "../plugins/voice/approval-policy.ts";
import {
	VOICE_CALL_ADDENDUM,
	VOICE_CALL_REALTIME_COMPUTER_ADDENDUM,
	voiceCallAddendum,
} from "../plugins/voice/call.ts";
import { applyVoiceSettingsPatch, DEFAULT_VOICE_SETTINGS, publicVoiceSettings } from "../plugins/voice/settings.ts";

describe("Realtime Computer Use settings", () => {
	it("defaults voiceRealtimeComputerUse to false and accepts a boolean patch", () => {
		expect(DEFAULT_VOICE_SETTINGS.voiceRealtimeComputerUse).toBe(false);
		const next = applyVoiceSettingsPatch({ voiceRealtimeComputerUse: true }, DEFAULT_VOICE_SETTINGS);
		expect(next.voiceRealtimeComputerUse).toBe(true);
		expect(publicVoiceSettings(next).voiceRealtimeComputerUse).toBe(true);
		expect(() => applyVoiceSettingsPatch({ voiceRealtimeComputerUse: "yes" }, next)).toThrow(
			"voiceRealtimeComputerUse must be a boolean",
		);
	});
});

describe("Realtime Computer Use call addendum", () => {
	it("appends computer guidance only when enabled", () => {
		expect(voiceCallAddendum(false)).toBe(VOICE_CALL_ADDENDUM);
		const enabled = voiceCallAddendum(true);
		expect(enabled.startsWith(VOICE_CALL_ADDENDUM)).toBe(true);
		expect(enabled).toContain(VOICE_CALL_REALTIME_COMPUTER_ADDENDUM);
		expect(enabled).toContain("computer tool");
	});
});

describe("Realtime Computer Use approval policy", () => {
	it("auto-approves only read-only computer actions", () => {
		for (const action of COMPUTER_READ_ACTIONS) {
			expect(voiceApprovalPolicy({ toolName: "computer", args: JSON.stringify({ action }) })).toBe("auto");
		}
	});

	it("asks aloud for computer actions that post input", () => {
		for (const action of ["click", "type", "key", "run_steps", "task"]) {
			expect(voiceApprovalPolicy({ toolName: "computer", args: JSON.stringify({ action }) })).toBe("ask");
		}
		expect(voiceApprovalPolicy({ toolName: "computer", args: "not json" })).toBe("ask");
		expect(voiceApprovalPolicy({ toolName: "computer", args: "{}" })).toBe("ask");
	});

	it("leaves other tools to the desktop prompt", () => {
		expect(voiceApprovalPolicy({ toolName: "bash", args: JSON.stringify({ command: "ls" }) })).toBe("ignore");
		expect(voiceApprovalPolicy({ toolName: "edit", args: "{}" })).toBe("ignore");
	});

	it("names the computer action in the spoken question", () => {
		const question = describeApprovalRequest({
			id: "a1",
			toolName: "computer",
			reason: 'Approval required for "computer"',
			args: JSON.stringify({ action: "click" }),
		});
		expect(question).toContain("computer: click");
		expect(question).toContain("Say yes to allow, or no to cancel.");
		const other = describeApprovalRequest({
			id: "a2",
			toolName: "bash",
			reason: "Needs approval",
			args: "{}",
		});
		expect(other).toContain("Needs approval");
	});
});

describe("parseApprovalAnswer", () => {
	it("reads yes/no style answers", () => {
		for (const yes of ["yes", "Yes, go ahead", "yeah sure", "approve", "ok", "proceed", "confirm", "do it"]) {
			expect(parseApprovalAnswer(yes)).toBe("allow");
		}
		for (const no of ["no", "No thanks", "don't", "cancel", "stop", "deny", "reject", "do not"]) {
			expect(parseApprovalAnswer(no)).toBe("deny");
		}
	});

	it("returns undefined for an unclear answer so the call asks again", () => {
		expect(parseApprovalAnswer("banana")).toBeUndefined();
		expect(parseApprovalAnswer("")).toBeUndefined();
		expect(parseApprovalAnswer("   ")).toBeUndefined();
	});

	it("lets a deny word win over an allow word", () => {
		expect(parseApprovalAnswer("yes but no")).toBe("deny");
	});
});
