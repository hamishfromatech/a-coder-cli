import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search, X } from "lucide-react";
import * as rpc from "../lib/rpc";
import { ExtensionsSection } from "./panels/widgets/ExtensionsSection";
import { McpServersEditor } from "./panels/widgets/McpServersEditor";
import { RecipeSettingsPanel } from "./panels/widgets/RecipeSettingsPanel";
import { toast } from "../stores/toast-store";

type Tab = "skills" | "integrations" | "extensions" | "recipes";
type ScopeFilter = "all" | "builtin" | "project" | "off";

interface CapabilitiesProps {
	cwd?: string | null;
	onClose: () => void;
}

/** Capabilities surface.
 *
 *  Direction: a technical ledger, not a card wall. The page reads like an
 *  instrument inventory — serif display title, mono metadata, hairline rows,
 *  a left index that carries the filters and their counts. One authored
 *  entrance (staggered row reveal) and one hover cue (a hairline that fills),
 *  nothing else moving. */
export function Capabilities({ cwd, onClose }: CapabilitiesProps) {
	const [tab, setTab] = useState<Tab>("skills");
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<ScopeFilter>("all");
	const [skills, setSkills] = useState<rpc.SkillDetail[] | null>(null);
	const [servers, setServers] = useState<rpc.McpServerState[] | null>(null);
	const [catalog, setCatalog] = useState<rpc.McpCatalogEntry[]>([]);
	// MCP config lives here now: the editor is controlled, so this surface owns
	// the settings-file read/write the settings panel used to do.
	const [configOpen, setConfigOpen] = useState(false);
	const [serverConfig, setServerConfig] = useState<Record<string, unknown>[] | undefined>();
	const writeTimer = useRef<number | undefined>(undefined);

	useEffect(() => {
		if (!configOpen) return;
		void (async () => {
			try {
				const file = await rpc.readSettingsFile({ scope: "global", cwd: cwd ?? undefined });
				setServerConfig((file.mcpServers as Record<string, unknown>[] | undefined) ?? undefined);
			} catch {
				setServerConfig(undefined);
			}
		})();
	}, [configOpen, cwd]);

	const writeServerConfig = useCallback(
		(next: Record<string, unknown>[] | undefined) => {
			setServerConfig(next);
			window.clearTimeout(writeTimer.current);
			writeTimer.current = window.setTimeout(() => {
				void (async () => {
					try {
						const file = await rpc.readSettingsFile({
							scope: "global",
							cwd: cwd ?? undefined,
						});
						await rpc.writeSettingsFile({
							scope: "global",
							cwd: cwd ?? undefined,
							value: { ...file, mcpServers: next },
						});
					} catch (e) {
						toast.error(
							"Could not save MCP servers",
							e instanceof Error ? e.message : String(e),
						);
					}
				})();
			}, 450);
		},
		[cwd],
	);

	const [adding, setAdding] = useState<string | null>(null);

	/** Install a catalog entry in place: Capabilities owns MCP configuration, so
	 *  adding never leaves this surface for the settings modal. */
	const addFromCatalog = useCallback(
		async (entry: rpc.McpCatalogEntry) => {
			if (adding) return;
			setAdding(entry.id);
			try {
				let current = serverConfig;
				if (current === undefined) {
					const file = await rpc.readSettingsFile({
						scope: "global",
						cwd: cwd ?? undefined,
					});
					current = (file.mcpServers as Record<string, unknown>[] | undefined) ?? [];
				}
				const name = entry.config.name || entry.name;
				const exists = (current ?? []).some(
					(server) => (server as { name?: string }).name === name,
				);
				if (exists) {
					toast.info(`${name} is already configured`);
					setConfigOpen(true);
					return;
				}
				writeServerConfig([...(current ?? []), { ...entry.config, disabled: false }]);
				setConfigOpen(true);
				toast.success(`Added ${entry.title || name}`);
				window.setTimeout(() => void loadIntegrations(), 1600);
			} catch (e) {
				toast.error(
					`Could not add ${entry.title || entry.name}`,
					e instanceof Error ? e.message : String(e),
				);
			} finally {
				setAdding(null);
			}
		},
		[adding, serverConfig, cwd, writeServerConfig],
	);

	const loadSkills = useCallback(async () => {
		try {
			setSkills(await rpc.listSkillDetails(cwd));
		} catch (e) {
			setSkills([]);
			toast.error("Could not read skills", e instanceof Error ? e.message : String(e));
		}
	}, [cwd]);

	const loadIntegrations = useCallback(async () => {
		try {
			const { servers: live } = await rpc.getMcpStatus();
			setServers(live);
		} catch {
			setServers([]);
		}
		try {
			const { servers: entries } = await rpc.getMcpCatalog();
			setCatalog(entries);
		} catch {
			setCatalog([]);
		}
	}, []);

	useEffect(() => {
		void loadSkills();
		void loadIntegrations();
	}, [loadSkills, loadIntegrations]);


	const counts = useMemo(() => {
		const all = skills ?? [];
		return {
			all: all.length,
			builtin: all.filter((s) => s.scope !== "project").length,
			project: all.filter((s) => s.scope === "project").length,
			off: all.filter((s) => !s.enabled).length,
		};
	}, [skills]);

	const visibleSkills = useMemo(() => {
		const q = query.trim().toLowerCase();
		return (skills ?? []).filter((skill) => {
			if (filter === "builtin" && skill.scope === "project") return false;
			if (filter === "project" && skill.scope !== "project") return false;
			if (filter === "off" && skill.enabled) return false;
			if (!q) return true;
			return (
				skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q)
			);
		});
	}, [skills, query, filter]);

	const groupedSkills = useMemo(() => {
		const builtin = visibleSkills.filter((s) => s.scope !== "project");
		const project = visibleSkills.filter((s) => s.scope === "project");
		return [
			{ key: "builtin", label: "Built in", items: builtin },
			{ key: "project", label: "Project", items: project },
		].filter((group) => group.items.length > 0);
	}, [visibleSkills]);

	const visibleServers = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return servers ?? [];
		return (servers ?? []).filter(
			(server) =>
				server.name.toLowerCase().includes(q) ||
				(server.error ?? "").toLowerCase().includes(q),
		);
	}, [servers, query]);

	const activeCount = tab === "skills" ? counts.all : (servers?.length ?? 0);

	return (
		<div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-pi-bg text-pi-text">
			<div aria-hidden className="cap-grid pointer-events-none absolute inset-0" />

			{/* Masthead */}
			<header className="relative shrink-0 border-b border-pi-border px-8 pb-5 pt-7">
				<div className="flex items-end justify-between gap-6">
					<div className="min-w-0">
						<p className="mb-2 font-sans text-3xs font-semibold uppercase tracking-[0.16em] text-pi-text-faint">
							Workspace / extensions
						</p>
						<h1 className="font-serif text-[36px] font-semibold leading-none tracking-tight text-pi-text">
							Capabilities
						</h1>
						<p className="mt-2.5 max-w-md text-xs leading-relaxed text-pi-text-muted">
							What this agent can reach beyond the repo — skills it loads, servers it
							speaks to, extensions it installs and saved automation recipes it replays.
						</p>
					</div>
					<div className="flex shrink-0 items-stretch gap-0">
						<Stat value={counts.all} label="Skills" />
						<Stat value={servers?.length ?? 0} label="Servers" />
						<button
							type="button"
							onClick={onClose}
							aria-label="Close capabilities"
							className="-mr-2 ml-4 flex h-7 w-7 items-center justify-center rounded-pi-md text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
						>
							<X className="h-3.5 w-3.5" />
						</button>
					</div>
				</div>

				{/* Tabs sit on the rule, text-only, with a real underline on the active one. */}
				<nav role="tablist" aria-label="Capabilities sections" className="mt-6 flex items-center gap-6">
					<LedgerTab active={tab === "skills"} onClick={() => setTab("skills")} count={counts.all}>
						Skills
					</LedgerTab>
					<LedgerTab
						active={tab === "integrations"}
						onClick={() => setTab("integrations")}
						count={servers?.length ?? 0}
					>
						Integrations
					</LedgerTab>
					<LedgerTab active={tab === "extensions"} onClick={() => setTab("extensions")}>
						Extensions
					</LedgerTab>
					<LedgerTab active={tab === "recipes"} onClick={() => setTab("recipes")}>
						Recipes
					</LedgerTab>
				</nav>
			</header>

			<div className="relative flex min-h-0 flex-1">
				{/* Index: filters live here, with counts, as a column not a chip row. */}
				{(tab === "skills" || tab === "integrations") && (
				<aside className="hidden w-[228px] shrink-0 flex-col border-r border-pi-border px-5 py-5 md:flex">
					<label className="mb-5 flex h-8 items-center gap-2 border-b border-pi-border focus-within:border-pi-text-muted">
						<Search className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder={tab === "skills" ? "Filter skills" : "Filter servers"}
							className="min-w-0 flex-1 bg-transparent text-xs text-pi-text placeholder:text-pi-text-faint focus:outline-none"
						/>
					</label>

					{tab === "skills" ? (
						<div className="flex flex-col">
							<p className="mb-2 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
								Scope
							</p>
							{(
								[
									["all", "All skills", counts.all],
									["builtin", "Built in", counts.builtin],
									["project", "Project", counts.project],
									["off", "Disabled", counts.off],
								] as const
							).map(([id, label, count]) => (
								<IndexItem
									key={id}
									active={filter === id}
									onClick={() => setFilter(id)}
									label={label}
									count={count}
								/>
							))}
						</div>
					) : (
						<div className="flex flex-col">
							<p className="mb-2 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
								Manage
							</p>
							<button
								type="button"
								onClick={() => setConfigOpen((open) => !open)}
								aria-pressed={configOpen}
								className={`py-1.5 text-left text-xs transition-hover ${
									configOpen
										? "text-pi-text"
										: "text-pi-text-muted hover:text-pi-text"
								}`}
							>
								{configOpen ? "Close configuration" : "Configure servers"}
							</button>
							<button
								type="button"
								onClick={() => {
									void loadIntegrations();
								}}
								className="py-1.5 text-left text-xs text-pi-text-muted transition-hover hover:text-pi-text"
							>
								Refresh status
							</button>
						</div>
					)}

					<div className="mt-auto pt-6">
						<p className="font-mono text-3xs leading-relaxed text-pi-text-faint">
							{activeCount} registered
							<br />
							{cwd ? "project-scoped" : "user scope"}
						</p>
					</div>
				</aside>
				)}

				{/* Field */}
				<div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
					{tab === "extensions" ? (
						<ExtensionsSection />
					) : tab === "recipes" ? (
						<RecipeSettingsPanel cwd={cwd ?? undefined} />
					) : tab === "skills" ? (
						skills === null ? (
							<Busy label="Reading skills" />
						) : visibleSkills.length === 0 ? (
							<Nothing
								title="No skills match"
								body="Skills live in ~/.a-coder/cli/agent/skills and the project's .a-coder-cli/skills."
							/>
						) : (
							groupedSkills.map((group, groupIndex) => (
								<LedgerSection
									key={group.key}
									label={group.label}
									meta={`${group.items.length} entries`}
									first={groupIndex === 0}
								>
									{group.items.map((skill, index) => (
										<SkillRow
											key={skill.path}
											index={index + 1}
											skill={skill}
											delay={index * 22}
										/>
									))}
								</LedgerSection>
							))
						)
					) : servers === null ? (
						<Busy label="Reading integrations" />
					) : (
						<>
							{configOpen && (
								<div className="mb-8 rounded-pi-lg border border-pi-border bg-pi-surface/60 p-4">
									<p className="mb-3 font-mono text-3xs uppercase tracking-[0.18em] text-pi-text-faint">
										Server configuration
									</p>
									<McpServersEditor
										value={serverConfig}
										onChange={(next) =>
											writeServerConfig(next as Record<string, unknown>[] | undefined)
										}
										scope="global"
									/>
								</div>
							)}
							<LedgerSection label="On this device" meta={`${visibleServers.length} connected`} first>
								{visibleServers.length === 0 ? (
									<Nothing
										title="No servers configured"
										body="Pick one from Available below to install it, or configure a server by hand — everything stays on this page."
									/>
								) : (
									visibleServers.map((server, index) => (
										<ServerRow key={server.name} index={index + 1} server={server} delay={index * 22} />
									))
								)}
							</LedgerSection>

							{catalog.length > 0 && (
								<LedgerSection label="Available" meta={`${catalog.length} in catalog`}>
									{catalog.slice(0, 12).map((entry, index) => (
										<CatalogRow
											key={entry.id}
											index={index + 1}
											entry={entry}
											delay={index * 22}
											adding={adding === entry.id}
											onAdd={() => void addFromCatalog(entry)}
										/>
									))}
								</LedgerSection>
							)}
						</>
					)}
				</div>
			</div>
		</div>
	);
}

