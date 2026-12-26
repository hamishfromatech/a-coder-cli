import {
	Activity,
	AlertCircle,
	Archive,
	Blocks,
	Bot,
	Building2,
	Check,
	Code2,
	Download,
	FileText,
	Globe,
	KeyRound,
	Loader2,
	MessageSquare,
	Mic,
	Plus,
	RefreshCw,
	Search,
	Server,
	Sliders,
	Smartphone,
	Trash2,
	Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { confirm } from "../../../stores/confirm-store";
import {
	platformAddExtensionMarketplace,
	platformExtensionMarketplace,
	platformExtensions,
	platformInstallExtension,
	platformRemoveExtension,
	platformRemoveExtensionMarketplace,
	platformRollbackExtension,
	platformToggleExtension,
	platformUpdateExtension,
	type PlatformExtension,
	type PlatformExtensionComponents,
	type PlatformExtensionMarketplaceEntry,
	type PlatformExtensionMarketplaceSource,
	type PlatformExtensionSource,
} from "../../../lib/platform-server";
import { Badge, type BadgeVariant } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Input";
import { Switch } from "../../ui/Switch";

type ExtensionFilter = "all" | "builtin" | "claude" | "community" | "enabled";

const FILTERS: { readonly id: ExtensionFilter; readonly label: string }[] = [
	{ id: "all", label: "All" },
	{ id: "enabled", label: "Enabled" },
	{ id: "builtin", label: "Built in" },
	{ id: "claude", label: "Claude" },
	{ id: "community", label: "Community" },
];

const EXTENSION_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
	browser: Globe,
	control: Sliders,
	cron: Wrench,
	documents: FileText,
	ide: Code2,
	learn: FileText,
	machines: Server,
	maintenance: Archive,
	observability: Activity,
	office: Building2,
	pwa: Smartphone,
	reach: Globe,
	review: MessageSquare,
	session: MessageSquare,
	signin: KeyRound,
	terminal: Code2,
	things: Blocks,
	voice: Mic,
	widgets: Blocks,
	workflows: Wrench,
	claude: Bot,
};

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function iconFor(extension: Pick<PlatformExtension, "name" | "kind">): React.ComponentType<{ className?: string }> {
	return EXTENSION_ICONS[extension.name] ?? (extension.kind === "claude" ? Bot : Blocks);
}

function kindBadge(extension: PlatformExtension): { readonly label: string; readonly variant: BadgeVariant } {
	if (extension.builtIn) return { label: "Built in", variant: "muted" };
	if (extension.kind === "claude") return { label: "Claude", variant: "accent" };
	return { label: "Community", variant: "outline" };
}

function componentBadges(components: PlatformExtensionComponents): string[] {
	const labels: string[] = [];
	if (components.facets !== undefined && components.facets.length > 0) {
		labels.push(...components.facets.map((facet) => facet.charAt(0).toUpperCase() + facet.slice(1)));
	}
	if (components.skills !== undefined) labels.push(`${components.skills} skill${components.skills === 1 ? "" : "s"}`);
	if (components.commands !== undefined) {
		labels.push(`${components.commands} command${components.commands === 1 ? "" : "s"}`);
	}
	if (components.agents !== undefined) labels.push(`${components.agents} agent${components.agents === 1 ? "" : "s"}`);
	if (components.hooks !== undefined) labels.push(`${components.hooks} hook${components.hooks === 1 ? "" : "s"}`);
	if (components.mcpServers !== undefined) {
		labels.push(`${components.mcpServers} MCP server${components.mcpServers === 1 ? "" : "s"}`);
	}
	return labels;
}

