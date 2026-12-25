// Type declarations for the desktop host bridge module used by migrated plugin web facets. Runtime values are the
// desktop's own modules (see desktop-app/src/extensions/host-modules.ts); these structural declarations keep the
// platform package's Node typecheck independent of the desktop app's bundler-style imports and DOM config.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	ButtonHTMLAttributes,
	ComponentType,
	CSSProperties,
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

export interface OfficeFace {
	color?: string;
	shape: "circle" | "hexagon" | "squircle" | "triangle" | "drop" | "cloud";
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
export interface OfficeErrand {
	id: string;
	coworkerId: string;
	name: string;
	prompt: string;
	schedule:
		| { kind: "every"; minutes: number }
		| { kind: "daily"; time: string }
		| { kind: "once"; at: number };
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
	schedule: OfficeErrand["schedule"];
	continuity: boolean;
	delivery: "dm" | "huddle";
	huddleId?: string;
	enabled?: boolean;
}
export interface CoworkerTemplate {
	id: string;
	label: string;
	name: string;
	title: string;
	description: string;
	soul: string;
	autonomy: "supervised" | "auto";
	face: Partial<OfficeFace>;
}
export interface OfficeRoomMessage {
	id: string;
	at: number;
	kind: "user" | "coworker" | "system";
	coworkerId?: string;
	text: string;
}
export interface VirtualOfficeFeed {
	coworkers: Array<{ id: string; name: string; handle: string; title?: string; face: OfficeFace }>;
	activity: OfficeActivityItem[];
	roomLog: OfficeRoomMessage[];
	roomRunning: boolean;
	roomMembers: string[];
	roomName?: string;
	roomId?: string;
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
export interface GitBranchDiff {
	base: string | null;
	diff: string;
}
export type BackgroundProcessStatus = "running" | "done" | "error" | "killed";
export interface BackgroundProcessRecord {
	id: string;
	command: string;
	pid: number | undefined;
	startedAt: number;
	endedAt: number | undefined;
	status: BackgroundProcessStatus;
	exitCode: number | undefined;
	output: string;
	totalLines: number;
	totalBytes: number;
	fullOutputPath: string | undefined;
}
export type SubAgentTimelineEvent =
	| { type: "tool_use_start"; toolName: string }
	| {
			type: "tool_use_done";
			toolName: string;
			isError?: boolean;
			resultChars?: number;
			resultPreview?: string;
	  }
	| { type: "text"; text: string }
	| {
			type: "turn_complete";
			turnCount: number;
			usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
	  }
	| { type: "completed"; finalText: string; toolUseCount: number; turnCount: number }
	| { type: "aborted" };
export interface WorkflowRunSummary {
	id: string;
	workflowName: string;
	status: "running" | "completed" | "failed" | "stopped";
	startedAt: number;
	updatedAt: number;
	agentCount: number;
	error?: string;
	steps: Record<string, { stepId: string; rounds: number; error?: string }>;
}
export interface SubAgentRecord {
	id: string;
	agentType: string;
	status: "running" | "completed" | "failed" | "killed";
	createdAt: number;
	startedAt: number;
	updatedAt: number;
	goal?: string;
	prompt?: string;
	systemPrompt?: string;
	maxTurns?: number;
	tools?: string[];
	disallowedTools?: string[];
	detached?: boolean;
	model?: string;
	modelProvider?: string;
	finalText?: string;
	toolUseCount: number;
	turnCount: number;
	totalTokens?: number;
	inputTokens?: number;
	outputTokens?: number;
	lastToolName?: string;
	worktreePath?: string;
	worktreeBranch?: string;
	teammateName?: string;
	teamName?: string;
	isolation?: "none" | "worktree";
	outputFile?: string;
	error?: string;
	timeline?: SubAgentTimelineEvent[];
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
export function confirm(options: {
	title: string;
	message?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	danger?: boolean;
	detail?: string;
	onConfirm?: () => Promise<void> | void;
	secondaryAction?: { label: string; onSelect: () => void };
}): Promise<boolean>;


export interface FileInfo {
	size: number;
	mimeType: string;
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
export interface StagedDiff {
	stat: string;
	diff: string;
	truncated: boolean;
}
export interface PredictionRequest {
	text: string;
	cursorOffset: number;
	model?: string;
	maxTokens?: number;
	timeoutMs?: number;
	suffixLimit?: number;
	requestToken?: string;
}
export interface PredictionResult {
	text: string;
	rejected?: boolean;
	reason?: string;
	model?: string;
	maxTokens?: number;
}
export type FileKind =
	| "html"
	| "markdown"
	| "mermaid"
	| "svg"
	| "image"
	| "audio"
	| "video"
	| "pdf"
	| "csv"
	| "code"
	| "text"
	| "binary";
export type ArtifactViewMode = "raw" | "preview";
export interface IdeTab {
	path: string;
	lastSaved: string;
}
export type IdeSidebarTab = "explorer" | "git" | "search" | null;
export interface IdeRevealRequest {
	path: string;
	line: number;
	nonce: number;
}
export interface IdeState {
	openTabs: IdeTab[];
	activePath: string | null;
	sidebarTab: IdeSidebarTab;
	sidebarWidth: number;
	terminalOpen: boolean;
	terminalHeight: number;
	explorerExpanded: Record<string, string[]>;
	editorFontSize: number;
	editorMinimap: boolean;
	editorWordWrap: boolean;
	editorRenderWhitespace: boolean;
	editorAutoSave: boolean;
	editorTabSize: number;
	editorInlineCompletions: boolean;
	inlineCompletionsBlockedByEngine: boolean;
	pendingReveal: IdeRevealRequest | null;
	gitDiff: { change: GitFileChange; staged: boolean } | null;
	setExplorerExpanded: (root: string, paths: string[]) => void;
	openFile: (path: string, content: string) => void;
	closeTab: (path: string) => void;
	setActive: (path: string) => void;
	setSaved: (path: string, content: string) => void;
	setSidebarTab: (tab: IdeSidebarTab) => void;
	setSidebarWidth: (width: number) => void;
	setTerminalOpen: (open: boolean) => void;
	setTerminalHeight: (height: number) => void;
	setEditorFontSize: (size: number) => void;
	setEditorMinimap: (enabled: boolean) => void;
	setEditorWordWrap: (enabled: boolean) => void;
	setEditorRenderWhitespace: (enabled: boolean) => void;
	setEditorAutoSave: (enabled: boolean) => void;
	setEditorTabSize: (size: number) => void;
	setEditorInlineCompletions: (enabled: boolean) => void;
	setInlineCompletionsBlockedByEngine: (blocked: boolean) => void;
	moveTab: (path: string, beforePath: string) => void;
	setPendingReveal: (request: IdeRevealRequest | null) => void;
	setGitDiff: (diff: { change: GitFileChange; staged: boolean } | null) => void;
}
export const useIdeStore: SelectorHook<IdeState>;
export function useDarkMode(): boolean;
export function fileInfo(path: string): Promise<FileInfo>;
export function indexWorkspaceFiles(root: string): Promise<string[]>;
export function getFileKind(path: string): FileKind;
export function getExtension(path: string): string;
export function getLanguage(path: string): string | null;
export function canPreview(kind: FileKind): boolean;
export function canShowRaw(kind: FileKind): boolean;
export function getDefaultViewMode(path: string): ArtifactViewMode;
export function isTextFile(kind: FileKind): boolean;
export function languageForPath(path: string): string | undefined;
export function openWorkspaceFile(root: string, path: string): Promise<void>;
export function writeTextFile(path: string, content: string): Promise<void>;
export function ptySpawn(cwd: string): Promise<number>;
export function ptyWrite(id: number, data: string): Promise<void>;
export function ptyResize(id: number, cols: number, rows: number): Promise<void>;
export function ptyKill(id: number): Promise<void>;
export function onPtyOutput(handler: (output: { id: number; chunk: string }) => void): Promise<() => void>;
export function onPtyExit(handler: (output: { id: number; code?: number | null }) => void): Promise<() => void>;
export function tokenColor(token: string, fallback: string): string;
export function tokenColorAlpha(token: string, alpha: number, fallback: string): string;
export function readTextFile(path: string): Promise<string>;
export const convertFileSrc: (path: string) => string;
export const SyntaxHighlighter: ComponentType<{
	language?: string;
	style?: unknown;
	showLineNumbers?: boolean;
	lineNumberStyle?: CSSProperties;
	customStyle?: CSSProperties;
	codeTagProps?: { style?: CSSProperties };
	children?: ReactNode;
}>;
export const oneLight: Record<string, unknown>;
export const vscDarkPlus: Record<string, unknown>;
export const PdfJsPreview: ComponentType<{ fullPath: string; onOpenExternal?: () => void }>;
export const MermaidPreview: ComponentType<{ code: string }>;
export const FILE_ATTACHMENT_MIME: string;
export const ResizeHandle: ComponentType<{
	orientation: "horizontal" | "vertical";
	value: number;
	step?: 1 | -1;
	onResize: (next: number) => void;
	className?: string;
	ariaLabel?: string;
}>;
export function clampSize(value: number, min: number, max: number): number;
export class Terminal {
	constructor(options?: {
		fontSize?: number;
		fontFamily?: string;
		cursorBlink?: boolean;
		scrollback?: number;
		theme?: Record<string, string>;
	});
	loadAddon(addon: unknown): void;
	onData(handler: (data: string) => void): { dispose(): void };
	open(element: HTMLElement): void;
	reset(): void;
	write(data: string): void;
	clear(): void;
	dispose(): void;
}
export class FitAddon {
	fit(): void;
	proposeDimensions(): { cols: number; rows: number } | undefined;
}
export class WebLinksAddon {
	constructor();
}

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
	getAvailableModels(): Promise<{ models: Array<{ provider: string; id: string; name?: string }> }>;
	getBrowserPermissionMode(): Promise<string>;
	setBrowserPermissionMode(mode: "ask" | "auto"): Promise<void>;
	officeCoworkerDetails(coworkerId: string): Promise<OfficeCoworkerDetails>;
	officeSaveCoworker(coworker: OfficeCoworkerInput): Promise<{ coworker: OfficeCoworker }>;
	officeDeleteCoworker(id: string): Promise<unknown>;
	officeSaveHuddle(huddle: OfficeHuddleInput): Promise<{ huddleId: string }>;
	officeDeleteHuddle(id: string): Promise<unknown>;
	officeSearch(query: string, limit?: number): Promise<OfficeSearchHit[]>;
	officeSaveErrand(errand: OfficeErrandInput): Promise<{ errand: OfficeErrand }>;
	officeDeleteErrand(id: string): Promise<unknown>;
	officeRunErrand(id: string): Promise<unknown>;
	gitFileContent(cwd: string, path: string, rev: "HEAD" | "index"): Promise<string | null>;
	gitStage(cwd: string, paths: string[]): Promise<void>;
	gitUnstage(cwd: string, paths: string[]): Promise<void>;
	gitDiscard(cwd: string, path: string): Promise<void>;
	gitStagedDiff(cwd: string, limit?: number): Promise<StagedDiff>;
	gitCommit(cwd: string, message: string, amend?: boolean): Promise<string>;
	generateCommitMessage(stat: string, diff: string, model?: string): Promise<{ message: string }>;
	listDir(path: string): Promise<IdeDirEntry[]>;
	createDirectory(path: string): Promise<void>;
	createFile(path: string): Promise<void>;
	deletePath(path: string, isDir: boolean): Promise<void>;
	revealPath(path: string): Promise<void>;
	renamePath(from: string, to: string): Promise<void>;
	searchWorkspace(root: string, query: string, options?: { caseSensitive?: boolean; wholeWord?: boolean }): Promise<WorkspaceSearchMatch[]>;
	indexWorkspaceFiles(root: string): Promise<string[]>;
	fileInfo(path: string): Promise<FileInfo>;
	requestPrediction(request: PredictionRequest): Promise<PredictionResult>;
	cancelPrediction(requestToken: string): Promise<{ cancelled: boolean }>;
	prompt(message: string): Promise<unknown>;
	killSubagent(subagentId: string): Promise<{ subagent: SubAgentRecord }>;
	removeSubagent(subagentId: string): Promise<{ removed: boolean }>;
	rerunSubagent(subagentId: string): Promise<{ id: string }>;
	stopWorkflowRun(runId: string): Promise<{ stopped: boolean }>;
	getOpenTerminal(): Promise<OpenTerminalStatus>;
	testOpenTerminal(url: string, apiKey?: string): Promise<OpenTerminalStatus>;
	setOpenTerminal(patch: {
		enabled?: boolean;
		url?: string;
		workspace?: string;
		apiKey?: string | null;
	}): Promise<OpenTerminalStatus>;
	openTerminalDockerStatus(name?: string): Promise<OpenTerminalDockerStatus>;
	openTerminalDockerSetup(args: {
		name?: string;
		image?: string;
		apiKey: string;
		port?: number;
	}): Promise<{ name: string; image: string; port: number }>;
	openTerminalDockerAction(action: "start" | "stop" | "remove", name?: string): Promise<void>;
	openTerminalDockerLogs(name?: string, tail?: number): Promise<string>;
	openTerminalInstallDocker(): Promise<string>;
};

export function cn(...parts: Array<string | false | null | undefined>): string;
export function ensureMonacoTheme(): string;
export function getMonacoWorker(label: string): Worker;
export function openSessionFile(path: string): Promise<boolean>;
export function openPath(path: string): Promise<void>;
export function triggerHaptic(kind?: string): void;
/** Play one cue from the shared completion-sound bank (volume scale 0..1). */
export function playCueVariant(variantId: number, volumeScale?: number): void;
export const toast: {
	success(title: string, description?: string): void;
	error(title: string, description?: string): void;
	info(title: string, description?: string): void;
	warning(title: string, description?: string): void;
};

type SelectorHook<State> = {
	<U>(selector: (state: State) => U): U;
	(): State;
	getState: () => State;
	setState: (partial: Partial<State> | ((state: State) => Partial<State>)) => void;
};
export const useSessionStore: SelectorHook<{
	sessionId: string | null;
	cwd: string | null;
	messages: AgentMessage[];
	subAgents: SubAgentRecord[];
	backgroundProcesses: BackgroundProcessRecord[];
	workflowRuns: WorkflowRunSummary[];
	model?: { input?: string[] };
}>;
export const useUiStore: SelectorHook<{
	selectedLessonPath: string | null;
	setSelectedLessonPath: (path: string | null) => void;
	rightSidebarTab: string;
	setRightSidebarTab: (tab: string) => void;
	selectedArtifactPath: string | null;
	setSelectedArtifactPath: (path: string | null) => void;
	selectedArtifactViewMode: "raw" | "preview";
	setSelectedArtifactViewMode: (mode: "raw" | "preview") => void;
	rightSidebarOpen: boolean;
	setRightSidebarOpen: (open: boolean) => void;
	setInterfaceMode: (mode: "simple" | "advanced" | "ide") => void;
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

/** The shell's own call controller: the office huddle close path ends an active shell call through it. */
export const voiceCall: {
	readonly active: boolean;
	start(): Promise<void>;
	stop(): Promise<void>;
	toggleMute(): void;
	skipSentence(): void;
};
/** Plays one variant from the shell's cue bank (`completion-sound.ts`); callers own the enable gate. */
export function playCueVariant(variantId: number, volumeScale?: number): void;
/** A captured frame as the session API expects it (`SessionAttachment` without a name). */
export interface ScreenFrameContent {
	readonly type: "image";
	readonly data: string;
	readonly mimeType: string;
}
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
	/** The latest frame when it changed since the last call (first frame always), for attachment to a voice turn. */
	captureForTurn(): Promise<ScreenFrameContent | null>;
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


export interface ViewBounds {
	x: number;
	y: number;
	width: number;
	height: number;
	viewportWidth: number;
}
export interface BrowserTab {
	id: string;
	url: string;
	title: string;
	loading: boolean;
	back: boolean;
	forward: boolean;
	muted: boolean;
	captureUrl?: string;
	zoom: number;
}
export interface DownloadPrompt {
	id: string;
	tabId: string;
	url: string;
	site: string;
	name: string;
}
export interface AgentAsk {
	id: string;
	tabId: string;
	host: string;
	url: string;
	op: string;
	sensitive: boolean;
}
export interface BrowserState {
	open: boolean;
	supported: boolean;
	gateway: string | null;
	layered: boolean;
	captureSupported: boolean;
	linkTarget: "default" | "desktop";
	tabs: BrowserTab[];
	activeId: string | null;
	downloads: DownloadPrompt[];
	recentDownloads: Array<{ path: string; at: number }>;
	initialized: boolean;
	pendingUrl: string | null;
	externalPrompt: { id: string; url: string } | null;
	agentAsks: AgentAsk[];
	closedUrls: string[];
	setOpen: (open: boolean) => void;
	init: () => Promise<void>;
	openTab: (url?: string) => Promise<void>;
	activate: (tabId: string) => Promise<void>;
	navigate: (tabId: string, url: string) => Promise<void>;
	action: (tabId: string, action: string) => Promise<void>;
	setZoom: (tabId: string, delta: number) => Promise<void>;
	setMuted: (tabId: string, muted: boolean) => Promise<void>;
	close: (tabId: string) => Promise<void>;
	closeOthers: (tabId: string) => Promise<void>;
	closeAll: () => Promise<void>;
	copyUrl: (tabId: string) => Promise<void>;
	copyMarkdownLink: (tabId: string) => Promise<void>;
	restoreSession: () => Promise<void>;
	requestExternalConfirm: (url: string) => void;
	decideExternalPrompt: (accept: boolean) => void;
	find: (query: string, backwards: boolean) => Promise<boolean | null>;
	capture: (tabId: string) => Promise<void>;
	captureRegion: (bounds: { x: number; y: number; width: number; height: number; viewportWidth: number }) => Promise<void>;
	dismissCapture: (tabId: string) => void;
	decideDownload: (id: string, action: "save" | "open" | "reveal" | "cancel") => Promise<void>;
	decideAgentAsk: (id: string, allow: boolean, remember: boolean) => Promise<void>;
	reorder: (tabId: string, beforeId: string) => void;
	reopenClosed: () => Promise<void>;
	clearRecentDownloads: () => void;
	applyEvent: (event: unknown) => void;
}
export const useBrowserStore: SelectorHook<BrowserState>;
export const normalizeUrl: (input: string) => string | null;
export interface RecentPage {
	url: string;
	title: string;
	at: number;
}
export const useBrowserRecentStore: SelectorHook<{
	pages: RecentPage[];
	record: (url: string, title: string) => void;
	clear: () => void;
}>;
export const browser: {
	viewShow(args: { tabId?: string | null; url?: string | null; bounds?: ViewBounds | null; parked?: boolean }): Promise<void>;
	setPageInput(blocked: boolean, exclude: ViewBounds[], page: ViewBounds | null): Promise<void>;
	downloadReveal(path: string): Promise<void>;
	downloadOpen(path: string): Promise<void>;
	[key: string]: unknown;
};
export function boundsOf(rect: DOMRect, viewportWidth: number): ViewBounds;
export function updateHole(next: HTMLElement | null): void;
export function closeHole(): void;
export const ESCAPE_PRIORITY: { readonly findBar: number; readonly capture: number; readonly contextMenu: number; readonly [key: string]: number };
export function pushEscapeLayer(priority: number): () => void;
export function isTopEscapeLayer(priority: number): boolean;
export function openExternalLink(href: string, options?: { forceDefault?: boolean }): void;
export const Tip: ComponentType<{
	content: ReactNode;
	placement?: "control" | "toolbar" | "toolbar-end" | "row";
	children: ReactNode;
	className?: string;
}>;

export const COWORKER_TEMPLATES: CoworkerTemplate[];
export const useOfficeStore: SelectorHook<{
	snapshot: OfficeSnapshot | null;
	huddles: Record<string, OfficeHuddlePayload>;
	openHuddleId: string | null;
	focusMessageId: string | null;
	error: string | null;
	activity: OfficeActivityItem[];
	pinned: string[];
	togglePinned: (id: string) => void;
	refresh: () => Promise<void>;
	applySnapshot: (snapshot: OfficeSnapshot) => void;
	applyHuddle: (payload: OfficeHuddlePayload) => void;
	applyHuddleDelta: (delta: unknown) => void;
	applyActivity: (item: OfficeActivityItem) => void;
	openHuddle: (huddleId: string | null, messageId?: string) => Promise<void>;
	clearFocusMessage: () => void;
	send: (text: string, attachments?: OfficeAttachment[]) => Promise<void>;
	stop: () => Promise<void>;
	deleteMessage: (messageId: string) => Promise<void>;
	respond: (requestId: string, choice: string | null) => Promise<void>;
}>;
export const useOfficeReadStore: SelectorHook<{
	readAt: Record<string, number>;
	initializedAt: number;
	unread: Record<string, number>;
	mentions: Record<string, boolean>;
	recordActivity: (huddleId: string, count: number, mentioned: boolean) => void;
	markRead: (huddleId: string, at?: number) => void;
}>;
export function isHuddleUnread(
	lastActive: number | undefined,
	readAt: Record<string, number>,
	initializedAt: number,
	huddleId: string,
): boolean;
export type CliSettingsLike = { prediction?: { debounceMs?: number } } & Record<string, unknown>;
export const useSettingsStore: SelectorHook<{
	theme: "system" | "dark" | "light";
	officeMaxHuddleMembers: number;
	officeDefaultAutonomy: "supervised" | "auto";
	voiceEnabled: boolean;
	voiceSttBaseUrl: string;
	voiceSttApiKey: string;
	voiceSttModel: string;
	voiceTtsBaseUrl: string;
	voiceTtsApiKey: string;
	voiceTtsModel: string;
	voiceTtsVoice: string;
	voiceCallSilenceMs: number;
	voiceCallMaxUtteranceMs: number;
	voiceBargeIn: boolean;
	voiceMicSensitivity: number;
	voiceSpeechMode: "concise" | "verbatim";
	voiceMaxSpokenChars: number;
	voiceCallCues: boolean;
	cliGlobalSettings: CliSettingsLike;
	cliProjectSettings: CliSettingsLike;
}>;
export type HuddleCallPhase = "connecting" | "listening" | "transcribing" | "thinking" | "speaking";
export const useHuddleCallStore: SelectorHook<{
	active: boolean;
	huddleId: string | null;
	huddleName: string;
	phase: HuddleCallPhase;
	level: number;
	transcript: string;
	speakingName: string;
	spokenIndex: number;
	spokenTotal: number;
	error: string;
	muted: boolean;
}> & { (): {
	active: boolean;
	huddleId: string | null;
	huddleName: string;
	phase: HuddleCallPhase;
	level: number;
	transcript: string;
	speakingName: string;
	spokenIndex: number;
	spokenTotal: number;
	error: string;
	muted: boolean;
} };
export const huddleCall: {
	start(huddleId: string, title: string): Promise<void>;
	stop(): Promise<void>;
	toggleMute(): void;
	skipSentence(): void;
};
export const SearchField: ComponentType<{
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	ariaLabel: string;
	visible?: boolean;
	className?: string;
	autoFocus?: boolean;
	onSubmit?: () => void;
}>;
export const OfficeView: ComponentType<{
	feed: VirtualOfficeFeed;
	theme?: "dark" | "light";
	className?: string;
	style?: CSSProperties;
	onCoworkerClick?: (coworkerId: string) => void;
	onHuddleClick?: (huddleId: string) => void;
}>;
