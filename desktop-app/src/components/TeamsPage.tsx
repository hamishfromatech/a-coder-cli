import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { useSessionStore } from "../stores/session-store";
import * as rpc from "../lib/rpc";
import { Button } from "./ui/Button";
import { Badge, type BadgeVariant } from "./ui/Badge";
import { PageShell } from "./ui/PageShell";

export interface TeamsPageProps {
	onClose: () => void;
}

const TEAM_LEAD_NAME = "team-lead";

function formatJoined(ms: number): string {
	return new Date(ms).toLocaleString();
}

function formatAge(ms: number): string {
	const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
	if (sec < 60) return `${sec}s ago`;
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min}m ago`;
	const hr = Math.floor(min / 60);
	if (hr < 24) return `${hr}h ago`;
	return `${Math.floor(hr / 24)}d ago`;
}

/** Agent teams — a main-column page (formerly a modal viewer). Shows teams on
 *  disk and expands a live member's transcript inline. */
export function TeamsPage({ onClose }: TeamsPageProps) {
	const [teams, setTeams] = useState<rpc.TeamFile[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [viewingMember, setViewingMember] = useState<string | null>(null);
	const subAgents = useSessionStore((s) => s.subAgents);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const files = await rpc.readTeams();
			files.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
			setTeams(files);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<PageShell
			eyebrow="Tools / agent teams"
			title="Teams"
			description="Teams the lead is coordinating. Live members can be expanded to read their transcript."
			onClose={onClose}
			closeLabel="Close teams"
			actions={
				<Button
					variant="secondary"
					size="sm"
					icon={RefreshCw}
					loading={loading}
					onClick={() => void load()}
				>
					Refresh
				</Button>
			}
			bodyClassName="px-8 py-5"
		>
			{loading && teams.length === 0 ? (
				<div className="flex h-32 items-center justify-center gap-2 text-xs text-pi-text-muted">
					<Loader2 className="h-4 w-4 animate-spin" />
					Loading teams…
				</div>
			) : error ? (
				<p className="py-10 text-center text-xs text-pi-error">{error}</p>
			) : teams.length === 0 ? (
				<div className="py-14 text-center">
					<p className="text-[13px] font-medium text-pi-text-secondary">No active team</p>
					<p className="mx-auto mt-2 max-w-sm text-2xs leading-relaxed text-pi-text-muted">
						Agent Teams lets the lead coordinate long-running parallel roles. Ask the
						assistant to create a team and spawn teammates, and they will show up here.
					</p>
				</div>
			) : (
				<div className="flex flex-col">
					{teams.map((team) => (
						<section key={team.name} className="border-t border-pi-border py-5 first:border-t-0 first:pt-0">
							<header className="mb-3 flex items-baseline justify-between gap-3">
								<div className="min-w-0">
									<h2 className="font-serif text-[22px] font-semibold leading-tight tracking-tight text-pi-text">
										{team.name}
									</h2>
									{team.description && (
										<p className="mt-1 text-2xs text-pi-text-muted">{team.description}</p>
									)}
								</div>
								<span className="shrink-0 font-mono text-3xs text-pi-text-faint">
									created {formatAge(team.createdAt)}
								</span>
							</header>
							<ul className="divide-y divide-pi-border">
								{team.members.map((member) => {
									const isLead = member.name === TEAM_LEAD_NAME;
									const variant: BadgeVariant = member.isActive ? "accent" : "muted";
									const live = subAgents.find((a) => a.teammateName === member.name);
									const isViewing = viewingMember === member.agentId;
									return (
										<li
											key={member.agentId}
											className={`py-3 ${live ? "cursor-pointer hover-paint" : ""}`}
											onClick={
												live
													? () => setViewingMember(isViewing ? null : member.agentId)
													: undefined
											}
										>
											<div className="flex items-center justify-between gap-3">
												<div className="flex min-w-0 flex-1 items-center gap-2">
													<span className="truncate text-xs font-medium text-pi-text">
														{member.name}
													</span>
													{isLead ? (
														<Badge variant="success" size="sm">
															Lead
														</Badge>
													) : (
														<Badge variant={variant} size="sm">
															{member.isActive ? "Working" : "Idle"}
														</Badge>
													)}
													{(member.unread ?? 0) > 0 && (
														<Badge variant="warning" size="sm">
															{member.unread} new
														</Badge>
													)}
												</div>
												{member.agentType && member.agentType !== TEAM_LEAD_NAME && (
													<span className="shrink-0 font-mono text-3xs text-pi-text-muted">
														{member.agentType}
													</span>
												)}
											</div>
											{(member.worktreePath || member.joinedAt) && (
												<div className="mt-1 space-y-0.5 font-mono text-3xs text-pi-text-faint">
													{member.worktreePath && (
														<p className="truncate">worktree: {member.worktreePath}</p>
													)}
													<p>joined {formatJoined(member.joinedAt)}</p>
												</div>
											)}
											{live && isViewing && (
												<div
													className="mt-2 max-h-56 overflow-y-auto rounded-pi-lg bg-pi-surface-raised px-3 py-2"
													onClick={(event) => event.stopPropagation()}
												>
													<div className="mb-1 flex items-center gap-2 font-mono text-3xs text-pi-text-faint">
														<span>
															{live.toolUseCount} tools · {live.turnCount} turns
															{live.totalTokens ? ` · ${live.totalTokens} tok` : ""}
														</span>
														<span className="ml-auto text-pi-accent">live</span>
													</div>
													{(live.timeline ?? []).slice(-10).map((event, i) => (
														<p key={i} className="whitespace-pre-wrap font-mono text-3xs leading-snug">
															{event.type === "text"
																? event.text.slice(0, 300)
																: event.type === "tool_use_start"
																	? `→ ${event.toolName}`
																	: event.type === "tool_use_done"
																		? `${event.isError ? "✗" : "✓"} ${event.toolName}${event.resultPreview ? ` ⎿ ${event.resultPreview}` : ""}`
																		: event.type === "turn_complete"
																			? `— turn ${event.turnCount}${event.usage ? ` · ${event.usage.totalTokens.toLocaleString()} tok` : ""}`
																			: event.type === "completed"
																				? `— completed (${event.toolUseCount} tools)`
																				: "— aborted"}
														</p>
													))}
													{(live.timeline ?? []).length === 0 && (
														<p className="font-mono text-3xs text-pi-text-faint">(no events yet)</p>
													)}
												</div>
											)}
											{live && !isViewing && (
												<p className="mt-1 text-3xs text-pi-text-faint">
													Click to view live transcript
												</p>
											)}
										</li>
									);
								})}
							</ul>
						</section>
					))}
				</div>
			)}
		</PageShell>
	);
}