function sourceLabel(source: PlatformExtensionSource): string {
	switch (source.kind) {
		case "builtin":
			return "Bundled with A-Coder";
		case "github":
		case "git":
			return source.git === undefined ? source.kind : `${source.git}${source.ref === undefined ? "" : ` @ ${source.ref}`}`;
		case "npm":
			return source.npm === undefined ? "npm" : `npm:${source.npm}${source.version === undefined ? "" : `@${source.version}`}`;
		case "claude-local":
			return source.path ?? "Local Claude plugin";
		case "claude-git":
			return source.git === undefined ? "Git Claude plugin" : `${source.git}${source.ref === undefined ? "" : ` @ ${source.ref}`}`;
		case "link":
			return source.folder ?? "Local folder";
		default:
			return source.kind;
	}
}

function matchesSearch(text: string, query: string): boolean {
	return query === "" || text.toLowerCase().includes(query);
}

function extensionMatches(extension: PlatformExtension, query: string): boolean {
	return matchesSearch(
		[
			extension.name,
			extension.title,
			extension.description,
			extension.author ?? "",
			extension.category,
			...extension.tags,
		].join(" "),
		query,
	);
}

function marketplaceMatches(entry: PlatformExtensionMarketplaceEntry, query: string): boolean {
	return matchesSearch(
		[
			entry.name,
			entry.title,
			entry.description,
			entry.author ?? "",
			entry.category ?? "",
			entry.marketplaceName,
			...entry.tags,
		].join(" "),
		query,
	);
}

function ClaudePluginInstallCard({
	value,
	onChange,
	onInstall,
	busy,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly onInstall: (value: string) => void;
	readonly busy: boolean;
}) {
	return (
		<section className="rounded-lg bg-pi-surface-raised p-4 shadow-ring">
			<h3 className="text-xs font-semibold text-pi-text">Add a Claude plugin</h3>
			<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
				Install a Claude Code plugin from a local folder or git repository. Its skills, commands, agents, hooks
				and MCP servers are loaded into new sessions.
			</p>
			<div className="mt-3 flex gap-2">
				<Input
					scale="sm"
					mono
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder="/path/to/claude-plugin or https://github.com/org/plugin.git"
					aria-label="Claude plugin folder or git URL"
				/>
				<Button
					size="sm"
					variant="primary"
					icon={Download}
					loading={busy}
					disabled={busy || value.trim() === ""}
					onClick={() => onInstall(value)}
				>
					Install
				</Button>
			</div>
		</section>
	);
}

function AddMarketplaceCard({
	value,
	onChange,
	onAdd,
	busy,
	sources,
	onRemove,
	errors,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly onAdd: (value: string) => void;
	readonly busy: boolean;
	readonly sources: readonly PlatformExtensionMarketplaceSource[];
	readonly onRemove: (id: string) => void;
	readonly errors: readonly { readonly marketplaceId: string; readonly error: string }[];
}) {
	return (
		<section className="rounded-lg bg-pi-surface-raised p-4 shadow-ring">
			<h3 className="text-xs font-semibold text-pi-text">Marketplace sources</h3>
			<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
				Add a Claude-style marketplace manifest by URL or local path. Sources are read-only catalogs; installing
				an entry requires a click.
			</p>
			<div className="mt-3 flex gap-2">
				<Input
					scale="sm"
					mono
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder="https://example.com/.claude-plugin/marketplace.json or /path/to/marketplace"
					aria-label="Marketplace manifest URL or folder"
				/>
				<Button
					size="sm"
					variant="secondary"
					icon={Plus}
					loading={busy}
					disabled={busy || value.trim() === ""}
					onClick={() => onAdd(value)}
				>
					Add source
				</Button>
			</div>
			{sources.length > 0 && (
				<div className="mt-3 space-y-1.5">
					{sources.map((source) => (
						<div
							key={source.id}
							className="flex items-center justify-between gap-2 rounded-md bg-pi-bg px-2.5 py-1.5"
						>
							<div className="min-w-0">
								<div className="truncate text-2xs font-medium text-pi-text">{source.name}</div>
								<div className="truncate font-mono text-3xs text-pi-text-faint" title={source.url}>
									{source.url}
								</div>
							</div>
							<Button
								size="icon-sm"
								variant="ghost-danger"
								aria-label={`Remove marketplace ${source.name}`}
								title={`Remove marketplace ${source.name}`}
								onClick={() => onRemove(source.id)}
							>
								<Trash2 className="h-3.5 w-3.5" />
							</Button>
						</div>
					))}
				</div>
			)}
			{errors.length > 0 && (
				<div className="mt-3 space-y-1">
					{errors.map((entry) => (
						<div key={entry.marketplaceId} className="text-2xs text-pi-error">
							{entry.marketplaceId}: {entry.error}
						</div>
					))}
				</div>
			)}
		</section>
	);
}

