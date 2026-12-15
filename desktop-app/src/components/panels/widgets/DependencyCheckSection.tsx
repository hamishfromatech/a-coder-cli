import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../ui/Button";
import { useDepsStore, type DependencyReport, type ToolStatus } from "../../../stores/deps-store";

/**
 * Settings > General > Bundled tools.
 *
 * Recovery surface for the first-launch dependency stage: show what the app
 * carries, where each tool resolves from, and a deliberate re-check. Licence
 * text is readable here because the app bundles GPLv2 (git) and MIT (gh)
 * software and must carry their notices.
 */
export function DependencyCheckSection() {
	const report = useDepsStore((s) => s.report);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [openText, setOpenText] = useState<{ title: string; text: string } | null>(null);

	useEffect(() => {
		if (report) return;
		void invoke<DependencyReport>("dependencies_status")
			.then((next) => useDepsStore.getState().setReport(next))
			.catch(() => {
				/* the re-check button is the fallback */
			});
	}, [report]);

	const recheck = async () => {
		setBusy(true);
		setError(null);
		try {
			const next = await invoke<DependencyReport>("ensure_dependencies", { force: true });
			useDepsStore.getState().setReport(next);
		} catch (e) {
			setError(typeof e === "string" ? e : "Could not re-check the bundled tools.");
		} finally {
			setBusy(false);
		}
	};

	const showNotices = async () => {
		try {
			const text = await invoke<string>("dependencies_notices");
			setOpenText({ title: "Third-party notices", text });
		} catch (e) {
			setError(typeof e === "string" ? e : "Could not read the notices.");
		}
	};

	const showLicense = async (tool: ToolStatus) => {
		try {
			const text = await invoke<string>("dependency_license", { tool: tool.id });
			setOpenText({ title: `${tool.label} licence`, text });
		} catch (e) {
			setError(typeof e === "string" ? e : "Could not read the licence.");
		}
	};

	const tools = report?.tools ?? [];

	return (
		<div className="space-y-3">
			<div className="divide-y divide-pi-border rounded-lg bg-pi-surface-raised shadow-ring">
				{tools.length === 0 ? (
					<p className="px-4 py-3 text-[13px] text-pi-text-secondary">Checking…</p>
				) : (
					tools.map((tool) => (
						<div key={tool.id} className="flex items-start justify-between gap-3 px-4 py-3">
							<div className="min-w-0">
								<p className="text-[13px] font-medium text-pi-text">
									{tool.label}
									{tool.required ? null : (
										<span className="ml-2 text-[11px] font-normal text-pi-muted">optional</span>
									)}
								</p>
								<p className="mt-0.5 text-xs text-pi-text-secondary">
									{tool.available ? tool.blocks : `Unavailable — ${tool.blocks.toLowerCase()}`}
								</p>
							</div>
							<div className="shrink-0 text-right text-[11px] leading-5">
								<p className={tool.available ? "text-pi-success" : "text-pi-warning"}>
									{tool.available
										? tool.source === "bundled"
											? "Bundled"
											: "Your system"
										: "Missing"}
								</p>
								{tool.version ? <p className="text-pi-muted">{tool.version}</p> : null}
							</div>
						</div>
					))
				)}
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<Button variant="secondary" size="sm" loading={busy} onClick={() => void recheck()}>
					{busy ? "Re-checking…" : "Re-check dependencies"}
				</Button>
				<Button variant="text" size="inline" onClick={() => void showNotices()}>
					Third-party notices
				</Button>
				{tools
					.filter((tool) => tool.bundled)
					.map((tool) => (
						<Button
							key={tool.id}
							variant="text"
							size="inline"
							onClick={() => void showLicense(tool)}
						>
							{tool.label} licence
						</Button>
					))}
			</div>

			{error ? <p className="text-xs text-pi-error">{error}</p> : null}

			{openText ? (
				<div className="rounded-lg border border-pi-border bg-pi-bg">
					<div className="flex items-center justify-between border-b border-pi-border px-3 py-2">
						<p className="text-xs font-medium text-pi-text">{openText.title}</p>
						<Button variant="text" size="inline" onClick={() => setOpenText(null)}>
							Close
						</Button>
					</div>
					<pre className="max-h-64 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-[11px] leading-relaxed text-pi-text-secondary">
						{openText.text}
					</pre>
				</div>
			) : null}
		</div>
	);
}
