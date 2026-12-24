import { open } from "@tauri-apps/plugin-dialog";
import { Check, Folder, FolderOpen, Loader2, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useModalA11y } from "../hooks/useModalA11y";
import { useWorkspaceStore } from "../stores/workspace-store";
import { useSwitchStore } from "../stores/switch-store";
import { useSettingsStore } from "../stores/settings-store";
import { toast } from "../stores/toast-store";
import { triggerHaptic } from "../lib/haptics";
import { openPlatformWorkspace } from "../lib/platform-chat";
import { platformRequest, platformWorkspaces, type PlatformWorkspace } from "../lib/platform-server";

export interface ProjectSwitcherProps {
	onClose: () => void;
	onSelect: (path: string) => void;
}

const PANEL_WIDTH = 304;
const FALLBACK_INSET = 40;

type SwitcherRow = {
	readonly key: string;
	readonly value: string;
	readonly name: string;
	readonly subtitle: string;
	readonly platform?: PlatformWorkspace;
};

/**
 * The working-directory switcher as a popover, not a modal: it anchors to the
 * bottom-left project card when that card is on screen (and falls back to the
 * bottom-left corner when opened from the palette or Home). With platform chat
 * enabled it lists platform workspaces instead of local recents and creates a
 * prepared session for the chosen workspace's cwd.
 */
