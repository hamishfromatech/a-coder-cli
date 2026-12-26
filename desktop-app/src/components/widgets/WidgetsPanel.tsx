import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
	platformCreateWidget,
	platformDeleteWidget,
	platformGetWidget,
	platformWidgets,
	platformWorkspaces,
	type PlatformWidgetDetail,
	type PlatformWidgetSummary,
} from "../../lib/platform-server.ts";
import { HtmlWidgetFrame } from "../../widgets";

/** Right-sidebar panel for listing, creating, viewing and deleting HTML widgets. */
export function WidgetsPanel() {
	const [widgets, setWidgets] = useState<readonly PlatformWidgetSummary[]>([]);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [detail, setDetail] = useState<PlatformWidgetDetail | null>(null);
	const [version, setVersion] = useState<number | undefined>(undefined);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [html, setHtml] = useState("<!doctype html>\n<button id=\"count\">Click me</button>");
	const [workspaces, setWorkspaces] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
	const [workspace, setWorkspace] = useState("");

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const list = await platformWidgets();
			setWidgets(list);
			if (selectedId !== null && !list.some((widget) => widget.id === selectedId)) {
				setSelectedId(null);
				setDetail(null);
			}
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : String(loadError));
		} finally {
			setLoading(false);
		}
	}, [selectedId]);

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

	useEffect(() => {
		if (selectedId === null) {
			setDetail(null);
			return;
		}
		let cancelled = false;
		void platformGetWidget(selectedId, version)
			.then((loaded) => {
				if (!cancelled) setDetail(loaded);
			})
			.catch((loadError: unknown) => {
				if (!cancelled) setError(loadError instanceof Error ? loadError.message : String(loadError));
			});
		return () => {
			cancelled = true;
		};
	}, [selectedId, version]);

	const create = async () => {
		if (workspace === "" || name.trim() === "" || html.trim() === "") return;
		setError(null);
		try {
			const created = await platformCreateWidget({ workspace, name: name.trim(), html });
			setCreating(false);
			setName("");
			setSelectedId(created.widget.id);
			setVersion(undefined);
			await refresh();
		} catch (createError) {
			setError(createError instanceof Error ? createError.message : String(createError));
		}
	};

	const remove = async (id: string) => {
		try {
			await platformDeleteWidget(id);
			if (selectedId === id) {
				setSelectedId(null);
				setDetail(null);
				setVersion(undefined);
			}
			await refresh();
		} catch (removeError) {
			setError(removeError instanceof Error ? removeError.message : String(removeError));
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-widgets-panel>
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
			{error !== null && <div className="shrink-0 border-b border-pi-border px-3 py-2 text-2xs text-pi-error">{error}</div>}
			{creating && (
				<div className="shrink-0 space-y-2 border-b border-pi-border p-3">
					<select
						aria-label="Widget workspace"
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
						aria-label="Widget name"
						placeholder="Widget name"
						value={name}
						onChange={(event) => setName(event.target.value)}
						className="w-full rounded border border-pi-border bg-pi-surface px-2 py-1 text-xs text-pi-text"
					/>
					<textarea
						aria-label="Widget HTML"
						value={html}
						onChange={(event) => setHtml(event.target.value)}
						rows={6}
						className="w-full resize-y rounded border border-pi-border bg-pi-surface p-2 font-mono text-2xs text-pi-text"
					/>
					<button
						type="button"
						onClick={() => void create()}
						disabled={workspace === "" || name.trim() === ""}
						className="rounded bg-pi-accent px-2 py-1 text-xs text-pi-accent-foreground disabled:opacity-50"
					>
						Create widget
					</button>
				</div>
			)}
			<div className="min-h-0 flex-1 overflow-y-auto">
				{widgets.length === 0 ? (
					<div className="p-5 text-xs leading-relaxed text-pi-text-muted">No widgets yet. Agents and extensions create widgets as things.</div>
				) : (
					<ul className="divide-y divide-pi-border">
						{widgets.map((widget) => (
							<li key={widget.id} className="flex items-center gap-2 px-3 py-2 transition-colors hover:bg-pi-surface-raised/50">
								<button
									type="button"
									onClick={() => {
										setSelectedId(widget.id);
										setVersion(undefined);
										setDetail(null);
									}}
									className={`min-w-0 flex-1 truncate text-left text-xs ${
										selectedId === widget.id ? "text-pi-text font-medium" : "text-pi-text-muted hover:text-pi-text"
									}`}
								>
									{widget.name} <span className="text-pi-text-faint">v{widget.currentVersion}</span>
								</button>
								<button
									type="button"
									aria-label={`Delete ${widget.name}`}
									onClick={() => void remove(widget.id)}
									className="text-pi-text-faint hover:text-pi-error"
								>
									<Trash2 className="h-3 w-3" />
								</button>
							</li>
						))}
					</ul>
				)}
			</div>
			{selectedId !== null && (
				<div className="flex min-h-0 flex-[2] flex-col border-t border-pi-border">
					<div className="flex shrink-0 items-center justify-between gap-2 border-b border-pi-border px-3 py-1.5">
						<span className="min-w-0 truncate text-xs text-pi-text">{detail?.widget.name ?? selectedId}</span>
						<select
							aria-label="Widget version"
							value={version ?? detail?.widget.currentVersion ?? 1}
							onChange={(event) => setVersion(Number(event.target.value))}
							className="rounded border border-pi-border bg-pi-surface px-1 py-0.5 text-2xs text-pi-text-muted"
						>
							{(detail?.versions ?? []).map((item) => (
								<option key={item.version} value={item.version}>
									v{item.version}
								</option>
							))}
						</select>
					</div>
					<div className="min-h-0 flex-1 overflow-auto">
						<HtmlWidgetFrame
							widgetId={selectedId}
							version={version}
							className="h-full min-h-[200px]"
							onError={(report) => setError(`v${report.version}: ${report.text}`)}
						/>
					</div>
				</div>
			)}
		</div>
	);
}