function InstallFromSourceCard({
	value,
	onChange,
	onInstall,
	busy,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly onInstall: (value: string) => void;
	readonly busy: boolean;
}) {
	return (
		<section className="rounded-lg bg-pi-surface-raised p-4 shadow-ring">
			<h3 className="text-xs font-semibold text-pi-text">Install an A-Coder extension</h3>
			<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
				Install an extension package from npm (`npm:package@1.2.3`) or git (`git:https://host/repo@main`).
			</p>
			<div className="mt-3 flex gap-2">
				<Input
					scale="sm"
					mono
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder="npm:package@1.2.3 or git:https://host/repo@main"
					aria-label="Extension npm or git source"
				/>
				<Button
					size="sm"
					variant="secondary"
					icon={Plus}
					loading={busy}
					disabled={busy || value.trim() === ""}
					onClick={() => onInstall(value)}
				>
					Install
				</Button>
			</div>
		</section>
	);
}

function ExtensionCard({
	extension,
	busy,
	onToggle,
	onUpdate,
	onRollback,
	onRemove,
}: {
	readonly extension: PlatformExtension;
	readonly busy: boolean;
	readonly onToggle: (extension: PlatformExtension) => void;
	readonly onUpdate: (extension: PlatformExtension) => void;
	readonly onRollback: (extension: PlatformExtension) => void;
	readonly onRemove: (extension: PlatformExtension) => void;
}) {
	const Icon = iconFor(extension);
	const badge = kindBadge(extension);
	const components = componentBadges(extension.components);
	return (
		<div className="flex items-start gap-3 rounded-lg bg-pi-surface-raised p-3 shadow-ring">
			<div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-pi-accent-soft text-pi-accent">
				<Icon className="h-4 w-4" />
			</div>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-xs font-semibold text-pi-text">{extension.title}</span>
					<Badge size="sm" variant={badge.variant}>
						{badge.label}
					</Badge>
					{extension.version !== undefined && (
						<span className="font-mono text-3xs text-pi-text-faint">v{extension.version}</span>
					)}
					{extension.required && (
						<Badge size="sm" variant="warning">
							Required
						</Badge>
					)}
				</div>
				{extension.description !== "" && (
					<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">{extension.description}</p>
				)}
				<div className="mt-2 flex flex-wrap items-center gap-1.5">
					{components.map((label) => (
						<Badge key={label} size="sm" variant="outline">
							{label}
						</Badge>
					))}
					<span className="truncate font-mono text-3xs text-pi-text-faint" title={sourceLabel(extension.source)}>
						{sourceLabel(extension.source)}
					</span>
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1">
				<Switch
					size="sm"
					checked={extension.enabled}
					disabled={busy || extension.required}
					ariaLabel={`${extension.enabled ? "Disable" : "Enable"} ${extension.title}`}
					onChange={() => onToggle(extension)}
				/>
				{!extension.builtIn && (
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={`Update ${extension.title}`}
						title={`Update ${extension.title}`}
						disabled={busy}
						onClick={() => onUpdate(extension)}
					>
						<RefreshCw className="h-3.5 w-3.5" />
					</Button>
				)}
				{!extension.builtIn && extension.kind === "community" && (
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={`Roll back ${extension.title}`}
						title={`Roll back ${extension.title}`}
						disabled={busy}
						onClick={() => onRollback(extension)}
					>
						<Archive className="h-3.5 w-3.5" />
					</Button>
				)}
				{!extension.builtIn && (
					<Button
						size="icon-sm"
						variant="ghost-danger"
						aria-label={`Remove ${extension.title}`}
						title={`Remove ${extension.title}`}
						disabled={busy}
						onClick={() => onRemove(extension)}
					>
						<Trash2 className="h-3.5 w-3.5" />
					</Button>
				)}
			</div>
		</div>
	);
}

