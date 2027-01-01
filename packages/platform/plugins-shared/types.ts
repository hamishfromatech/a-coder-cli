// Shared structural types for plugin UI facets (mirrors the platform route payloads).

export type CronEventTrigger = "turn_end" | "git_commit";
export type CronSchedule =
	| { kind: "every"; minutes: number }
	| { kind: "daily"; time: string }
	| { kind: "weekly"; days: number[]; time: string }
	| { kind: "once"; at: number }
	| { kind: "event"; trigger: CronEventTrigger; cooldownMinutes?: number };
export type CronConcurrencyPolicy = "skip_if_active" | "coalesce_if_active" | "always_enqueue";
export type CronCatchUpPolicy = "run_once" | "skip_missed";
export interface CronVariable {
	name: string;
	value: string;
}
export interface CronSshEnv {
	host: string;
	user?: string;
	port?: number;
	remoteCwd?: string;
	knownHostsFile?: string;
	hostKeyAlias?: string;
}
export type CronEnvSpec = { kind: "local" } | { kind: "daemon"; cwd?: string } | { kind: "ssh"; ssh: CronSshEnv };
export interface CronJobConfig {
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled: boolean;
	concurrencyPolicy: CronConcurrencyPolicy;
	catchUpPolicy: CronCatchUpPolicy;
	variables: CronVariable[];
	isolated: boolean;
	env?: CronEnvSpec;
}
export interface CronJobRevision {
	id: string;
	jobId: string;
	revision: number;
	createdAt: number;
	reason: "create" | "update" | "restore";
	config: CronJobConfig;
}
export type CronTriageOutcome = "ok" | "no_work" | "needs_user" | "failed" | "unavailable";
export type CronTriageAction = "notify" | "quiet" | "retry" | "pause";
export interface CronTriageDecision {
	outcome: CronTriageOutcome;
	recommendedAction: CronTriageAction;
	notify: number;
	retry: number;
	pause: number;
	probabilities?: Record<string, number>;
	model?: string;
	latencyMs?: number;
	error?: string;
}
export interface CronJob {
	id: string;
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled: boolean;
	cwd: string;
	createdAt: number;
	lastRunAt?: number;
	nextRunAt?: number;
	lastStatus?: "ok" | "error" | "timeout";
	lastError?: string;
	sessionFile?: string;
	lastGitHead?: string;
	lastTriage?: CronTriageDecision;
	concurrencyPolicy?: CronConcurrencyPolicy;
	catchUpPolicy?: CronCatchUpPolicy;
	variables?: CronVariable[];
	isolated?: boolean;
	env?: CronEnvSpec;
	revision?: number;
	/** The session this job is a trigger on: fires go there, behind a turn it is in, instead of a session of their own. */
	sessionId?: string;
}
export type CronRunStatus = "running" | "ok" | "error" | "timeout";
export interface CronRun {
	id: string;
	jobId: string;
	jobName: string;
	trigger: "schedule" | "manual" | "event";
	delivery: "session" | "background";
	startedAt: number;
	finishedAt?: number;
	status: CronRunStatus;
	error?: string;
	sessionFile?: string;
	summary?: string;
	triage?: CronTriageDecision;
	variables?: Record<string, string>;
	model?: string;
	modelSource?: "cron" | "subagent" | "default" | "session";
	execution?: "session" | "subagent" | "durable";
	subagentId?: string;
	outputFile?: string;
	worktreePath?: string;
}

export interface OpenTerminalFeatures {
	terminal: boolean;
	notebooks: boolean;
	system: boolean;
	git: boolean;
	events: boolean;
	agents: boolean;
	browser: boolean;
	desktop: boolean;
}
export interface OpenTerminalStatus {
	configured: boolean;
	enabled: boolean;
	url?: string;
	workspace?: string;
	hasApiKey: boolean;
	connected: boolean;
	error?: string;
	features?: OpenTerminalFeatures;
}
export interface OpenTerminalContainerInfo {
	name: string;
	image: string;
	running: boolean;
	status: string;
	port?: number;
}
export interface OpenTerminalDockerStatus {
	dockerInstalled: boolean;
	daemonRunning: boolean;
	version?: string;
	container?: OpenTerminalContainerInfo;
}

export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";
export interface GitFileChange {
	path: string;
	status: GitFileStatus;
	staged: boolean;
}
export interface GitStatus {
	branch: { name: string; ahead: number; behind: number } | null;
	staged: GitFileChange[];
	unstaged: GitFileChange[];
	untracked: GitFileChange[];
}
export interface IdeDirEntry {
	path: string;
	name: string;
	is_dir: boolean;
}
export interface WorkspaceSearchMatch {
	path: string;
	line: number;
	text: string;
}

export interface CronJobInput {
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled?: boolean;
	cwd?: string;
	concurrencyPolicy?: CronConcurrencyPolicy;
	catchUpPolicy?: CronCatchUpPolicy;
	variables?: CronVariable[];
	isolated?: boolean;
	env?: CronEnvSpec;
	sessionId?: string;
}
export interface GitBranchDiff {
	base: string | null;
	diff: string;
}
export interface StagedDiff {
	stat: string;
	diff: string;
	truncated: boolean;
}
