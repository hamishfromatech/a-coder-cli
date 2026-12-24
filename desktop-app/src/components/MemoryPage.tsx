import { useEffect, useRef, useState } from "react";
import { Check, Save } from "lucide-react";
import * as rpc from "../lib/rpc";
import { triggerHaptic } from "../lib/haptics";
import { Button } from "./ui/Button";
import { PageShell } from "./ui/PageShell";

export interface MemoryPageProps {
	onClose: () => void;
}

/** Memory — a main-column page, not a dialog. Markdown notes shared across
 *  every workspace, stored in ~/.a-coder/cli/MEMORY.md. */
export function MemoryPage({ onClose }: MemoryPageProps) {
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const [content, setContent] = useState("");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		rpc
			.getMemory()
			.then((res) => {
				if (!cancelled) setContent(res.content);
			})
			.catch((e) => {
				if (!cancelled) setError(e instanceof Error ? e.message : String(e));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const handleSave = async () => {
		setSaving(true);
		setError(null);
		try {
			await rpc.setMemory({ content });
			setSaved(true);
			triggerHaptic("crisp");
			setTimeout(() => setSaved(false), 1400);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSaving(false);
		}
	};

	return (
		<PageShell
			eyebrow="Workspace / memory"
			title="What the agent remembers"
			description="Persistent Markdown notes shared across every workspace."
			onClose={onClose}
			closeLabel="Close memory"
			actions={
				<Button
					variant="primary"
					size="sm"
					icon={saving ? undefined : saved ? Check : Save}
					loading={saving}
					onClick={() => void handleSave()}
					disabled={saving || loading}
				>
					{saving ? "Saving…" : saved ? "Saved" : "Save memory"}
				</Button>
			}
			bodyClassName="flex min-h-0 flex-1 flex-col px-8 py-5"
			innerClassName="min-h-0 flex-1"
		>
			{loading ? (
				<div className="flex h-64 items-center justify-center gap-2 text-xs text-pi-text-muted">
					<span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-pi-border border-t-pi-accent" />
					Loading memory…
				</div>
			) : (
				<textarea
					ref={textareaRef}
					value={content}
					onChange={(e) => setContent(e.target.value)}
					placeholder="# Memory\n\nAdd notes, preferences, or context you want available in every workspace."
					className="h-full min-h-[360px] w-full flex-1 resize-none rounded-pi-lg bg-pi-bg px-3.5 py-3 font-mono text-[13px] leading-relaxed text-pi-text shadow-ring transition-smooth placeholder:text-pi-text-faint focus:shadow-focus focus:outline-none"
					spellCheck={false}
				/>
			)}
			<div className="mt-3 min-h-4 text-2xs">
				{error ? (
					<span className="text-pi-error">{error}</span>
				) : saved ? (
					<span className="flex items-center gap-1 text-pi-success">
						<Check className="h-3.5 w-3.5" />
						Saved
					</span>
				) : (
					<span className="font-mono text-3xs text-pi-text-faint">
						Stored in ~/.a-coder/cli/MEMORY.md
					</span>
				)}
			</div>
		</PageShell>
	);
}
