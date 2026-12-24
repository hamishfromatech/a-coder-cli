import { useMemo } from "react";
import changelogRaw from "../CHANGELOG.md?raw";
import { PageShell } from "./ui/PageShell";

export interface ChangelogPageProps {
	onClose: () => void;
}

interface ReleaseSection {
	version: string;
	date?: string;
	groups: { heading: string; items: string[] }[];
}

const GROUP_HEADINGS = new Set([
	"added",
	"new features",
	"changed",
	"fixed",
	"removed",
	"deprecated",
	"security",
	"performance",
]);

function parseChangelog(raw: string): ReleaseSection[] {
	const releases: ReleaseSection[] = [];
	let current: ReleaseSection | null = null;
	let group: { heading: string; items: string[] } | null = null;

	for (const rawLine of raw.split("\n")) {
		const line = rawLine.trimEnd();
		const releaseMatch = line.match(/^##\s+\[([^\]]+)\](?:\s*-\s*(.+))?$/);
		if (releaseMatch) {
			current = { version: releaseMatch[1], date: releaseMatch[2]?.trim(), groups: [] };
			releases.push(current);
			group = null;
			continue;
		}
		if (!current) continue;
		const groupMatch = line.match(/^###\s+(.+)$/);
		if (groupMatch) {
			const heading = groupMatch[1].trim();
			if (GROUP_HEADINGS.has(heading.toLowerCase())) {
				group = { heading, items: [] };
				current.groups.push(group);
			} else {
				group = null;
			}
			continue;
		}
		if (group && line.startsWith("- ")) {
			group.items.push(line.slice(2).trim());
		}
	}
	return releases;
}

const GROUP_TONE: Record<string, string> = {
	Added: "text-pi-success",
	"New Features": "text-pi-success",
	Fixed: "text-pi-accent",
	Changed: "text-pi-text-secondary",
	Removed: "text-pi-error",
	Deprecated: "text-pi-warning",
	Security: "text-pi-warning",
	Performance: "text-pi-accent",
};

/** Changelog — a main-column page. Release notes shipped with each version,
 *  newest first, separated by hairlines. */
export function ChangelogPage({ onClose }: ChangelogPageProps) {
	const releases = useMemo(() => parseChangelog(changelogRaw), []);

	return (
		<PageShell
			eyebrow="Changelog"
			title="What's new"
			description="Release notes shipped with each desktop version."
			onClose={onClose}
			closeLabel="Close changelog"
			innerClassName="max-w-2xl"
			bodyClassName="px-8 py-2"
		>
			{releases.length === 0 ? (
				<p className="py-10 text-center text-xs text-pi-text-muted">No changelog entries found.</p>
			) : (
				<div>
					{releases.map((release, releaseIndex) => (
						<section
							key={release.version + (release.date ?? "")}
							className={
								releaseIndex === 0
									? "pb-6 pt-5"
									: "border-t border-pi-border py-6 last:pb-0"
							}
						>
							<div className="flex items-baseline gap-2.5">
								<h2 className="font-mono text-[13px] font-medium tracking-tight text-pi-text">
									{release.version === "Unreleased"
										? "In progress"
										: `v${release.version.replace(/^v/, "")}`}
								</h2>
								{release.date && (
									<span className="font-mono text-3xs text-pi-text-faint">{release.date}</span>
								)}
							</div>

							{release.groups.length === 0 ? (
								<p className="mt-2 text-2xs text-pi-text-muted">No notable changes.</p>
							) : (
								<div className="mt-3 space-y-4">
									{release.groups.map((group) => {
										const tone = GROUP_TONE[group.heading] ?? "text-pi-text-secondary";
										return (
											<div key={group.heading}>
												<div className="flex items-center gap-1.5">
													<span
														className={`h-1 w-1 rounded-full bg-current ${tone}`}
														aria-hidden
													/>
													<span className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
														{group.heading}
													</span>
												</div>
												<ul className="mt-1.5 space-y-1.5">
													{group.items.map((item, idx) => (
														<li
															key={idx}
															className="flex gap-2.5 text-xs leading-relaxed text-pi-text-secondary"
														>
															<span className="mt-[7px] h-px w-2 shrink-0 bg-pi-border-strong" />
															<span>{item}</span>
														</li>
													))}
												</ul>
											</div>
										);
									})}
								</div>
							)}
						</section>
					))}
				</div>
			)}
		</PageShell>
	);
}
