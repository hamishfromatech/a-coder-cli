/**
 * Run-now dialog for routines with inputs. Manual values override the stored
 * defaults for this run only; they do not change the routine configuration.
 */

import { useState } from "react";
import { type CronJob } from "@a-coder/plugin-ui";
import { Button } from "@a-coder/plugin-ui";
import { Input } from "@a-coder/plugin-ui";
import { cronRunNow } from "./store.ts";

export function CronRunDialog({ job, onClose, onRan }: { job: CronJob; onClose: () => void; onRan?: () => void }) {
	const [values, setValues] = useState<Record<string, string>>(() =>
		Object.fromEntries((job.variables ?? []).map((variable) => [variable.name, variable.value])),
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const run = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await cronRunNow(job.id, values);
			onRan?.();
			onClose();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="rounded-pi-lg bg-pi-surface-raised/80 px-3 py-2.5 shadow-ring">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<div className="pi-eyebrow text-pi-text-faint">Run values</div>
					<div className="mt-1 truncate text-xs font-medium text-pi-text">{job.name}</div>
				</div>
				<Button variant="ghost" size="xs" onClick={onClose}>
					Cancel
				</Button>
			</div>
			<p className="mt-1.5 text-2xs leading-relaxed text-pi-text-muted">
				Override the stored defaults for this run only.
			</p>
			<div className="mt-2 space-y-2">
				{(job.variables ?? []).map((variable) => (
					<label key={variable.name} className="block space-y-1">
						<span className="font-mono text-4xs uppercase tracking-[0.14em] text-pi-text-faint">
							{variable.name}
						</span>
						<Input
							scale="sm"
							value={values[variable.name] ?? ""}
							onChange={(event) =>
								setValues((current) => ({ ...current, [variable.name]: event.target.value }))
							}
						/>
					</label>
				))}
				{error && <div className="text-2xs text-pi-error">{error}</div>}
			</div>
			<div className="mt-2.5 flex justify-end">
				<Button variant="primary" size="sm" loading={busy} onClick={() => void run()}>
					Run now
				</Button>
			</div>
		</div>
	);
}
