import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Check, Loader2, RefreshCw, Server } from "lucide-react";
import { openPlatformSession } from "../../../lib/platform-chat";
import {
	platformCompact,
	platformInfo,
	platformSessionInfo,
	platformSessions,
	platformTranscript,
	platformTurn,
	platformWorkspaces,
	type PlatformInfo,
	type PlatformSessionInfo,
	type PlatformSessionSummary,
	type PlatformTranscriptRow,
	type PlatformWorkspace,
} from "../../../lib/platform-server";
import { useSettingsStore } from "../../../stores/settings-store";
import { Badge, StatusDot } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Input";
import { Switch } from "../../ui/Switch";
import { PlatformThingsSection } from "./PlatformThingsSection";

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function formatCount(value: number | undefined): string {
	return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US") : "—";
}

function formatCost(value: number | undefined): string {
	return typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(4)}` : "—";
}

type CompactTone = "success" | "warning" | "error";

interface CompactStatus {
	readonly tone: CompactTone;
	readonly text: string;
}

function SessionStat({
	label,
	value,
	wide,
}: {
	label: string;
	value: string;
	wide?: boolean;
}) {
	return (
		<div className={wide ? "col-span-2 min-w-0" : "min-w-0"}>
			<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">{label}</div>
			<div className="mt-0.5 truncate font-mono text-2xs text-pi-text-secondary" title={value}>
				{value}
			</div>
		</div>
	);
}

/**
 * Settings → Platform server: first desktop connection mode for the local A-Coder platform server. It reads the
 * discovered server (`server.json` + owner token via Rust), shows health, last apply and workspaces, and can run a
 * smoke prompt in a session worker.
 */
export function PlatformServerSection() {
	const platformChat = useSettingsStore((state) => state.platformChat);
	const setPlatformChat = useSettingsStore((state) => state.setPlatformChat);
	const [info, setInfo] = useState<PlatformInfo | null>(null);
	const [workspaces, setWorkspaces] = useState<PlatformWorkspace[]>([]);
	const [sessions, setSessions] = useState<PlatformSessionSummary[]>([]);
	const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const [sessionId, setSessionId] = useState("desktop");
	const [prompt, setPrompt] = useState("");
	const [turning, setTurning] = useState(false);
	const [reply, setReply] = useState<string | null>(null);
	const [transcript, setTranscript] = useState<PlatformTranscriptRow[]>([]);
	const [sessionError, setSessionError] = useState<string | null>(null);

	const [sessionInfo, setSessionInfo] = useState<PlatformSessionInfo | null>(null);
	const [sessionInfoLoading, setSessionInfoLoading] = useState(false);
	const [sessionInfoError, setSessionInfoError] = useState<string | null>(null);
	const [compacting, setCompacting] = useState(false);
	const [compactStatus, setCompactStatus] = useState<CompactStatus | null>(null);

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const next = await platformInfo();
			setInfo(next);
			if (next.found && next.healthy) {
				const [workspacesResult, sessionsResult] = await Promise.allSettled([
					platformWorkspaces(),
					platformSessions(),
				]);
				if (workspacesResult.status === "fulfilled") {
					setWorkspaces(workspacesResult.value);
				} else {
					setWorkspaces([]);
					setError(messageOf(workspacesResult.reason));
				}
				if (sessionsResult.status === "fulfilled") {
					setSessions(sessionsResult.value);
				} else {
					setSessions([]);
				}
			} else {
				setWorkspaces([]);
				setSessions([]);
			}
		} catch (loadError) {
			setError(messageOf(loadError));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const runTurn = useCallback(async () => {
		const text = prompt.trim();
		if (text === "" || sessionId.trim() === "") return;
		setTurning(true);
		setSessionError(null);
		setReply(null);
		try {
			const result = await platformTurn(sessionId.trim(), text);
			setReply(result.reply);
			setTranscript(await platformTranscript(sessionId.trim()));
			setPrompt("");
		} catch (turnError) {
			setSessionError(messageOf(turnError));
		} finally {
			setTurning(false);
		}
	}, [prompt, sessionId]);

	const openSession = useCallback(
		async (session: PlatformSessionSummary) => {
			setPlatformChat(true);
			setActiveSessionId(session.id);
			try {
				await (session.workspaceId !== undefined
					? openPlatformSession(session.id, session.name, {
							id: session.workspaceId,
							name: session.workspaceName ?? session.workspaceId,
							...(session.cwd ? { cwd: session.cwd } : {}),
						})
					: openPlatformSession(session.id, session.name));
			} catch (openError) {
				setError(messageOf(openError));
			}
		},
		[setPlatformChat],
	);

	const connected = info?.found === true && info.healthy;
	const lastApply = info?.lastApply;

	// The panel mirrors the active session, falling back to the most recent one in the list.
	const selectedSession = sessions.find((session) => session.id === activeSessionId) ?? sessions[0] ?? null;
	const selectedSessionId = selectedSession?.id ?? null;

	const refreshSessionInfo = useCallback(async () => {
		if (selectedSessionId === null) {
			setSessionInfo(null);
			setSessionInfoError(null);
			return;
		}
		setSessionInfoLoading(true);
		setSessionInfoError(null);
		try {
			setSessionInfo(await platformSessionInfo(selectedSessionId));
		} catch (infoError) {
			setSessionInfo(null);
			setSessionInfoError(messageOf(infoError));
		} finally {
			setSessionInfoLoading(false);
		}
	}, [selectedSessionId]);

	useEffect(() => {
		setCompactStatus(null);
		void refreshSessionInfo();
	}, [refreshSessionInfo]);

	const compact = useCallback(async () => {
		if (selectedSessionId === null) return;
		setCompacting(true);
		setCompactStatus(null);
		try {
			const result = await platformCompact(selectedSessionId);
			const status = result.status === "" ? "completed" : result.status;
			setCompactStatus({
				tone: status === "unsupported" ? "warning" : "success",
				text: status,
			});
			await refreshSessionInfo();
		} catch (compactError) {
			setCompactStatus({ tone: "error", text: messageOf(compactError) });
		} finally {
			setCompacting(false);
		}
	}, [selectedSessionId, refreshSessionInfo]);

	return (
		<section className="space-y-3">
			<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
				<div className="flex items-center justify-between gap-4 px-3.5 py-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-pi-surface-overlay text-pi-text-muted">
							<Server className="h-3.5 w-3.5" />
						</div>
						<div className="min-w-0">
							<div className="flex items-center gap-1.5 text-xs font-medium text-pi-text">
								<StatusDot variant={loading ? "muted" : connected ? "success" : "warning"} />
								<span>{loading ? "Checking platform server…" : connected ? "Connected" : "Not connected"}</span>
								{connected && <Badge variant="success" size="sm">Local</Badge>}
							</div>
							<div className="mt-0.5 truncate font-mono text-2xs text-pi-text-muted">
								{info?.url ?? info?.dataDir ?? "—"}
							</div>
						</div>
					</div>
					<Button
						variant="secondary"
						size="sm"
						icon={loading ? Loader2 : RefreshCw}
						disabled={loading}
						onClick={() => void refresh()}
					>
						{loading ? "Checking…" : "Refresh"}
					</Button>
				</div>

				{!loading && info && !connected && (
					<div className="flex items-start gap-2 border-t border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
						<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
						<div className="min-w-0 space-y-0.5">
							<div>
								{info.found ? "The platform server is not answering." : "No local platform server found."}
							</div>
							<div className="break-words text-pi-text-faint">
								{info.error ?? `Start one with a-coder server (data: ${info.dataDir}).`}
							</div>
						</div>
					</div>
				)}
				{error && (
					<div className="flex items-start gap-2 border-t border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
						<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
						<span className="break-words">{error}</span>
					</div>
				)}
				<div className="flex items-center justify-between gap-4 border-t border-pi-border px-3.5 py-3">
					<div className="min-w-0">
						<label htmlFor="platform-chat-enable" className="text-2xs font-medium text-pi-text">
							Use platform session worker for chat
						</label>
						<div className="mt-0.5 text-2xs leading-relaxed text-pi-text-faint">
							Send chat prompts to <code className="font-mono">/api/sessions/:id/turn</code> instead of
							the legacy engine RPC. Steering and follow-ups use the session deliver API; attachments are not
							supported yet.
							{platformChat && !connected ? " The platform server is not connected." : ""}
						</div>
					</div>
					<Switch
						id="platform-chat-enable"
						checked={platformChat}
						onChange={() => setPlatformChat(!platformChat)}
					/>
				</div>
				{info?.found && (
					<div className="grid grid-cols-2 gap-3 border-t border-pi-border px-3.5 py-2.5 text-2xs">
						<div className="min-w-0">
							<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">Data directory</div>
							<div className="mt-0.5 truncate font-mono text-pi-text-secondary">{info.dataDir}</div>
						</div>
						<div className="min-w-0">
							<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">Last apply</div>
							<div className="mt-0.5 truncate text-pi-text-secondary">
								{lastApply?.trigger ?? "none yet"}
								{typeof lastApply?.seq === "number" ? ` · #${lastApply.seq}` : ""}
							</div>
						</div>
					</div>
				)}
			</div>

			{connected && (
				<>
					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="flex items-center justify-between border-b border-pi-border px-3.5 py-2">
							<span className="text-2xs font-medium text-pi-text">Workspaces</span>
							<span className="font-mono text-2xs pi-tabular text-pi-text-faint">{workspaces.length}</span>
						</div>
						{workspaces.length === 0 ? (
							<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
								No workspaces yet. Create one with <code className="font-mono">a-coder things create-workspace</code>.
							</div>
						) : (
							<div className="divide-y divide-pi-border">
								{workspaces.slice(0, 8).map((workspace) => (
									<div key={workspace.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
										<div className="min-w-0">
											<div className="truncate text-2xs font-medium text-pi-text">{workspace.name}</div>
											<div className="truncate font-mono text-3xs text-pi-text-faint">
												{workspace.kind} · {workspace.id}
											</div>
										</div>
										<Badge variant="outline" size="sm">{workspace.kind.split(".").pop() ?? workspace.kind}</Badge>
									</div>
								))}
							</div>
						)}
					</div>

					<PlatformThingsSection workspaces={workspaces} />

					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="flex items-center justify-between border-b border-pi-border px-3.5 py-2">
							<span className="text-2xs font-medium text-pi-text">Sessions</span>
							<span className="font-mono text-2xs pi-tabular text-pi-text-faint">{sessions.length}</span>
						</div>
						{sessions.length === 0 ? (
							<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
								No platform sessions yet. Send a prompt from the chat (or the smoke test below) while platform
								chat is enabled.
							</div>
						) : (
							<div className="divide-y divide-pi-border">
								{sessions.slice(0, 10).map((session) => (
									<div key={session.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
										<div className="min-w-0">
											<div className="truncate text-2xs font-medium text-pi-text">{session.name}</div>
											<div className="truncate font-mono text-3xs text-pi-text-faint">
												{session.messageCount} msg · {new Date(session.updatedAt).toLocaleString()}
												{session.workspaceName ? ` · ${session.workspaceName}` : ""}
												{session.cwd ? ` · ${session.cwd}` : ""}
											</div>
										</div>
										<Button
											variant={activeSessionId === session.id ? "primary" : "secondary"}
											size="xs"
											onClick={() => void openSession(session)}
										>
											{activeSessionId === session.id ? "Active" : "Open"}
										</Button>
									</div>
								))}
							</div>
						)}
					</div>

					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="flex items-center justify-between gap-3 border-b border-pi-border px-3.5 py-2">
							<span className="text-2xs font-medium text-pi-text">Session</span>
							<span className="min-w-0 truncate font-mono text-2xs text-pi-text-faint">
								{selectedSessionId ?? "no active session"}
							</span>
						</div>
						{selectedSessionId === null ? (
							<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
								No active platform session. Open one from the list above to inspect its model, usage and compaction.
							</div>
						) : (
							<>
								{sessionInfoLoading && sessionInfo === null ? (
									<div className="px-3.5 py-3 text-2xs text-pi-text-muted">Loading session info…</div>
								) : sessionInfoError !== null ? (
									<div className="flex items-start gap-2 px-3.5 py-3 text-2xs text-pi-text-muted">
										<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
										<span className="break-words">Could not read session info: {sessionInfoError}</span>
									</div>
								) : sessionInfo !== null ? (
									<div className="grid grid-cols-2 gap-3 px-3.5 py-2.5">
										<SessionStat label="Model" value={sessionInfo.model || "—"} />
										<SessionStat label="Entries" value={formatCount(sessionInfo.entries)} />
										<SessionStat label="Working directory" value={sessionInfo.cwd || "—"} wide />
										<SessionStat
											label="Usage"
											value={`${formatCount(sessionInfo.input)} in · ${formatCount(sessionInfo.output)} out · ${formatCount(sessionInfo.totalTokens)} total`}
											wide
										/>
										<SessionStat label="Cost" value={formatCost(sessionInfo.cost)} />
										<SessionStat label="Name" value={selectedSession?.name ?? "—"} />
									</div>
								) : null}
								<div className="flex items-center justify-between gap-3 border-t border-pi-border px-3.5 py-2.5">
									<Button
										variant="secondary"
										size="xs"
										loading={compacting}
										onClick={() => void compact()}
									>
										{compacting ? "Compacting…" : "Compact"}
									</Button>
									{compactStatus !== null && (
										<span
											className={
												compactStatus.tone === "error"
													? "flex min-w-0 items-start gap-1.5 text-2xs text-pi-error"
													: "flex min-w-0 items-center gap-1.5 text-2xs text-pi-text-muted"
											}
										>
											{compactStatus.tone === "success" ? (
												<Check className="h-3 w-3 shrink-0 text-pi-success" />
											) : compactStatus.tone === "warning" ? (
												<AlertCircle className="h-3 w-3 shrink-0 text-pi-warning" />
											) : (
												<AlertCircle className="h-3 w-3 shrink-0" />
											)}
											<span className="break-words">Compact: {compactStatus.text}</span>
										</span>
									)}
								</div>
							</>
						)}
					</div>

					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="border-b border-pi-border px-3.5 py-2 text-2xs font-medium text-pi-text">
							Session worker smoke test
						</div>
						<form
							className="space-y-2 px-3.5 py-3"
							onSubmit={(event) => {
								event.preventDefault();
								void runTurn();
							}}
						>
							<div className="flex gap-2">
								<Input
									scale="sm"
									mono
									aria-label="Session id"
									value={sessionId}
									onChange={(event) => setSessionId(event.target.value)}
									className="w-28 shrink-0"
									placeholder="session id"
								/>
								<Input
									scale="sm"
									aria-label="Prompt"
									value={prompt}
									onChange={(event) => setPrompt(event.target.value)}
									className="min-w-0 flex-1"
									placeholder="Send a turn through the platform worker…"
								/>
								<Button type="submit" variant="primary" size="sm" disabled={turning || prompt.trim() === ""}>
									{turning ? "Running…" : "Send"}
								</Button>
							</div>
							{sessionError && (
								<div className="flex items-start gap-1.5 text-2xs text-pi-text-muted">
									<AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-pi-warning" />
									<span className="break-words">{sessionError}</span>
								</div>
							)}
							{reply !== null && (
								<div className="flex items-start gap-1.5 text-2xs text-pi-text-secondary">
									<Check className="mt-0.5 h-3 w-3 shrink-0 text-pi-success" />
									<span className="whitespace-pre-wrap break-words">{reply}</span>
								</div>
							)}
							{transcript.length > 0 && (
								<div className="max-h-40 space-y-1 overflow-auto rounded-md bg-pi-surface-overlay px-2.5 py-2">
									{transcript.map((row, index) => (
										<div key={`${row.role}-${index}`} className="text-2xs">
											<span className="font-mono text-3xs uppercase text-pi-text-faint">{row.role}</span>
											<span className="ml-1.5 whitespace-pre-wrap break-words text-pi-text-secondary">{row.text}</span>
										</div>
									))}
								</div>
							)}
						</form>
					</div>
				</>
			)}
		</section>
	);
}