function MarketplaceCard({
	entry,
	busy,
	onInstall,
}: {
	readonly entry: PlatformExtensionMarketplaceEntry;
	readonly busy: boolean;
	readonly onInstall: (entry: PlatformExtensionMarketplaceEntry) => void;
}) {
	return (
		<div className="flex items-start gap-3 rounded-lg bg-pi-surface-raised p-3 shadow-ring">
			<div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-pi-surface-overlay text-pi-text-secondary">
				<Bot className="h-4 w-4" />
			</div>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-xs font-semibold text-pi-text">{entry.title}</span>
					{entry.version !== undefined && (
						<span className="font-mono text-3xs text-pi-text-faint">v{entry.version}</span>
					)}
					<Badge size="sm" variant="outline">
						{entry.marketplaceName}
					</Badge>
				</div>
				{entry.description !== "" && (
					<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">{entry.description}</p>
				)}
				<div className="mt-2 flex flex-wrap items-center gap-1.5 text-3xs text-pi-text-faint">
					{entry.author !== undefined && <span>{entry.author}</span>}
					{entry.category !== undefined && <span>{entry.category}</span>}
					{entry.tags.map((tag) => (
						<span key={tag}>#{tag}</span>
					))}
				</div>
			</div>
			<Button
				size="sm"
				variant={entry.installed ? "ghost" : "primary"}
				icon={entry.installed ? Check : Download}
				disabled={entry.installed || busy}
				loading={busy}
				onClick={() => onInstall(entry)}
			>
				{entry.installed ? "Installed" : "Install"}
			</Button>
		</div>
	);
}

