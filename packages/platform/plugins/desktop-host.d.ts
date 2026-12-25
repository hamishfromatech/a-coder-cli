// Type declarations for the desktop host bridge module used by migrated plugin web facets. Runtime values are the
// desktop's own modules (see desktop-app/src/extensions/host-modules.ts); these structural declarations keep the
// platform package's Node typecheck independent of the desktop app's bundler-style imports and DOM config.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	ButtonHTMLAttributes,
	ComponentType,
	InputHTMLAttributes,
	ReactNode,
	SelectHTMLAttributes,
	TextareaHTMLAttributes,
} from "react";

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
}
export interface CronSnapshot {
	jobs: CronJob[];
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
export interface LearnLessonSummary {
	id: string;
	title: string;
	path: string;
	updatedAt: number;
}
export interface LearnProgressPayload {
	progress: unknown;
	badges: Array<{ id: string; label: string; unlocked: boolean }>;
}

export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "copied" | "typechange";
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
export interface GitBranchDiff {
	base: string | null;
	diff: string;
}
export interface ReviewComment {
	id: string;
	projectPath: string;
	path: string;
	line: number;
	body: string;
	createdAt: number;
	resolved: boolean;
}
export interface ReviewCommentInput {
	projectPath: string;
	path: string;
	line: number;
	body: string;
}
export const useReviewStore: SelectorHook<{
	comments: ReviewComment[];
	addComment: (input: ReviewCommentInput) => ReviewComment;
	updateComment: (id: string, body: string) => void;
	setResolved: (id: string, resolved: boolean) => void;
	removeComment: (id: string) => void;
}>;

export const rpc: {
	readTextFile(path: string): Promise<string>;
	gitStatus(cwd: string): Promise<GitStatus>;
	gitDiff(cwd: string, path: string, staged?: boolean): Promise<string>;
	gitBranchDiff(cwd: string): Promise<GitBranchDiff>;
	openInEditor(path: string): Promise<void>;
	learnGetProgress(): Promise<LearnProgressPayload>;
	learnRecord(input: {
		kind: "exercise" | "quiz" | "lesson";
		threadId: string;
		exerciseId?: string;
		quizId?: string;
		lessonId?: string;
		solved?: boolean;
		hintsUsed?: number;
		score?: number;
		total?: number;
		completed?: boolean;
		sectionId?: string;
	}): Promise<LearnProgressPayload>;
	learnReset(scope?: "progress" | "all"): Promise<LearnProgressPayload>;
	learnListLessons(): Promise<{ lessons: LearnLessonSummary[] }>;
	cronList(): Promise<CronSnapshot>;
	cronCreate(job: CronJobInput): Promise<{ job: CronJob }>;
	cronUpdate(
		jobId: string,
		patch: Partial<
			Pick<
				CronJob,
				| "name"
				| "prompt"
				| "schedule"
				| "enabled"
				| "concurrencyPolicy"
				| "catchUpPolicy"
				| "variables"
				| "isolated"
				| "env"
			>
		>,
	): Promise<{ job: CronJob }>;
	cronDelete(jobId: string): Promise<unknown>;
	cronRunNow(jobId: string, variables?: Record<string, string>): Promise<unknown>;
	cronRuns(jobId?: string, limit?: number): Promise<{ runs: CronRun[] }>;
	cronRevisions(jobId: string): Promise<{ revisions: CronJobRevision[] }>;
	cronRestoreRevision(jobId: string, revisionId: string): Promise<{ job: CronJob }>;
};

export function cn(...parts: Array<string | false | null | undefined>): string;
export function ensureMonacoTheme(): string;
export function getMonacoWorker(label: string): Worker;
export function openSessionFile(path: string): Promise<boolean>;
export function openPath(path: string): Promise<void>;
export const toast: {
	success(title: string, description?: string): void;
	error(title: string, description?: string): void;
	info(title: string, description?: string): void;
	warning(title: string, description?: string): void;
};

type SelectorHook<State> = {
	<U>(selector: (state: State) => U): U;
	getState: () => State;
	setState: (partial: Partial<State> | ((state: State) => Partial<State>)) => void;
};
export const useSessionStore: SelectorHook<{
	sessionId: string | null;
	cwd: string | null;
	messages: AgentMessage[];
	model?: { input?: string[] };
}>;
export const useUiStore: SelectorHook<{
	selectedLessonPath: string | null;
	setSelectedLessonPath: (path: string | null) => void;
}>;
export const useCronStore: SelectorHook<{
	jobs: CronJob[];
	error: string | null;
	runs: CronRun[];
	refresh: () => Promise<void>;
	refreshRuns: () => Promise<void>;
}>;

export type ButtonVariant =
	| "default"
	| "primary"
	| "secondary"
	| "outline"
	| "ghost"
	| "link"
	| "text"
	| "textStrong"
	| "danger"
	| "destructive"
	| "ghost-danger";
export type ButtonSize = "xs" | "sm" | "md" | "lg" | "inline" | "icon-sm" | "icon" | "icon-lg";
export const Button: ComponentType<
	{
		variant?: ButtonVariant;
		size?: ButtonSize;
		loading?: boolean;
		icon?: ComponentType<{ className?: string }>;
		children?: ReactNode;
	} & ButtonHTMLAttributes<HTMLButtonElement>
>;
export const IconButton: ComponentType<
	{
		size?: "sm" | "md" | "lg";
		variant?: Exclude<ButtonVariant, "link" | "text" | "textStrong">;
		icon: ComponentType<{ className?: string }>;
		"aria-label": string;
		loading?: boolean;
		children?: ReactNode;
	} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">
>;
export const Input: ComponentType<
	{ scale?: "sm" | "md"; mono?: boolean; error?: boolean } & InputHTMLAttributes<HTMLInputElement>
>;
export const Textarea: ComponentType<
	{ scale?: "sm" | "md"; mono?: boolean; error?: boolean } & TextareaHTMLAttributes<HTMLTextAreaElement>
>;
export const Select: ComponentType<
	{ scale?: "sm" | "md"; error?: boolean } & SelectHTMLAttributes<HTMLSelectElement>
>;
export const Switch: ComponentType<{
	id?: string;
	checked: boolean;
	onChange: () => void;
	disabled?: boolean;
	ariaLabel?: string;
	size?: "sm" | "md";
}>;
export const SegmentedControl: <T extends string>(props: {
	options: { value: T; label: string }[];
	value: T;
	onChange: (value: T) => void;
	label?: string;
	className?: string;
}) => ReactNode;
export const MarkdownTextContent: ComponentType<{ text: string; isRunning: boolean }>;

export type VoiceCallPhase = "connecting" | "listening" | "transcribing" | "speaking";
export interface VoiceCallState {
	active: boolean;
	phase: VoiceCallPhase;
	level: number;
	transcript: string;
	transcriptLog: string[];
	agentBusy: boolean;
	toolLabel: string;
	spokenIndex: number;
	spokenTotal: number;
	error: string;
	muted: boolean;
	micDeviceId: string | null;
}
export const useVoiceCallStore: SelectorHook<VoiceCallState> & { (): VoiceCallState };
export const voiceCall: {
	start(): Promise<void>;
	stop(): Promise<void>;
	toggleMute(): void;
	skipSentence(): void;
};
export function setMicDeviceId(id: string | null): void;
export interface ScreenSource {
	id: string;
	kind: "display" | "window";
	name: string;
	appName: string;
	width: number;
	height: number;
	primary: boolean;
	focused: boolean;
}
export interface ScreenShareState {
	active: boolean;
	permission: boolean;
	sources: ScreenSource[];
	sourceId: string | null;
	sourceName: string;
	preview: string | null;
	version: number;
	error: string;
	busy: boolean;
}
export const useScreenShareStore: SelectorHook<ScreenShareState> & { (): ScreenShareState };
export const screenShare: {
	listSources(): Promise<{ permission: boolean; sources: ScreenSource[] }>;
	requestPermission(): Promise<boolean>;
	start(sourceId: string): Promise<boolean>;
	stop(): Promise<void>;
};
export type AgentState = null | "thinking" | "listening" | "talking";
export const Orb: ComponentType<{
	colors?: [string, string];
	agentState?: AgentState;
	volumeMode?: "auto" | "manual";
	manualInput?: number;
	manualOutput?: number;
	getInputVolume?: () => number;
	getOutputVolume?: () => number;
	className?: string;
}>;
export const ShimmeringText: ComponentType<{ text: string; className?: string }>;
