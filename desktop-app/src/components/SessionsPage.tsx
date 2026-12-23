import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, MessageCircle, Search } from "lucide-react";
import * as rpc from "../lib/rpc";
import { useSessionStore } from "../stores/session-store";
import { toast } from "../stores/toast-store";
import { PageShell } from "./ui/PageShell";

function relativeTime(iso: string): string {
	const delta = Date.now() - new Date(iso).getTime();
	if (!Number.isFinite(delta)) return "";
	if (delta < 60_000) return "just now";
	if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
	if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
	return `${Math.floor(delta / 86_400_000)}d ago`;
}

function sessionTitle(session: rpc.RpcSessionInfo): string {
	const first = session.firstMessage?.trim();
	if (first) return first.split("\n")[0]!.slice(0, 110);
	return new Date(session.modified).toLocaleString();
}

export interface SessionsPageProps {
	onClose: () => void;
	onResume: (sessionPath: string) => void;
}

/** All sessions — a searchable main-column page that resumes any session
 *  stored in this profile. Replaces the former centered resume overlay. */
export function SessionsPage({ onClose, onResume }: SessionsPageProps) {
	const [sessions, setSessions] = useState<rpc.RpcSessionInfo[] | null>(null);
	const [query, setQuery] = useState("");
	const [highlight, setHighlight] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);
	const currentSessionFile = useSessionStore((s) => s.sessionFile);
	const isStreaming = useSessionStore((s) => s.isStreaming);

	useEffect(() => {
		let cancelled = false;
		void rpc
			.listSessions()
			.then((res) => {
				if (!cancelled) setSessions(res.sessions ?? []);
			})
			.catch((e) => {
				if (!cancelled) {
					setSessions([]);
					toast.error("Failed to list sessions", e instanceof Error ? e.message : String(e));
				}
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		const sorted = [...(sessions ?? [])].sort(
			(a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime(),
		);
		if (!q) return sorted;
		return sorted.filter((s) => {
			const hay = `${sessionTitle(s)} ${s.firstMessage} ${s.cwd} ${s.id}`.toLowerCase();
			return hay.includes(q);
		});
	}, [sessions, query]);

	useEffect(() => {
		setHighlight(0);
	}, [query]);

	useEffect(() => {
		const frame = requestAnimationFrame(() => inputRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, []);

	const pick = (session: rpc.RpcSessionInfo) => {
		onResume(session.path);
		onClose();
	};

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			setHighlight((h) => Math.min(filtered.length - 1, h + 1));
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			setHighlight((h) => Math.max(0, h - 1));
		} else if (event.key === "Enter") {
			event.preventDefault();
			const item = filtered[highlight];
			if (item) pick(item);
		} else if (event.key === "Escape") {
			event.preventDefault();
			onClose();
		}
	};

	return (
		<PageShell
			eyebrow="Library"
			title="Sessions"
			description="Every conversation stored in this profile, newest first. Pick one to resume it."
			onClose={onClose}
			closeLabel="Close sessions"
			innerClassName="max-w-4xl"
			bodyClassName="px-8 py-5"
		>
			<div className="flex items-center gap-2.5 border-b border-pi-border pb-2 transition-colors focus-within:border-pi-text-muted">
				<Search className="h-4 w-4 shrink-0 text-pi-text-faint" aria-hidden />
				<input
					ref={inputRef}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					onKeyDown={onKeyDown}
					placeholder="Search sessions…"
					aria-label="Search sessions"
					spellCheck={false}
					className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-pi-text outline-none placeholder:text-pi-text-faint"
				/>
				{sessions !== null && (
					<span className="shrink-0 font-mono text-3xs text-pi-text-faint">
						{filtered.length} session{filtered.length === 1 ? "" : "s"}
					</span>
				)}
			</div>

			<div className="mt-2">
				{sessions === null ? (
					<div className="flex items-center justify-center gap-2 py-16 text-xs text-pi-text-muted">
						<Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading sessions…
					</div>
				) : filtered.length === 0 ? (
					<div className="py-16 text-center">
						<p className="text-xs text-pi-text-muted">
							{sessions.length === 0 ? "No sessions yet." : `No sessions match “${query}”.`}
						</p>
					</div>
				) : (
					<ul className="divide-y divide-pi-border">
						{filtered.map((session, index) => {
							const title = sessionTitle(session);
							const active = index === highlight;
							const isCurrent = session.path === currentSessionFile;
							return (
								<li key={session.path}>
									<button
										type="button"
										onClick={() => pick(session)}
										onMouseEnter={() => setHighlight(index)}
										className={`flex w-full items-start gap-3 px-2 py-3 text-left hover-paint focus-visible:shadow-focus focus-visible:outline-none ${
											active ? "bg-pi-surface-raised" : ""
										}`}
									>
										<MessageCircle
											className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-text-faint"
											aria-hidden
										/>
										<span className="flex min-w-0 flex-1 flex-col gap-0.5">
											<span
												className={`truncate text-[13px] leading-snug ${
													isCurrent ? "text-pi-text-muted italic" : "text-pi-text"
												}`}
											>
												{title}
												{isCurrent && (
													<span className="ml-2 not-italic font-mono text-4xs uppercase tracking-[0.12em] text-pi-accent">
														current
													</span>
												)}
											</span>
											{session.cwd && (
												<span className="truncate font-mono text-3xs text-pi-text-faint">
													{session.cwd.split(/[/\\]/).filter(Boolean).at(-1) ?? session.cwd}
												</span>
											)}
										</span>
										{isCurrent && isStreaming && (
											<Loader2
												className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-pi-accent"
												aria-label="streaming"
											/>
										)}
										<span className="mt-0.5 shrink-0 font-mono text-3xs pi-tabular text-pi-text-faint">
											{session.messageCount}m · {relativeTime(session.modified)}
										</span>
										<Check
											className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-accent ${
												active ? "opacity-100" : "opacity-0"
											}`}
											aria-hidden
										/>
									</button>
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</PageShell>
	);
}