function Stat({ value, label }: { value: number; label: string }) {
	return (
		<div className="flex min-w-[74px] flex-col items-end justify-end border-l border-pi-border px-4">
			<span className="font-mono text-xl leading-none tabular-nums text-pi-text">{value}</span>
			<span className="mt-1 font-sans text-3xs font-semibold uppercase tracking-[0.12em] text-pi-text-faint">
				{label}
			</span>
		</div>
	);
}

function LedgerTab({
	active,
	onClick,
	count,
	children,
}: {
	active: boolean;
	onClick: () => void;
	count?: number;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			role="tab"
			aria-selected={active}
			onClick={onClick}
			className={`group relative -mb-5 flex items-baseline gap-1.5 pb-4 text-sm transition-hover focus-visible:outline-none ${
				active ? "text-pi-text" : "text-pi-text-muted hover:text-pi-text"
			}`}
		>
			<span className="font-medium">{children}</span>
			<span className="font-mono text-3xs tabular-nums text-pi-text-faint">{count}</span>
			<span
				aria-hidden
				className={`absolute inset-x-0 bottom-0 h-px transition-colors ${
					active ? "bg-pi-text" : "bg-transparent group-hover:bg-pi-border-strong"
				}`}
			/>
		</button>
	);
}

function IndexItem({
	active,
	onClick,
	label,
	count,
}: {
	active: boolean;
	onClick: () => void;
	label: string;
	count: number;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`group -mx-2 flex items-baseline justify-between rounded-pi-sm px-2 py-1.5 text-left text-xs transition-hover ${
				active ? "text-pi-text" : "text-pi-text-muted hover:text-pi-text"
			}`}
		>
			<span className="flex items-baseline gap-2">
				<span
					aria-hidden
					className={`h-px w-2 transition-colors ${active ? "bg-pi-accent" : "bg-transparent group-hover:bg-pi-border-strong"}`}
				/>
				{label}
			</span>
			{count !== undefined && (
				<span className="font-mono text-3xs tabular-nums text-pi-text-faint">{count}</span>
			)}
		</button>
	);
}

