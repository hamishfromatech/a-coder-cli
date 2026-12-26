import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { platformWorkspaces, type PlatformCanvasSummary } from "../../lib/platform-server.ts";
import { defaultCanvasClient, type CanvasClient } from "../../documents/client.ts";
import { CanvasBoard } from "../../documents/CanvasBoard.tsx";
import { useUiStore } from "../../stores/ui-store";

/** Right-sidebar panel for canvas boards. */
export function CanvasesPanel({ client = defaultCanvasClient }: { client?: CanvasClient }) {
	const [canvases, setCanvases] = useState<readonly PlatformCanvasSummary[]>([]);
	const selectedId = useUiStore((state) => state.selectedCanvasId);
	const setSelectedId = useUiStore((state) => state.setSelectedCanvasId);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [workspaces, setWorkspaces] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
	const [workspace, setWorkspace] = useState("");

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const list = await client.list();
			setCanvases(list);
			if (selectedId !== null && !list.some((canvas) => canvas.id === selectedId)) setSelectedId(null);
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : String(loadError));
		} finally {
			setLoading(false);
		}
	}, [client, selectedId]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	useEffect(() => {
		if (!creating || workspaces.length > 0) return;
		void platformWorkspaces()
			.then((rows) => {
				setWorkspaces(rows.map(({ id, name: workspaceName }) => ({ id, name: workspaceName })));
				if (rows[0] !== undefined) setWorkspace((current) => current || rows[0]!.id);
			})
			.catch(() => undefined);
	}, [creating, workspaces.length]);

	const create = async () => {
		if (workspace === "" || name.trim() === "") return;
		setError(null);
		try {
			const created = await client.create({ workspace, name: name.trim(), state: { elements: [] } });
			setCreating(false);
			setName("");
			setSelectedId(created.canvas.id);
			await refresh();
		} catch (createError) {
			setError(createError instanceof Error ? createError.message : String(createError));
		}
	};

	const remove = async (id: string) => {
		try {
			await client.remove(id);
			if (selectedId === id) setSelectedId(null);
			await refresh();
		} catch (removeError) {
			setError(removeError instanceof Error ? removeError.message : String(removeError));
		}
	};

	if (selectedId !== null) {
		return (
			<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-canvases-panel>
				<CanvasBoard
					canvasId={selectedId}
					client={client}
					className="flex min-h-0 flex-1 flex-col"
					boards={canvases}
					onBack={() => {
						setSelectedId(null);
						void refresh();
					}}
					onSelectBoard={setSelectedId}
					onCreateBoard={() => {
						setSelectedId(null);
						setCreating(true);
					}}
					onDeleteBoard={(id) => void remove(id)}
				/>
			</div>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-canvases-panel>
			<div className="flex shrink-0 items-center gap-2 border-b border-pi-border bg-pi-surface px-3 py-2">
				<button
					type="button"
					onClick={() => setCreating((value) => !value)}
					className="inline-flex h-7 items-center gap-1.5 rounded-md bg-pi-surface-raised px-2.5 text-2xs font-medium text-pi-text-secondary shadow-ring transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<Plus className="h-3.5 w-3.5" /> New
				</button>
				<button
					type="button"
					onClick={() => void refresh()}
					className="inline-flex h-7 items-center gap-1.5 rounded-md bg-pi-surface-raised px-2.5 text-2xs font-medium text-pi-text-secondary shadow-ring transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh
				</button>
			</div>
			{error !== null && (
				<div className="shrink-0 border-b border-pi-border px-3 py-1.5 text-2xs text-pi-error">{error}</div>
			)}
			{creating && (
				<div className="shrink-0 space-y-2 border-b border-pi-border p-3">
					<select
						aria-label="Canvas workspace"
						value={workspace}
						onChange={(event) => setWorkspace(event.target.value)}
						className="w-full rounded border border-pi-border bg-pi-surface px-2 py-1 text-xs text-pi-text"
					>
						{workspaces.length === 0 && <option value="">No workspace</option>}
						{workspaces.map((entry) => (
							<option key={entry.id} value={entry.id}>
								{entry.name}
							</option>
						))}
					</select>
					<input
						aria-label="Canvas name"
						placeholder="Canvas name"
						value={name}
						onChange={(event) => setName(event.target.value)}
						className="w-full rounded border border-pi-border bg-pi-surface px-2 py-1 text-xs text-pi-text"
					/>
					<button
						type="button"
						onClick={() => void create()}
						disabled={workspace === "" || name.trim() === ""}
						className="rounded bg-pi-accent px-2 py-1 text-xs text-pi-accent-foreground disabled:opacity-50"
					>
						Create canvas
					</button>
				</div>
			)}
			<div className="min-h-0 flex-1 overflow-y-auto">
				{canvases.length === 0 ? (
					<div className="p-5 text-xs leading-relaxed text-pi-text-muted">
						No canvases yet. Agents and extensions create canvas boards as things.
					</div>
				) : (
					<ul className="divide-y divide-pi-border">
						{canvases.map((canvas) => (
							<li key={canvas.id} className="flex items-center gap-2 px-3 py-2 transition-colors hover:bg-pi-surface-raised/50">
								<button
									type="button"
									onClick={() => setSelectedId(canvas.id)}
									className={`min-w-0 flex-1 truncate text-left text-xs ${
										selectedId === canvas.id
											? "font-medium text-pi-text"
											: "text-pi-text-muted hover:text-pi-text"
									}`}
								>
									{canvas.name} <span className="text-pi-text-faint">r{canvas.revision}</span>
								</button>
								<button
									type="button"
									aria-label={`Delete ${canvas.name}`}
									onClick={() => void remove(canvas.id)}
									className="text-pi-text-faint hover:text-pi-error"
								>
									<Trash2 className="h-3 w-3" />
								</button>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
