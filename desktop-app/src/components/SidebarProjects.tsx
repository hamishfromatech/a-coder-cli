import { Folder, FolderPlus, Loader2 } from "lucide-react";
import { useWorkspaceStore } from "../stores/workspace-store";
import { useSwitchStore } from "../stores/switch-store";
import { triggerHaptic } from "../lib/haptics";

/** Inline recent-projects list for the left sidebar — the OpenCode-style
 *  "switch workspace without a modal" surface. Mirrors ProjectPicker's recent
 *  list but rendered as a compact sidebar section. */
export function SidebarProjects({
	onSelect,
	onAdd,
}: {
	onSelect: (path: string) => void;
	onAdd: () => void;
}) {
	const current = useWorkspaceStore((s) => s.current);
	const recentProjects = useWorkspaceStore((s) => s.recentProjects);
	const removeRecent = useWorkspaceStore((s) => s.removeRecent);
	const pending = useSwitchStore((s) => s.pending);

	const displayName = (path: string) => {
		const parts = path.split(/[/\\]/).filter(Boolean);
		return parts.at(-1) ?? path;
	};

	return (
		<div>
			{recentProjects.length === 0 ? (
				<button
					onClick={() => {
						triggerHaptic("selection");
						onAdd();
					}}
					className="flex w-full items-center gap-2 border-b border-pi-border/40 py-2 pl-2 pr-1 text-left text-xs text-pi-text-muted transition-hover hover:text-pi-text focus-visible:outline-none"
				>
					<FolderPlus className="h-3.5 w-3.5 shrink-0" />
					Add folder…
				</button>
			) : (
				<>
					{recentProjects.slice(0, 6).map((path) => {
						const isActive = path === current;
						const opening = pending?.kind === "project" && pending.path === path;
						return (
							<div
								key={path}
								aria-busy={opening}
								className={`group/proj relative flex cursor-pointer items-center gap-2 border-b border-pi-border/40 py-2 pl-2 pr-1 transition-colors focus-visible:outline-none hover:bg-pi-surface/40 ${
									pending && !opening ? "opacity-60" : ""
								}`}
							>
								{isActive && (
									<span
										aria-hidden
										className="absolute inset-y-1 left-0 w-px bg-pi-accent"
									/>
								)}
								<button
									type="button"
									disabled={Boolean(pending)}
									onClick={() => {
										triggerHaptic("selection");
										onSelect(path);
									}}
									className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"

								>
									{opening ? (
										<Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-pi-accent" />
									) : (
										<Folder
											className={`h-3 w-3 shrink-0 ${
												isActive ? "text-pi-accent" : "text-pi-text-faint"
											}`}
										/>
									)}
									<span
										className={`truncate text-xs ${
											isActive ? "font-medium text-pi-text" : "text-pi-text-muted"
										}`}
									>
										{opening ? "Opening…" : displayName(path)}
									</span>
								</button>
								<button
									type="button"
									disabled={Boolean(pending)}
									onClick={(e) => {
										e.stopPropagation();
										removeRecent(path);
									}}
									className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-all hover:bg-pi-surface-overlay hover:text-pi-error group-hover/proj:opacity-100 focus-visible:opacity-100"

									aria-label="Remove from recent"
								>
									<span className="text-sm leading-none">×</span>
								</button>
							</div>
						);
					})}
					<button
						type="button"
						onClick={() => {
							triggerHaptic("selection");
							onAdd();
						}}
						className="flex w-full items-center gap-2 py-2 pl-2 pr-1 text-left text-xs text-pi-text-faint transition-hover hover:text-pi-text focus-visible:outline-none"
					>
						<FolderPlus className="h-3.5 w-3.5 shrink-0" />
						Add folder…
					</button>
				</>
			)}
		</div>
	);
}