/** Settings → Extensions: installed extensions, marketplace, Claude plugins and marketplace sources. */
export function ExtensionsSection() {
	const [extensions, setExtensions] = useState<readonly PlatformExtension[]>([]);
	const [entries, setEntries] = useState<readonly PlatformExtensionMarketplaceEntry[]>([]);
	const [sources, setSources] = useState<readonly PlatformExtensionMarketplaceSource[]>([]);
	const [marketplaceErrors, setMarketplaceErrors] = useState<
		readonly { readonly marketplaceId: string; readonly error: string }[]
	>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [search, setSearch] = useState("");
	const [filter, setFilter] = useState<ExtensionFilter>("all");
	const [action, setAction] = useState<string | null>(null);
	const [claudeSource, setClaudeSource] = useState("");
	const [pluginSource, setPluginSource] = useState("");
	const [marketplaceSource, setMarketplaceSource] = useState("");

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [list, marketplace] = await Promise.all([platformExtensions(), platformExtensionMarketplace()]);
			setExtensions(list.extensions);
			setEntries(marketplace.entries);
			setSources(marketplace.sources);
			setMarketplaceErrors(marketplace.errors);
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const run = useCallback(
		async (key: string, work: () => Promise<void>) => {
			setAction(key);
			setError(null);
			try {
				await work();
				await refresh();
			} catch (caught) {
				setError(messageOf(caught));
			} finally {
				setAction(null);
			}
		},
		[refresh],
	);

	const query = search.trim().toLowerCase();
	const visibleExtensions = useMemo(
		() =>
			extensions.filter((extension) => {
				if (!extensionMatches(extension, query)) return false;
				if (filter === "enabled") return extension.enabled;
				if (filter === "builtin") return extension.builtIn;
				if (filter === "claude") return extension.kind === "claude";
				if (filter === "community") return extension.kind === "community";
				return true;
			}),
		[extensions, filter, query],
	);
	const visibleMarketplace = useMemo(
		() => entries.filter((entry) => entry.marketplaceId !== "builtin" && marketplaceMatches(entry, query)),
		[entries, query],
	);

	const toggleExtension = (extension: PlatformExtension) => {
		void run(`toggle:${extension.name}`, async () => {
			const next = await platformToggleExtension(extension.name, !extension.enabled);
			setExtensions(next);
		});
	};
	const updateExtension = (extension: PlatformExtension) => {
		void run(`update:${extension.name}`, async () => {
			const next = await platformUpdateExtension(extension.name);
			setExtensions(next);
		});
	};
	const rollbackExtension = (extension: PlatformExtension) => {
		void run(`rollback:${extension.name}`, async () => {
			const next = await platformRollbackExtension(extension.name);
			setExtensions(next);
		});
	};
	const removeExtension = (extension: PlatformExtension) => {
		void confirm({
			title: `Remove ${extension.title}?`,
			message: "The extension will be removed from this device. Your settings and data stay intact.",
			confirmLabel: "Remove",
			danger: true,
		}).then((confirmed) => {
			if (!confirmed) return;
			void run(`remove:${extension.name}`, async () => {
				const next = await platformRemoveExtension(extension.name);
				setExtensions(next);
			});
		});
	};
	const installMarketplaceEntry = (entry: PlatformExtensionMarketplaceEntry) => {
		void run(`install:${entry.id}`, async () => {
			await platformInstallExtension({ marketplaceId: entry.marketplaceId, name: entry.name });
			const next = await platformExtensions();
			setExtensions(next.extensions);
		});
	};
	const installClaude = (value: string) => {
		const trimmed = value.trim();
		if (trimmed === "") return;
		void run("install:claude", async () => {
			const source =
				/^(https?:\/\/|git@|ssh:\/\/)/i.test(trimmed)
					? { kind: "claude-git", git: trimmed, ref: "main" }
					: { kind: "claude-local", path: trimmed };
			await platformInstallExtension({ source });
			setClaudeSource("");
		});
	};
	const installPluginSource = (value: string) => {
		const trimmed = value.trim();
		if (trimmed === "") return;
		void run("install:plugin", async () => {
			let source: Record<string, unknown>;
			if (trimmed.startsWith("npm:")) {
				const spec = trimmed.slice("npm:".length);
				const at = spec.lastIndexOf("@");
				const name = at > 0 ? spec.slice(0, at) : spec;
				const version = at > 0 ? spec.slice(at + 1) : "latest";
				source = { kind: "npm", npm: name, version };
			} else if (trimmed.startsWith("git:")) {
				const spec = trimmed.slice("git:".length);
				const at = spec.lastIndexOf("@");
				const git = at > 0 && !spec.slice(0, at).endsWith(".git") ? spec.slice(0, at) : spec;
				const ref = at > 0 && !spec.slice(0, at).endsWith(".git") ? spec.slice(at + 1) : "main";
				source = { kind: "git", git, ref };
			} else {
				throw new Error("Use npm:package@version or git:https://host/repo@ref");
			}
			await platformInstallExtension({ source });
			setPluginSource("");
		});
	};
	const addMarketplace = (value: string) => {
		const trimmed = value.trim();
		if (trimmed === "") return;
		void run("marketplace:add", async () => {
			const added = await platformAddExtensionMarketplace({ url: trimmed });
			setSources(added.sources);
			setMarketplaceSource("");
		});
	};
	const removeMarketplace = (id: string) => {
		void run(`marketplace:remove:${id}`, async () => {
			const next = await platformRemoveExtensionMarketplace(id);
			setSources(next);
		});
	};

	const enabledCount = extensions.filter((extension) => extension.enabled).length;
	const claudeCount = extensions.filter((extension) => extension.kind === "claude").length;

	return (
		<div className="space-y-5">
			<div className="flex items-start justify-between gap-3">
				<div>
					<h3 className="text-sm font-semibold text-pi-text">Extensions</h3>
					<p className="mt-0.5 text-2xs leading-relaxed text-pi-text-muted">
						{enabledCount} enabled · {extensions.length} installed
						{claudeCount > 0 ? ` · ${claudeCount} Claude` : ""}
					</p>
				</div>
				<Button
					size="sm"
					variant="secondary"
					icon={RefreshCw}
					loading={loading}
					onClick={() => void refresh()}
				>
					Refresh
				</Button>
			</div>

			{error !== null && (
				<div className="flex items-start gap-2 rounded-md bg-pi-error/10 px-3 py-2 text-2xs text-pi-error">
					<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
					<span>{error}</span>
				</div>
			)}

			<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
				<div className="relative flex-1">
					<Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-pi-text-faint" />
					<Input
						scale="sm"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search extensions, skills, commands, agents…"
						aria-label="Search extensions"
						className="pl-8"
					/>
				</div>
				<div className="flex flex-wrap gap-1">
					{FILTERS.map((entry) => (
						<button
							key={entry.id}
							type="button"
							onClick={() => setFilter(entry.id)}
							aria-pressed={filter === entry.id}
							className={`rounded-md px-2 py-1 text-3xs font-medium transition-colors ${
								filter === entry.id
									? "bg-pi-accent text-pi-accent-foreground"
									: "bg-pi-surface-raised text-pi-text-secondary hover:bg-pi-surface-overlay hover:text-pi-text"
							}`}
						>
							{entry.label}
						</button>
					))}
				</div>
			</div>

			<section className="space-y-2">
				<div className="flex items-center justify-between">
					<h4 className="text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">Installed extensions</h4>
					{loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-pi-text-faint" />}
				</div>
				{visibleExtensions.length === 0 && !loading ? (
					<div className="rounded-lg bg-pi-surface-raised px-4 py-6 text-center text-2xs text-pi-text-muted">
						No extensions match your search.
					</div>
				) : (
					<div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
						{visibleExtensions.map((extension) => (
							<ExtensionCard
								key={extension.name}
								extension={extension}
								busy={action === `toggle:${extension.name}` || action === `update:${extension.name}` || action === `rollback:${extension.name}` || action === `remove:${extension.name}`}
								onToggle={toggleExtension}
								onUpdate={updateExtension}
								onRollback={rollbackExtension}
								onRemove={removeExtension}
							/>
						))}
					</div>
				)}
			</section>

			<section className="space-y-2">
				<div className="flex items-center justify-between">
					<h4 className="text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">Marketplace</h4>
					<span className="text-3xs text-pi-text-faint">
						{visibleMarketplace.length} available
					</span>
				</div>
				{visibleMarketplace.length === 0 ? (
					<div className="rounded-lg bg-pi-surface-raised px-4 py-5 text-center text-2xs text-pi-text-muted">
						Add a marketplace source below to browse Claude-style plugin catalogs.
					</div>
				) : (
					<div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
						{visibleMarketplace.map((entry) => (
							<MarketplaceCard
								key={entry.id}
								entry={entry}
								busy={action === `install:${entry.id}`}
								onInstall={installMarketplaceEntry}
							/>
						))}
					</div>
				)}
			</section>

			<div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
				<ClaudePluginInstallCard
					value={claudeSource}
					onChange={setClaudeSource}
					onInstall={installClaude}
					busy={action === "install:claude"}
				/>
				<AddMarketplaceCard
					value={marketplaceSource}
					onChange={setMarketplaceSource}
					onAdd={addMarketplace}
					busy={action === "marketplace:add"}
					sources={sources}
					onRemove={removeMarketplace}
					errors={marketplaceErrors}
				/>
				<InstallFromSourceCard
					value={pluginSource}
					onChange={setPluginSource}
					onInstall={installPluginSource}
					busy={action === "install:plugin"}
				/>
			</div>
		</div>
	);
}
