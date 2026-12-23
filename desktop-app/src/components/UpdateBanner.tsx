/**
 * Docked update notice. Sits under the titlebar in the main column — never a
 * modal dialog. Shows the new version, inline release notes, download
 * progress, and restart once the update is ready.
 */

import { useCallback, useState } from "react";
import { Check, ChevronDown, Download, RefreshCw, X } from "lucide-react";
import { useUpdateStore } from "../stores/update-store";
import { downloadAndInstallUpdate, relaunchApp, type UpdateInfo } from "../lib/updater";
import { Button, IconButton } from "./ui/Button";
import { cn } from "../lib/cn";

export interface UpdateBannerProps {
	update: UpdateInfo;
	onDismiss: () => void;
}

export function UpdateBanner({ update, onDismiss }: UpdateBannerProps) {
	const { status, downloadedBytes, totalBytes, error, setStatus, setError, setProgress } =
		useUpdateStore();
	const [showNotes, setShowNotes] = useState(false);

	const handleDownload = useCallback(async () => {
		setStatus("downloading");
		setError(null);
		try {
			await downloadAndInstallUpdate((event) => setProgress(event));
			setStatus("ready-to-relaunch");
		} catch (e) {
			setStatus("error");
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [setProgress, setStatus, setError]);

	const handleRelaunch = useCallback(async () => {
		try {
			await relaunchApp();
		} catch (e) {
			setStatus("error");
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [setStatus, setError]);

	const progressPercent =
		totalBytes && totalBytes > 0 ? (downloadedBytes / totalBytes) * 100 : null;
	const isDownloading = status === "downloading";
	const isReady = status === "ready-to-relaunch";
	const hasError = status === "error";
	const versionLabel = `v${update.version}`;
	const currentVersionLabel = `v${update.currentVersion}`;

	return (
		<div role="status" aria-live="polite" className="shrink-0 border-b border-pi-border bg-pi-surface/90">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
				<span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-pi-md bg-pi-accent-soft text-pi-accent">
					<Download className="h-3.5 w-3.5" aria-hidden />
				</span>
				<div className="min-w-0">
					<div className="flex items-baseline gap-2 text-xs">
						<span className="font-medium text-pi-text">Update available</span>
						<span className="font-mono text-3xs text-pi-accent">{versionLabel}</span>
						<span className="font-mono text-3xs text-pi-text-faint">from {currentVersionLabel}</span>
					</div>
					{hasError ? (
						<p className="mt-0.5 truncate text-2xs text-pi-error">
							Update failed{error ? ` — ${error}` : ". Check your connection and try again."}
						</p>
					) : isReady ? (
						<p className="mt-0.5 flex items-center gap-1 text-2xs text-pi-success">
							<Check className="h-3 w-3" aria-hidden /> Downloaded. Restart to install.
						</p>
					) : isDownloading ? (
						<div className="mt-1 flex items-center gap-2">
							<span className="h-1 w-40 overflow-hidden rounded-full bg-pi-surface-raised">
								<span
									className="block h-full rounded-full bg-pi-accent transition-all duration-300"
									style={{ width: progressPercent !== null ? `${progressPercent}%` : "35%" }}
								/>
							</span>
							<span className="font-mono text-3xs pi-tabular text-pi-text-muted">
								{progressPercent !== null ? `${Math.round(progressPercent)}%` : "Downloading…"}
							</span>
						</div>
					) : (
						<p className="mt-0.5 text-2xs text-pi-text-muted">
							A new version of A-Coder is ready to install.
						</p>
					)}
				</div>

				<div className="ml-auto flex shrink-0 items-center gap-1.5">
					{update.body && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setShowNotes((value) => !value)}
							aria-expanded={showNotes}
						>
							What&apos;s new
							<ChevronDown
								className={cn("h-3 w-3 transition-smooth", showNotes && "rotate-180")}
								aria-hidden
							/>
						</Button>
					)}
					{isReady ? (
						<Button variant="primary" size="sm" icon={RefreshCw} onClick={() => void handleRelaunch()}>
							Restart to install
						</Button>
					) : hasError ? (
						<Button variant="primary" size="sm" icon={Download} onClick={() => void handleDownload()}>
							Try again
						</Button>
					) : (
						<Button
							variant="primary"
							size="sm"
							icon={Download}
							loading={isDownloading}
							onClick={() => void handleDownload()}
						>
							{isDownloading ? "Downloading…" : "Download update"}
						</Button>
					)}
					<IconButton
						variant="ghost"
						size="sm"
						icon={X}
						onClick={onDismiss}
						disabled={isDownloading}
						aria-label="Dismiss update notice"
					/>
				</div>
			</div>
			{showNotes && update.body && (
				<div className="max-h-44 overflow-y-auto border-t border-pi-border bg-pi-bg/60 px-4 py-3">
					<div className="mx-auto max-w-3xl">
						<ReleaseNotes body={update.body} />
					</div>
				</div>
			)}
		</div>
	);
}

function ReleaseNotes({ body }: { body: string }): React.ReactNode {
	const blocks = body.split("\n").map((line) => line.trimEnd());
	const nodes: React.ReactNode[] = [];
	for (let index = 0; index < blocks.length; index++) {
		const line = blocks[index]!;
		if (!line.trim()) continue;

		const heading = /^(#{1,4})\s+(.*)$/.exec(line);
		if (heading) {
			nodes.push(
				<div
					key={index}
					className="mt-2.5 font-mono text-4xs uppercase tracking-[0.14em] text-pi-text-faint first:mt-0"
				>
					{inlineNodes(heading[2]!)}
				</div>,
			);
			continue;
		}

		const bullet = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
		if (bullet) {
			nodes.push(
				<div key={index} className="flex gap-2">
					<span className="mt-[7px] h-px w-2 shrink-0 bg-pi-border-strong" />
					<span className="min-w-0 flex-1">{inlineNodes(bullet[1]!)}</span>
				</div>,
			);
			continue;
		}

		nodes.push(
			<p key={index} className="text-2xs leading-relaxed text-pi-text-secondary">
				{inlineNodes(line)}
			</p>,
		);
	}
	return <div className="flex flex-col gap-1 text-xs text-pi-text-secondary">{nodes}</div>;
}

function inlineNodes(text: string): React.ReactNode {
	const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/\S+)/g).filter(Boolean);
	return parts.map((part, index) => {
		if (part.startsWith("**") && part.endsWith("**")) {
			return (
				<span key={index} className="font-medium text-pi-text">
					{part.slice(2, -2)}
				</span>
			);
		}
		if (part.startsWith("`") && part.endsWith("`")) {
			return (
				<code key={index} className="rounded bg-pi-bg px-1 py-0.5 font-mono text-3xs text-pi-accent">
					{part.slice(1, -1)}
				</code>
			);
		}
		if (/^https?:\/\//.test(part)) {
			return (
				<a
					key={index}
					href={part}
					target="_blank"
					rel="noopener noreferrer"
					className="break-all text-pi-accent underline decoration-pi-accent/40"
				>
					{part.replace(/^https?:\/\/(?:www\.)?/, "")}
				</a>
			);
		}
		return <span key={index}>{part}</span>;
	});
}
