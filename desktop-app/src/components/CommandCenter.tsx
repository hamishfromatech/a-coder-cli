/**
 * CommandCenter — centralized admin panel for A-Coder Desktop.
 *
 * Four sections:
 * - Sessions: search, pin, export, delete sessions
 * - System: gateway status, restart/update, logs viewer
 * - Usage: daily token charts, top models, top skills
 * - Maintenance: various maintenance tools
 *
 * Inspired by Hermes Desktop's command-center.
 */

import { useEffect, useMemo, useState } from 'react';
import { ESCAPE_PRIORITY, isTopEscapeLayer, pushEscapeLayer } from '../lib/escape-layers';

import { Button } from './ui/Button';
import { PageShell } from './ui/PageShell';
import {
	Activity,
	BarChart3,
	Download,
	MessageCircle,
	Search,
	Trash2,
	Wrench,
} from 'lucide-react';

type Section = 'sessions' | 'system' | 'usage' | 'maintenance';

interface CommandCenterProps {
	open: boolean;
	onClose: () => void;
	sessions?: Array<{
		id: string;
		name: string;
		lastActive: number;
		messageCount: number;
	}>;
	onOpenSession?: (id: string) => void;
	onDeleteSession?: (id: string) => Promise<void>;
	onExportSession?: (id: string) => Promise<void>;
	stats?: {
		totalSessions: number;
		totalApiCalls: number;
		totalInputTokens: number;
		totalOutputTokens: number;
		daily?: Array<{
			day: string;
			inputTokens: number;
			outputTokens: number;
		}>;
		topModels?: Array<{ model: string; tokens: number }>;
	};
	logs?: string[];
	onRestartGateway?: () => Promise<void>;
	onUpdate?: () => Promise<void>;
}

const SECTION_CONFIG: { id: Section; label: string; icon: typeof Activity }[] = [
	{ id: 'sessions', label: 'Sessions', icon: MessageCircle },
	{ id: 'system', label: 'System', icon: Activity },
	{ id: 'usage', label: 'Usage', icon: BarChart3 },
	{ id: 'maintenance', label: 'Maintenance', icon: Wrench },
];

