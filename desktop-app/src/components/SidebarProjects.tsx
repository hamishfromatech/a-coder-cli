import { Folder, FolderPlus, Loader2, X } from "lucide-react";
import { useWorkspaceStore } from "../stores/workspace-store";
import { useSwitchStore } from "../stores/switch-store";
import { triggerHaptic } from "../lib/haptics";

/** Inline recent-projects list for the left sidebar — flat rows that read as
 *  part of the map, not a bordered table. Current project takes the raised
 *  hairline and accent folder; remove appears on hover. */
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
		<div className="flex flex-col gap-px">
			{recentProjects.length === 0 ? (
				<button
					onClick={() => {
						triggerHaptic("selection");
						onAdd();
					}}
					className="flex w-full items-center gap-2 rounded-pi-md px-2 py-2 text-left text-xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<FolderPlus className="h-3.5 w-3.5 shrink-0" />
					Add folder…
				</button>
			) : (
				<>
					<div className="flex max-h-56 flex-col gap-px overflow-y-auto overflow-x-hidden pr-0.5">
						{recentProjects.slice(0, 8).map((path) => {
							const isActive = path === current;
							const opening = pending?.kind === "project" && pending.path === path;
							const name = displayName(path);
							return (
								<div
									key={path}
									aria-busy={opening}
									className={`group/proj relative flex items-center gap-1 rounded-pi-md pr-1 transition-hover ${
										isActive
											? "bg-pi-surface-raised shadow-[inset_0_0_0_1px_var(--pi-border)]"
											: "hover:bg-pi-surface-raised/70"
									} ${pending && !opening ? "opacity-60" : ""}`}
								>
									<button
										type="button"
										disabled={Boolean(pending)}
										title={path}
										onClick={() => {
											triggerHaptic("selection");
											onSelect(path);
										}}
										className="flex min-w-0 flex-1 items-center gap-2 rounded-pi-md px-2 py-1.5 text-left focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default"
									>
										{opening ? (
											<Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-pi-accent" />
										) : (
											<Folder
												className={`h-3.5 w-3.5 shrink-0 ${
													isActive ? "text-pi-accent" : "text-pi-text-faint"
												}`}
											/>
										)}
										<span
											className={`min-w-0 flex-1 truncate text-xs ${
												isActive ? "font-medium text-pi-text" : "text-pi-text-secondary"
											}`}
										>
											{opening ? "Opening…" : name}
										</span>
									</button>
									<button
										type="button"
										disabled={Boolean(pending)}
										title="Remove from recent"
										onClick={(e) => {
											e.stopPropagation();
											removeRecent(path);
										}}
										className="flex h-5 w-5 shrink-0 items-center justify-center rounded-pi-sm text-pi-text-faint opacity-0 transition-hover hover:bg-pi-surface hover:text-pi-error focus-visible:opacity-100 group-hover/proj:opacity-100 disabled:cursor-default"
										aria-label={`Remove ${name} from recent`}
									>
										<X className="h-3 w-3" />
									</button>
								</div>
							);
						})}
					</div>
					<button
						type="button"
						onClick={() => {
							triggerHaptic("selection");
							onAdd();
						}}
						className="mt-0.5 flex w-full items-center gap-2 rounded-pi-md px-2 py-1.5 text-left text-2xs text-pi-text-faint transition-hover hover:bg-pi-surface-raised/60 hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
					>
						<FolderPlus className="h-3.5 w-3.5 shrink-0" />
						Add folder…
					</button>
				</>
			)}
		</div>
	);
}