function LedgerSection({
	label,
	meta,
	first = false,
	children,
}: {
	label: string;
	meta: string;
	first?: boolean;
	children: React.ReactNode;
}) {
	return (
		<section className={first ? "" : "mt-9"}>
			<div className="mb-1 flex items-baseline justify-between border-b border-pi-text/10 pb-2">
				<h2 className="font-sans text-2xs font-semibold uppercase tracking-[0.14em] text-pi-text-muted">
					{label}
				</h2>
				<span className="font-mono text-3xs tabular-nums text-pi-text-faint">{meta}</span>
			</div>
			<div>{children}</div>
		</section>
	);
}

/** One ledger row. The index is a real position, the hairline fills on hover,
 *  and the switch is the only filled control on the surface. */
function SkillRow({
	index,
	skill,
	delay,
}: {
	index: number;
	skill: rpc.SkillDetail;
	delay: number;
}) {
	return (
		<div
			className="cap-reveal group relative grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-4 border-b border-pi-border/40 py-3.5 pl-2 pr-1 transition-colors hover:border-pi-border-strong hover:bg-pi-surface/40"
			style={{ animationDelay: `${delay}ms` }}
		>
			<span
				aria-hidden
				className="absolute inset-y-0 left-0 w-px bg-transparent transition-colors group-hover:bg-pi-accent/70"
			/>
			<span className="pt-0.5 font-mono text-3xs tabular-nums text-pi-text-faint">
				{String(index).padStart(2, "0")}
			</span>
			<div className="min-w-0">
				<div className="flex items-baseline gap-2">
					<h3 className="truncate text-[15px] font-semibold text-pi-text">{skill.name}</h3>
					{skill.source && (
						<span className="shrink-0 font-mono text-3xs uppercase tracking-wider text-pi-text-faint">
							{skill.source}
						</span>
					)}
				</div>
				<p className="mt-0.5 line-clamp-2 max-w-2xl text-2xs leading-relaxed text-pi-text-muted">
					{skill.description || "No description"}
				</p>
			</div>
		</div>
	);
}