export function CommandCenter({
	open,
	onClose,
	sessions = [],
	onOpenSession,
	onDeleteSession,
	onExportSession,
	stats,
	logs = [],
	onRestartGateway,
	onUpdate,
}: CommandCenterProps) {
	const [section, setSection] = useState<Section>('sessions');
	const [query, setQuery] = useState('');
	const [logQuery, setLogQuery] = useState('');
	const [logLevel, setLogLevel] = useState<'ALL' | 'INFO' | 'WARNING' | 'ERROR'>('ALL');

	// Filter sessions by query.
	const filteredSessions = useMemo(() => {
		if (!query.trim()) return sessions;
		const needle = query.trim().toLowerCase();
		return sessions.filter(
			(s) => s.name.toLowerCase().includes(needle) || s.id.toLowerCase().includes(needle),
		);
	}, [sessions, query]);

	// Filter logs by level and query.
	const filteredLogs = useMemo(() => {
		let result = logs;
		if (logLevel !== 'ALL') {
			result = result.filter((line) => line.toUpperCase().includes(logLevel));
		}
		if (logQuery.trim()) {
			const needle = logQuery.trim().toLowerCase();
			result = result.filter((line) => line.toLowerCase().includes(needle));
		}
		return result;
	}, [logs, logLevel, logQuery]);

	// Format timestamp.
	const formatTimestamp = (ts: number) => {
		const date = new Date(ts);
		return date.toLocaleString();
	};

	// Compact number formatter.
	const compactNumber = (n: number) => {
		if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
		if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
		return String(n);
	};

	// Max tokens for chart.
	const maxDailyTokens = useMemo(() => {
		if (!stats?.daily?.length) return 1;
		return stats.daily.reduce(
			(acc, d) => Math.max(acc, d.inputTokens + d.outputTokens),
			1,
		);
	}, [stats?.daily]);

	// Esc closes the command center — overlay priority, below palette/approval.
	useEffect(() => {
		const unregister = pushEscapeLayer(ESCAPE_PRIORITY.picker);
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || !isTopEscapeLayer(ESCAPE_PRIORITY.picker)) return;
			if (event.key === 'Escape') {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => {
			unregister();
			window.removeEventListener('keydown', onKey);
		};
	}, [onClose]);

	if (!open) return null;

	return (
		<PageShell
			eyebrow="Workspace"
			title="Command center"
			description="Sessions, gateway health, token usage, and maintenance."
			onClose={onClose}
			closeLabel="Close command center"
			scroll={false}
			bodyClassName="p-0"
			innerClassName="max-w-none"
		>
			<div className="flex min-h-0 flex-1">
				{/* Section index */}
				<aside className="w-52 shrink-0 border-r border-pi-border px-3 py-5">
					<div className="px-2 pb-1.5 font-mono text-4xs uppercase tracking-[0.18em] text-pi-text-faint">
						Sections
					</div>
					<nav className="flex flex-col gap-0.5" aria-label="Command center sections">
						{SECTION_CONFIG.map(({ id, label, icon: Icon }) => {
							const active = section === id;
							return (
								<button
									key={id}
									type="button"
									aria-current={active ? "page" : undefined}
									className={`relative flex items-center gap-2 rounded-pi-md px-2 py-1.5 text-left text-xs hover-paint focus-visible:shadow-focus focus-visible:outline-none ${
										active
											? "bg-pi-surface-raised text-pi-text"
											: "text-pi-text-muted hover:text-pi-text"
									}`}
									onClick={() => setSection(id)}
								>
									{active && (
										<span className="absolute inset-y-1.5 left-0 w-px bg-pi-accent" aria-hidden />
									)}
									<Icon
										className={`size-3.5 shrink-0 ${active ? "text-pi-accent" : ""}`}
									/>
									{label}
								</button>
							);
						})}
					</nav>
				</aside>

				{/* Main content */}
				<div className="min-w-0 flex-1 overflow-auto px-8 py-6">
					{section === 'sessions' && (
						<SessionsSection
							sessions={filteredSessions}
							query={query}
							onQueryChange={setQuery}
							onOpen={onOpenSession}
							onDelete={onDeleteSession}
							onExport={onExportSession}
							formatTimestamp={formatTimestamp}
						/>
					)}

					{section === 'system' && (
						<SystemSection
							logs={filteredLogs}
							logQuery={logQuery}
							logLevel={logLevel}
							onLogQueryChange={setLogQuery}
							onLogLevelChange={setLogLevel}
							onRestart={onRestartGateway}
							onUpdate={onUpdate}
						/>
					)}

					{section === 'usage' && stats && (
						<UsageSection
							stats={stats}
							maxDailyTokens={maxDailyTokens}
							compactNumber={compactNumber}
						/>
					)}

					{section === 'usage' && !stats && (
						<div className="flex h-full items-center justify-center text-2xs text-pi-text-faint">
							No usage recorded yet.
						</div>
					)}

					{section === 'maintenance' && <MaintenanceSection />}
				</div>
			</div>

			{/* Footer */}
			<div className="flex shrink-0 items-center justify-between border-t border-pi-border px-8 py-2.5 font-mono text-3xs text-pi-text-faint">
				<span className="flex items-center gap-1.5">
					<kbd className="rounded-pi-sm border border-pi-border px-1">⌘K</kbd> palette
				</span>
				<span className="flex items-center gap-1.5">
					<kbd className="rounded-pi-sm border border-pi-border px-1">esc</kbd> close
				</span>
			</div>
		</PageShell>
	);
}

// ---------------------------------------------------------------------------
// Section components
// ---------------------------------------------------------------------------

interface SessionsSectionProps {
	sessions: CommandCenterProps['sessions'];
	query: string;
	onQueryChange: (q: string) => void;
	onOpen?: (id: string) => void;
	onDelete?: (id: string) => Promise<void>;
	onExport?: (id: string) => Promise<void>;
	formatTimestamp: (ts: number) => string;
}