export function ProjectSwitcher({ onClose, onSelect }: ProjectSwitcherProps) {
	const panelRef = useRef<HTMLDivElement>(null);
	useModalA11y(panelRef, true, onClose);
	const { current, recentProjects, clearRecent, removeRecent } = useWorkspaceStore();
	const pending = useSwitchStore((s) => s.pending);
	const platformMode = useSettingsStore((s) => s.platformChat);
	const [platformList, setPlatformList] = useState<PlatformWorkspace[]>([]);
	const [openingId, setOpeningId] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [position, setPosition] = useState<{
		left: number;
		top?: number;
		bottom?: number;
	}>({ left: 16, bottom: FALLBACK_INSET });

	useEffect(() => {
		if (!platformMode) return;
		let cancelled = false;
		void platformWorkspaces()
			.then((list) => {
				if (!cancelled) setPlatformList(list);
			})
			.catch(() => {
				if (!cancelled) setPlatformList([]);
			});
		return () => {
			cancelled = true;
		};
	}, [platformMode]);

	useLayoutEffect(() => {
		const anchor = document.querySelector<HTMLElement>("[data-project-switcher]");
		if (!anchor) return;
		const rect = anchor.getBoundingClientRect();
		const left = Math.max(8, Math.min(rect.left, window.innerWidth - PANEL_WIDTH - 8));
		const spaceAbove = rect.top;
		if (spaceAbove < 300 && rect.bottom + 300 < window.innerHeight) {
			setPosition({ left, top: rect.bottom + 6 });
		} else {
			setPosition({ left, bottom: window.innerHeight - rect.top + 6 });
		}
	}, []);

	const displayName = (path: string) => {
		if (!path) return "No project selected";
		const parts = path.split(/[/\\]/).filter(Boolean);
		return parts.at(-1) ?? path;
	};

	const rows = useMemo<SwitcherRow[]>(() => {
		if (platformMode) {
			return platformList.map((workspace) => ({
				key: workspace.id,
				value: workspace.cwd || workspace.id,
				name: workspace.name,
				subtitle: workspace.cwd || workspace.kind,
				platform: workspace,
			}));
		}
		return recentProjects.map((path) => ({
			key: path,
			value: path,
			name: displayName(path),
			subtitle: path,
		}));
	}, [platformMode, platformList, recentProjects]);

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return rows;
		return rows.filter((row) => `${row.name} ${row.subtitle}`.toLowerCase().includes(needle));
	}, [rows, query]);

	useEffect(() => {
		setActiveIndex(0);
	}, [query, rows]);

	const choose = (row: SwitcherRow) => {
		triggerHaptic("selection");
		if (row.platform) {
			setOpeningId(row.platform.id);
			void openPlatformWorkspace({
				id: row.platform.id,
				name: row.platform.name,
				...(row.platform.cwd ? { cwd: row.platform.cwd } : {}),
			})
				.then(onClose)
				.catch((error: unknown) => {
					toast.error("Failed to open workspace", error instanceof Error ? error.message : String(error));
				})
				.finally(() => setOpeningId(null));
			return;
		}
		onSelect(row.value);
	};

	const handlePickFolder = async () => {
		triggerHaptic("crisp");
		try {
			const path = await open({ directory: true });
			if (typeof path !== "string") return;
			if (!platformMode) {
				onSelect(path);
				return;
			}
			const name = displayName(path);
			const created = await platformRequest<{ readonly id: string }>("POST", "/api/things/workspaces", {
				kind: "acoder.coding.project",
				name,
				private: false,
				cwd: path,
			});
			if (created.status < 200 || created.status >= 300) {
				throw new Error(`platform server answered ${created.status}`);
			}
			await openPlatformWorkspace({ id: created.body.id, name, cwd: path });
			onClose();
		} catch (e) {
			console.error("Failed to pick folder", e);
			if (platformMode) {
				toast.error("Failed to create workspace", e instanceof Error ? e.message : String(e));
			}
		}
	};

	const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			if (filtered.length === 0) return;
			setActiveIndex((index) => (index + 1) % filtered.length);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			if (filtered.length === 0) return;
			setActiveIndex((index) => (index - 1 + filtered.length) % filtered.length);
		} else if (event.key === "Enter") {
			const row = filtered[activeIndex];
			if (!row || (!platformMode && pending)) return;
			event.preventDefault();
			choose(row);
		}
	};

	const style =
		position.top !== undefined
			? { left: position.left, top: position.top }
			: { left: position.left, bottom: position.bottom };

	return (
		<>
			<button
				type="button"
				aria-label="Close project switcher"
				tabIndex={-1}
				className="fixed inset-0 z-[var(--z-overlay)] cursor-default"
				onClick={onClose}
			/>
			<div
				ref={panelRef}
				role="dialog"
				aria-label="Switch project"
				style={style}
				onKeyDown={handleKeyDown}
				className="fixed z-popover flex w-[304px] flex-col overflow-hidden rounded-pi-xl border border-pi-border bg-pi-surface-overlay p-1.5 shadow-overlay"
			>
				{rows.length > 0 && (
					<label className="mb-1 flex h-8 shrink-0 items-center gap-2 rounded-pi-md border border-pi-border bg-pi-bg px-2.5 text-pi-text-faint focus-within:border-pi-border-strong">
						<Search className="h-3 w-3 shrink-0" aria-hidden />
						<input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder={platformMode ? "Switch workspace…" : "Switch project…"}
							aria-label={platformMode ? "Filter platform workspaces" : "Filter recent projects"}
							className="min-w-0 flex-1 bg-transparent text-xs text-pi-text placeholder:text-pi-text-faint focus:outline-none"
						/>
					</label>
				)}

				<div
					className="max-h-64 overflow-y-auto overflow-x-hidden"
					role="listbox"
					aria-label={platformMode ? "Platform workspaces" : "Recent projects"}
				>
					{filtered.length === 0 ? (
						<div className="px-2.5 py-4 text-center text-2xs text-pi-text-faint">
							{query.trim()
								? `No ${platformMode ? "workspaces" : "projects"} match "${query.trim()}".`
								: platformMode
									? "No platform workspaces yet."
									: "No recent projects yet."}
						</div>
					) : (
						filtered.map((row, index) => {
							const isActive = platformMode
								? Boolean(row.platform?.cwd) && row.platform?.cwd === current
								: row.value === current;
							const opening = platformMode
								? openingId === row.platform?.id
								: pending?.kind === "project" && pending.path === row.value;
							const disabled = platformMode ? openingId !== null : Boolean(pending);
							const highlighted = index === activeIndex;
							return (
								<div
									key={row.key}
									role="option"
									aria-selected={isActive}
									aria-busy={opening}
									onMouseEnter={() => setActiveIndex(index)}
									className={`group flex items-center gap-2 rounded-pi-md px-2 py-1.5 transition-hover ${
										isActive
											? "bg-pi-accent-soft"
											: highlighted
												? "bg-pi-surface-raised"
												: ""
									} ${disabled && !opening ? "opacity-60" : ""}`}
								>
									<button
										type="button"
										disabled={disabled}
										onClick={() => choose(row)}
										className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default"
									>
										{opening ? (
											<Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-pi-accent" />
										) : (
											<Folder
												className={`h-3.5 w-3.5 shrink-0 ${
													isActive ? "text-pi-accent" : "text-pi-text-muted"
												}`}
											/>
										)}
										<span className="min-w-0 flex-1">
											<span
												className={`block truncate text-xs font-medium ${
													isActive ? "text-pi-accent" : "text-pi-text"
												}`}
											>
												{opening ? "Opening…" : row.name}
											</span>
											<span
												className="block truncate font-mono text-3xs text-pi-text-faint"
												title={row.subtitle}
											>
												{row.subtitle}
											</span>
										</span>
										{isActive && !opening && (
											<Check className="h-3 w-3 shrink-0 text-pi-accent" aria-hidden />
										)}
									</button>
									{!platformMode && (
										<button
											type="button"
											disabled={Boolean(pending)}
											onClick={(event) => {
												event.stopPropagation();
												removeRecent(row.value);
											}}
											className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-hover hover:text-pi-error group-hover:opacity-100 focus-visible:opacity-100 disabled:cursor-default"
											aria-label={`Remove ${row.name} from recent`}
											title="Remove from recent"
										>
											<X className="h-3 w-3" />
										</button>
									)}
								</div>
							);
						})
					)}
				</div>

				<div className="mt-1 flex shrink-0 items-center gap-1 border-t border-pi-border px-0.5 pt-1.5">
					<button
						type="button"
						onClick={() => void handlePickFolder()}
						disabled={Boolean(pending)}
						className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-pi-md px-2 text-left text-xs text-pi-text-secondary transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default"
					>
						<FolderOpen className="h-3.5 w-3.5 shrink-0 text-pi-accent" />
						{platformMode ? "New workspace…" : "Choose folder…"}
					</button>
					{!platformMode && recentProjects.length > 1 && (
						<button
							type="button"
							onClick={clearRecent}
							className="h-7 shrink-0 rounded-pi-md px-2 text-3xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-error focus-visible:shadow-focus focus-visible:outline-none"
						>
							Clear
						</button>
					)}
				</div>
			</div>
		</>
	);
}
