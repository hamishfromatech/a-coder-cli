/**
 * Call-time approval policy for Realtime Computer Use (voice calls driving the desktop hands-free).
 *
 * A voice call wraps a normal platform session, so a tool call that needs a
 * permission prompt becomes an approval row. With `voiceRealtimeComputerUse` on, the
 * call loop answers the computer tool's approvals itself instead of leaving
 * them to the desktop prompt:
 *
 *  - read-only computer actions (capture, list apps/windows, wait, doctor,
 *    zoom) are auto-approved — they post no input;
 *  - every other computer action is asked out loud and answered by voice;
 *  - other tools' approvals are left to the desktop UI ("ignore").
 */

export interface VoiceApprovalRow {
	readonly id: string;
	readonly toolName: string;
	readonly reason: string;
	/** Tool arguments as a JSON string (the session API's ApprovalRow shape). */
	readonly args: string;
}

export type VoiceApprovalPolicy = "auto" | "ask" | "ignore";

/** Computer actions that only read the screen: they post no input. */
export const COMPUTER_READ_ACTIONS: ReadonlySet<string> = new Set([
	"capture",
	"list_apps",
	"list_windows",
	"wait",
	"doctor",
	"zoom",
]);

function actionOf(args: string): string {
	try {
		const parsed: unknown = JSON.parse(args);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const value = (parsed as Record<string, unknown>).action;
			return typeof value === "string" ? value : "";
		}
	} catch {
		// Unparseable args: treat as not read-only.
	}
	return "";
}

/** How a live call should handle this pending approval row. */
export function voiceApprovalPolicy(row: Pick<VoiceApprovalRow, "toolName" | "args">): VoiceApprovalPolicy {
	if (row.toolName !== "computer") return "ignore";
	return COMPUTER_READ_ACTIONS.has(actionOf(row.args)) ? "auto" : "ask";
}

/** One-line spoken question for an approval row. */
export function describeApprovalRequest(row: VoiceApprovalRow): string {
	if (row.toolName === "computer") {
		const action = actionOf(row.args);
		if (action !== "") {
			return `A-Coder wants to use the computer: ${action}. Say yes to allow, or no to cancel.`;
		}
	}
	return `A-Coder is asking for approval: ${row.reason}. Say yes to allow, or no to cancel.`;
}

/** Interpret a spoken answer to an approval question: allow, deny, or undefined (ask again). */
export function parseApprovalAnswer(text: string): "allow" | "deny" | undefined {
	const normalized = ` ${text.toLowerCase().replace(/[^a-z]+/g, " ").trim()} `;
	if (normalized.trim() === "") return undefined;
	if (/\b(no|nope|deny|denied|cancel|stop|abort|reject|negative|dont|don t|do not)\b/.test(normalized)) return "deny";
	if (/\b(yes|yeah|yep|approve|approved|allow|allowed|ok|okay|sure|proceed|confirm|confirmed)\b/.test(normalized)) {
		return "allow";
	}
	if (/\b(go ahead|do it)\b/.test(normalized)) return "allow";
	return undefined;
}
