// Office domain types shared by the plugin's server facet (platform Things + room logs) and its web facet
// (roster, huddles, errands, chat and the virtual floor). They mirror the engine's `core/office/types.ts` so
// imported `acoder.office.*` things and legacy records round-trip unchanged.

export type OfficeFaceShape = "circle" | "hexagon" | "squircle" | "triangle" | "drop" | "cloud";

export interface OfficeFace {
	color?: string;
	shape: OfficeFaceShape;
	image?: string;
}

export interface OfficeCoworker {
	id: string;
	name: string;
	handle: string;
	title?: string;
	description?: string;
	soul: string;
	face: OfficeFace;
	model?: string;
	voice?: string;
	autonomy: "supervised" | "auto";
	createdAt: number;
	sessions: Record<string, string>;
	hidden?: boolean;
}

export interface OfficeCoworkerStatus {
	working: boolean;
	needsInput: boolean;
}

export interface OfficeMessageAuthor {
	kind: "user" | "coworker" | "system";
	id?: string;
	name: string;
}

export interface OfficeAttachment {
	name: string;
	kind: "image" | "file";
	data: string;
}

export interface OfficeMessage {
	id: string;
	at: number;
	from: OfficeMessageAuthor;
	text: string;
	images?: OfficeAttachment[];
}

export interface OfficeHuddleData {
	epoch: number;
	log: OfficeMessage[];
	watermarks: Record<string, number>;
	holds: Record<string, number>;
	running?: { startedAt: number; current?: string; thread: number };
	stranded?: Record<string, { before: number; thread: number }>;
	speakerCursor?: number;
}

export interface OfficeHuddleSummary {
	id: string;
	name: string;
	members: string[];
	preview?: string;
	lastActive?: number;
	unread?: number;
	pinned?: boolean;
}

export interface OfficePrompt {
	requestId: string;
	coworkerId: string;
	coworkerName: string;
	kind: "approval" | "question";
	title: string;
	message: string;
	choices: string[];
	at: number;
}

export type OfficeErrandSchedule =
	| { kind: "every"; minutes: number }
	| { kind: "daily"; time: string }
	| { kind: "once"; at: number };

export interface OfficeErrand {
	id: string;
	coworkerId: string;
	name: string;
	prompt: string;
	schedule: OfficeErrandSchedule;
	continuity: boolean;
	delivery: "dm" | "huddle";
	huddleId?: string;
	enabled: boolean;
	createdAt: number;
	lastRunAt?: number;
	lastStatus?: "ok" | "error" | "timeout";
	lastError?: string;
	nextRunAt?: number;
}

export interface OfficeSnapshot {
	coworkers: OfficeCoworker[];
	statuses: Record<string, OfficeCoworkerStatus>;
	huddles: OfficeHuddleSummary[];
	errands: OfficeErrand[];
	pendingPrompts: OfficePrompt[];
}

export interface OfficeHuddlePayload {
	huddleId: string;
	data: OfficeHuddleData;
	working: Record<string, boolean>;
}

export interface OfficeHuddleDelta {
	huddleId: string;
	epoch: number;
	messages: OfficeMessage[];
	running?: OfficeHuddleData["running"];
	working: Record<string, boolean>;
}

export interface OfficeSearchHit {
	huddleId: string;
	title: string;
	snippet: string;
	author?: string;
	messageId?: string;
	at: number;
}

export interface OfficeActivityItem {
	coworkerId: string;
	kind: "turn_start" | "tool_start" | "tool_end" | "speaking" | "turn_end" | "error";
	toolName?: string;
	text?: string;
	stopReason?: string;
	willRetry?: boolean;
	at: number;
}

export interface OfficeCoworkerSession {
	path: string;
	cwd: string;
	name?: string;
	messageCount: number;
	turns: number;
	tokens: number;
	lastActivity: number;
}

export interface OfficeCoworkerDetails {
	coworkerId: string;
	name: string;
	handle: string;
	sessions: OfficeCoworkerSession[];
	totals: { sessions: number; turns: number; tokens: number; lastActivity: number };
}

export interface OfficeCoworkerInput {
	id?: string;
	name: string;
	title?: string;
	description?: string;
	soul?: string;
	keepSoul?: boolean;
	face?: Partial<OfficeFace>;
	model?: string;
	voice?: string;
	autonomy?: "supervised" | "auto";
}

export interface OfficeHuddleInput {
	id?: string;
	name: string;
	members: string[];
}

export interface OfficeErrandInput {
	id?: string;
	coworkerId: string;
	name: string;
	prompt: string;
	schedule: OfficeErrandSchedule;
	continuity: boolean;
	delivery: "dm" | "huddle";
	huddleId?: string;
	enabled?: boolean;
}
