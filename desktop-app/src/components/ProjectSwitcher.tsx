import { open } from "@tauri-apps/plugin-dialog";
import { Check, Folder, FolderOpen, Loader2, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useModalA11y } from "../hooks/useModalA11y";
import { useWorkspaceStore } from "../stores/workspace-store";
import { useSwitchStore } from "../stores/switch-store";
import { triggerHaptic } from "../lib/haptics";

export interface ProjectSwitcherProps {
	onClose: () => void;
	onSelect: (path: string) => void;
}

const PANEL_WIDTH = 304;
const FALLBACK_INSET = 40;

/**
 * The working-directory switcher as a popover, not a modal: it anchors to the
 * bottom-left project card when that card is on screen (and falls back to the
 * bottom-left corner when opened from the palette or Home). Search narrows the
 * recents; arrows move, Enter switches, Esc closes.
 */
export function ProjectSwitcher({ onClose, onSelect }: ProjectSwitcherProps) {
	const panelRef = useRef<HTMLDivElement>(null);
	useModalA11y(panelRef, true, onClose);
	const { current, recentProjects, clearRecent, removeRecent } = useWorkspaceStore();
	const pending = useSwitchStore((s) => s.pending);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [position, setPosition] = useState<{
		left: number;
		top?: number;
		bottom?: number;
	}>({ left: 16, bottom: FALLBACK_INSET });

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

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return recentProjects;
		return recentProjects.filter((path) => path.toLowerCase().includes(needle));
	}, [recentProjects, query]);

	useEffect(() => {
		setActiveIndex(0);
	}, [query]);

	const choose = (path: string) => {
		triggerHaptic("selection");
		onSelect(path);
	};

	const handlePickFolder = async () => {
		triggerHaptic("crisp");
		try {
			const path = await open({ directory: true });
			if (typeof path === "string") onSelect(path);
		} catch (e) {
			console.error("Failed to pick folder", e);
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
			const path = filtered[activeIndex];
			if (!path || pending) return;
			event.preventDefault();
			choose(path);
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
				{recentProjects.length > 0 && (
					<label className="mb-1 flex h-8 shrink-0 items-center gap-2 rounded-pi-md border border-pi-border bg-pi-bg px-2.5 text-pi-text-faint focus-within:border-pi-border-strong">
						<Search className="h-3 w-3 shrink-0" aria-hidden />
						<input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Switch project…"
							aria-label="Filter recent projects"
							className="min-w-0 flex-1 bg-transparent text-xs text-pi-text placeholder:text-pi-text-faint focus:outline-none"
						/>
					</label>
				)}

				<div className="max-h-64 overflow-y-auto overflow-x-hidden" role="listbox" aria-label="Recent projects">
					{filtered.length === 0 ? (
						<div className="px-2.5 py-4 text-center text-2xs text-pi-text-faint">
							{query.trim() ? `No projects match "${query.trim()}".` : "No recent projects yet."}
						</div>
					) : (
						filtered.map((path, index) => {
							const isActive = path === current;
							const opening = pending?.kind === "project" && pending.path === path;
							const highlighted = index === activeIndex;
							return (
								<div
									key={path}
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
									} ${pending && !opening ? "opacity-60" : ""}`}
								>
									<button
										type="button"
										disabled={Boolean(pending)}
										onClick={() => choose(path)}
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
												{opening ? "Opening…" : displayName(path)}
											</span>
											<span
												className="block truncate font-mono text-3xs text-pi-text-faint"
												title={path}
											>
												{path}
											</span>
										</span>
										{isActive && !opening && (
											<Check className="h-3 w-3 shrink-0 text-pi-accent" aria-hidden />
										)}
									</button>
									<button
										type="button"
										disabled={Boolean(pending)}
										onClick={(event) => {
											event.stopPropagation();
											removeRecent(path);
										}}
										className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-hover hover:text-pi-error group-hover:opacity-100 focus-visible:opacity-100 disabled:cursor-default"
										aria-label={`Remove ${displayName(path)} from recent`}
										title="Remove from recent"
									>
										<X className="h-3 w-3" />
									</button>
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
						Choose folder…
					</button>
					{recentProjects.length > 1 && (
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