function ServerRow({
	index,
	server,
	delay,
}: {
	index: number;
	server: rpc.McpServerState;
	delay: number;
}) {
	const tone =
		server.status === "ok"
			? "bg-pi-success"
			: server.status === "error"
				? "bg-pi-error"
				: server.status === "connecting"
					? "bg-pi-warning"
					: "bg-pi-text-faint";
	const detail =
		server.status === "ok"
			? `${server.toolCount ?? 0} tools`
			: server.status === "connecting"
				? "connecting"
				: server.status;
	return (
		<div
			className="cap-reveal group relative grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-start gap-4 border-b border-pi-border/40 py-3.5 pl-2 pr-1 transition-colors hover:border-pi-border-strong hover:bg-pi-surface/40"
			style={{ animationDelay: `${delay}ms` }}
		>
			<span
				aria-hidden
				className="absolute inset-y-0 left-0 w-px bg-transparent transition-colors group-hover:bg-pi-accent/70"
			/>
			<span className="pt-0.5 font-mono text-3xs tabular-nums text-pi-text-faint">
				{String(index).padStart(2, "0")}
			</span>
			<div className="min-w-0">
				<div className="flex items-baseline gap-2">
					<h3 className="truncate text-[15px] font-semibold text-pi-text">{server.name}</h3>
					<span className="shrink-0 font-mono text-3xs uppercase tracking-wider text-pi-text-faint">
						MCP · {server.source ?? "global"}
					</span>
				</div>
				{server.error && (
					<p className="mt-0.5 truncate text-2xs text-pi-error">{server.error}</p>
				)}
			</div>
			<span className="mt-1 flex shrink-0 items-center gap-2 font-mono text-3xs tabular-nums text-pi-text-muted">
				<span aria-hidden className={`h-1.5 w-1.5 rounded-full ${tone}`} />
				{detail}
			</span>
		</div>
	);
}

