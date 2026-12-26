import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
	platformWorkspaces,
	type PlatformDocumentSummary,
} from "../../lib/platform-server.ts";
import { defaultDocumentClient, type DocumentClient } from "../../documents/client.ts";
import { MarkdownDocumentView } from "../../documents/MarkdownDocumentView.tsx";

/** Right-sidebar panel for collaborative markdown documents. */
export function DocumentsPanel({ client = defaultDocumentClient }: { client?: DocumentClient }) {
	const [documents, setDocuments] = useState<readonly PlatformDocumentSummary[]>([]);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [text, setText] = useState("# Untitled\n\n");
	const [workspaces, setWorkspaces] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
	const [workspace, setWorkspace] = useState("");

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const list = await client.list();
			setDocuments(list);
			if (selectedId !== null && !list.some((document) => document.id === selectedId)) {
				setSelectedId(null);
			}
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
			const created = await client.create({ workspace, name: name.trim(), text });
			setCreating(false);
			setName("");
			setText("# Untitled\n\n");
			setSelectedId(created.document.id);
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

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-documents-panel>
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
						aria-label="Document workspace"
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
						aria-label="Document name"
						placeholder="Document name"
						value={name}
						onChange={(event) => setName(event.target.value)}
						className="w-full rounded border border-pi-border bg-pi-surface px-2 py-1 text-xs text-pi-text"
					/>
					<textarea
						aria-label="Document text"
						value={text}
						onChange={(event) => setText(event.target.value)}
						rows={5}
						className="w-full resize-y rounded border border-pi-border bg-pi-surface p-2 font-mono text-2xs text-pi-text"
					/>
					<button
						type="button"
						onClick={() => void create()}
						disabled={workspace === "" || name.trim() === ""}
						className="rounded bg-pi-accent px-2 py-1 text-xs text-pi-accent-foreground disabled:opacity-50"
					>
						Create document
					</button>
				</div>
			)}
			<div className="min-h-0 flex-1 overflow-y-auto">
				{documents.length === 0 ? (
					<div className="p-5 text-xs leading-relaxed text-pi-text-muted">
						No documents yet. Agents and extensions create markdown documents as things.
					</div>
				) : (
					<ul className="divide-y divide-pi-border">
						{documents.map((document) => (
							<li key={document.id} className="flex items-center gap-2 px-3 py-2 transition-colors hover:bg-pi-surface-raised/50">
								<button
									type="button"
									onClick={() => setSelectedId(document.id)}
									className={`min-w-0 flex-1 truncate text-left text-xs ${
										selectedId === document.id
											? "font-medium text-pi-text"
											: "text-pi-text-muted hover:text-pi-text"
									}`}
								>
									{document.name} <span className="text-pi-text-faint">r{document.revision}</span>
								</button>
								<button
									type="button"
									aria-label={`Delete ${document.name}`}
									onClick={() => void remove(document.id)}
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
					<MarkdownDocumentView documentId={selectedId} client={client} className="min-h-0" />
				</div>
			)}
		</div>
	);
}