function SessionsSection({
	sessions,
	query,
	onQueryChange,
	onOpen,
	onDelete,
	onExport,
	formatTimestamp,
}: SessionsSectionProps) {
	return (
		<div className="flex h-full flex-col gap-3">
			{/* Search */}
			<label className="flex items-center gap-2 border-b border-pi-border pb-1.5 transition-colors focus-within:border-pi-text-muted">
				<Search className="size-3.5 shrink-0 text-pi-text-faint" aria-hidden />
				<input
					className="h-6 flex-1 bg-transparent text-xs text-pi-text outline-none placeholder:text-pi-text-faint"
					onChange={(e) => onQueryChange(e.target.value)}
					placeholder="Search sessions…"
					value={query}
				/>
			</label>

			{/* List */}
			<div className="min-h-0 flex-1 overflow-auto">
				{(sessions?.length ?? 0) === 0 ? (
					<div className="flex h-32 items-center justify-center text-2xs text-pi-text-faint">
						{query ? 'No sessions found' : 'No sessions yet'}
					</div>
				) : (
					<ul className="divide-y divide-pi-border">
						{sessions?.map((session) => (
							<li
								key={session.id}
								className="group flex items-center gap-3 py-2 hover-paint"
							>
								<button
									type="button"
									className="min-w-0 flex-1 text-left focus-visible:shadow-focus focus-visible:outline-none"
									onClick={() => onOpen?.(session.id)}
								>
									<div className="truncate text-xs font-medium text-pi-text">
										{session.name || 'Untitled session'}
									</div>
									<div className="mt-0.5 truncate font-mono text-3xs text-pi-text-faint">
										{formatTimestamp(session.lastActive)} · {session.messageCount} messages
									</div>
								</button>
								<div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
									<Button
										size="icon-sm"
										variant="ghost"
										icon={Download}
										aria-label={`Export ${session.name || 'session'}`}
										onClick={() => onExport?.(session.id)}
									/>
									<Button
										size="icon-sm"
										variant="ghost"
										icon={Trash2}
										aria-label={`Delete ${session.name || 'session'}`}
										onClick={() => onDelete?.(session.id)}
									/>
								</div>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}

interface SystemSectionProps {
	logs: string[];
	logQuery: string;
	logLevel: 'ALL' | 'INFO' | 'WARNING' | 'ERROR';
	onLogQueryChange: (q: string) => void;
	onLogLevelChange: (level: 'ALL' | 'INFO' | 'WARNING' | 'ERROR') => void;
	onRestart?: () => Promise<void>;
	onUpdate?: () => Promise<void>;
}

function SystemSection({
	logs,
	logQuery,
	logLevel,
	onLogQueryChange,
	onLogLevelChange,
	onRestart,
	onUpdate,
}: SystemSectionProps) {
	return (
		<div className="flex h-full flex-col gap-4">
			{/* Actions */}
			{(onRestart || onUpdate) && (
				<div className="flex items-center gap-1.5">
					{onRestart && (
						<Button size="sm" variant="secondary" onClick={onRestart}>
							Restart gateway
						</Button>
					)}
					{onUpdate && (
						<Button size="sm" variant="primary" onClick={onUpdate}>
							Check for updates
						</Button>
					)}
				</div>
			)}

			{/* Logs */}
			<div className="flex min-h-0 flex-1 flex-col gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<span className="pi-eyebrow mr-auto text-pi-text-faint">Recent logs</span>
					<select
						className="h-6 rounded-pi-sm bg-pi-surface-raised px-1.5 font-mono text-3xs text-pi-text-muted shadow-ring focus:shadow-focus focus:outline-none"
						onChange={(e) => onLogLevelChange(e.target.value as typeof logLevel)}
						value={logLevel}
						aria-label="Log level"
					>
						<option value="ALL">all</option>
						<option value="INFO">info</option>
						<option value="WARNING">warning</option>
						<option value="ERROR">error</option>
					</select>
					<input
						className="h-6 w-40 rounded-pi-sm bg-pi-surface-raised px-2 font-mono text-3xs text-pi-text-muted shadow-ring transition-smooth outline-none placeholder:text-pi-text-faint focus:shadow-focus"
						onChange={(e) => onLogQueryChange(e.target.value)}
						placeholder="Filter logs…"
						value={logQuery}
						aria-label="Filter logs"
					/>
				</div>
				<div className="min-h-0 flex-1 overflow-auto rounded-pi-lg bg-pi-bg p-3 font-mono text-3xs leading-relaxed text-pi-text-muted shadow-ring">
					{logs.length === 0 ? (
						<div className="flex h-20 items-center justify-center text-pi-text-faint">No logs</div>
					) : (
						logs.slice(0, 200).map((line, i) => (
							<div key={i} className="whitespace-pre-wrap">
								{line}
							</div>
						))
					)}
				</div>
			</div>
		</div>
	);
}

interface UsageSectionProps {
	stats: NonNullable<CommandCenterProps['stats']>;
	maxDailyTokens: number;
	compactNumber: (n: number) => string;
}

function UsageSection({ stats, maxDailyTokens, compactNumber }: UsageSectionProps) {
	return (
		<div className="flex h-full flex-col gap-6 overflow-auto">
			{/* Totals */}
			<div className="grid grid-cols-3 gap-6">
				<StatCard label="Sessions" value={compactNumber(stats.totalSessions)} />
				<StatCard label="API calls" value={compactNumber(stats.totalApiCalls)} />
				<StatCard
					label="Tokens in / out"
					value={`${compactNumber(stats.totalInputTokens)} / ${compactNumber(stats.totalOutputTokens)}`}
				/>
			</div>

			{/* Daily chart */}
			{stats.daily && stats.daily.length > 0 && (
				<section>
					<div className="flex items-center justify-between gap-2 pb-2">
						<span className="pi-eyebrow text-pi-text-faint">Daily tokens</span>
						<span className="flex items-center gap-3 font-mono text-4xs text-pi-text-faint">
							<span className="flex items-center gap-1">
								<span className="h-1.5 w-1.5 rounded-full bg-pi-accent/70" /> input
							</span>
							<span className="flex items-center gap-1">
								<span className="h-1.5 w-1.5 rounded-full bg-pi-success/70" /> output
							</span>
						</span>
					</div>
					<div className="flex h-24 items-end gap-px border-b border-pi-border pb-1">
						{stats.daily.map((day) => {
							const inputH = Math.round(((day.inputTokens / maxDailyTokens) * 100) * 0.8);
							const outputH = Math.round(((day.outputTokens / maxDailyTokens) * 100) * 0.8);
							return (
								<div
									key={day.day}
									className="relative flex h-full min-w-0 flex-1 flex-col justify-end"
									title={`${day.day}: ${compactNumber(day.inputTokens)} in / ${compactNumber(day.outputTokens)} out`}
								>
									<div
										className="w-full bg-pi-accent/60"
										style={{ height: Math.max(inputH, day.inputTokens > 0 ? 2 : 0) }}
									/>
									<div
										className="w-full bg-pi-success/60"
										style={{ height: Math.max(outputH, day.outputTokens > 0 ? 2 : 0) }}
									/>
								</div>
							);
						})}
					</div>
					<div className="mt-1 flex justify-between font-mono text-4xs text-pi-text-faint">
						<span>{stats.daily[0]?.day}</span>
						<span>{stats.daily[stats.daily.length - 1]?.day}</span>
					</div>
				</section>
			)}

			{/* Top models */}
			{stats.topModels && stats.topModels.length > 0 && (
				<section>
					<div className="pi-eyebrow pb-2 text-pi-text-faint">Top models</div>
					<ul className="divide-y divide-pi-border">
						{stats.topModels.slice(0, 6).map((m) => (
							<li
								key={m.model}
								className="flex items-center justify-between gap-3 py-1.5 text-2xs"
							>
								<span className="truncate font-mono text-pi-text">{m.model}</span>
								<span className="shrink-0 font-mono pi-tabular text-3xs text-pi-text-muted">
									{compactNumber(m.tokens)}
								</span>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

function StatCard({ label, value }: { label: string; value: string }) {
	return (
		<div className="min-w-0 border-t border-pi-border pt-2">
			<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
				{label}
			</div>
			<div className="mt-1 truncate font-mono text-[17px] font-medium leading-tight pi-tabular text-pi-text">
				{value}
			</div>
		</div>
	);
}

function MaintenanceSection() {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
			<Wrench className="size-4 text-pi-text-faint" aria-hidden />
			<p className="text-xs text-pi-text-muted">Maintenance tools coming soon</p>
			<p className="max-w-xs text-2xs leading-relaxed text-pi-text-faint">
				Cache clearing, log rotation, and session cleanup will live here.
			</p>
		</div>
	);
}