function CatalogRow({
	index,
	entry,
	delay,
	adding,
	onAdd,
}: {
	index: number;
	entry: rpc.McpCatalogEntry;
	delay: number;
	adding: boolean;
	onAdd: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onAdd}
			className="cap-reveal group relative grid w-full grid-cols-[2.5rem_minmax(0,1fr)_auto] items-start gap-4 border-b border-pi-border/60 py-3.5 pl-2 pr-1 text-left transition-colors hover:border-pi-border-strong focus-visible:outline-none"
			style={{ animationDelay: `${delay}ms` }}
		>
			<span
				aria-hidden
				className="absolute inset-y-0 left-0 w-px bg-transparent transition-colors group-hover:bg-pi-accent/70"
			/>
			<span className="pt-0.5 font-mono text-3xs tabular-nums text-pi-text-faint">
				{String(index).padStart(2, "0")}
			</span>
			<div className="min-w-0">
				<h3 className="truncate text-[15px] font-semibold text-pi-text">
					{entry.title || entry.name}
				</h3>
				<p className="mt-0.5 truncate text-2xs text-pi-text-muted">{entry.description}</p>
			</div>
			<span className="mt-1 flex shrink-0 items-center gap-1.5 font-mono text-3xs uppercase tracking-wider text-pi-text-faint transition-colors group-hover:text-pi-text">
				{adding ? (
					<>
						<Loader2 className="h-3 w-3 animate-spin" />
						Adding
					</>
				) : (
					"Add"
				)}
			</span>
		</button>
	);
}

function Busy({ label }: { label: string }) {
	return (
		<div className="flex items-center gap-2 py-10 text-xs text-pi-text-muted">
			<Loader2 className="h-3.5 w-3.5 animate-spin" />
			{label}…
		</div>
	);
}

function Nothing({ title, body }: { title: string; body: string }) {
	return (
		<div className="py-10">
			<h3 className="font-serif text-lg font-semibold text-pi-text">{title}</h3>
			<p className="mt-1 max-w-md text-xs leading-relaxed text-pi-text-muted">{body}</p>
		</div>
	);
}
