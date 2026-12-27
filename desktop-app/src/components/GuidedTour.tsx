/**
 * Guided tour: an interactive walkthrough of the app's real surfaces. Each
 * step optionally DRIVES the app (switch modes, open panels via the existing
 * events/stores), then a spotlight cutout highlights the target while a card
 * explains it. The overlay lives at the app root so it survives interface
 * switches, and its escape-layer slot closes it on Esc.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowLeft, Compass, Sparkles, X } from "lucide-react";

import { ESCAPE_PRIORITY, isTopEscapeLayer, pushEscapeLayer } from "../lib/escape-layers";
import { useTourStore } from "../stores/tour-store";
import { useUiStore } from "../stores/ui-store";
import { cn } from "../lib/cn";

/** DOM markers the spotlight resolves. Keep in sync with the components. */
export type TourTarget =
	| "tour-composer"
	| "tour-session-tabs"
	| "tour-command-palette"
	| "tour-left-rail"
	| "tour-right-sidebar"
	| "tour-capabilities"
	| "tour-settings-panel"
	| "tour-ide-rail";

interface TourStep {
	id: string;
	title: string;
	body: string;
	/** Short bullets shown under the body (max 3). */
	points?: string[];
	target?: TourTarget;
	/** Runs once on step entry; drives the app to the state being showcased. */
	drive?: () => void;
}

const STEPS: TourStep[] = [
	{
		id: "welcome",
		title: "Welcome to A-Coder",
		body: "This is your desktop home for the A-Coder agent: a chat that does real work in your projects — editing files, running commands, and managing its own longer jobs. Ninety seconds to walk the main surfaces.",
		points: [
			"Everything here drives the same engine as the CLI",
			"You can leave anytime — the tour lives in ⌘K afterwards",
		],
	},
	{
		id: "tabs",
		title: "Tabs are sessions",
		target: "tour-session-tabs",
		drive: () => {
			window.dispatchEvent(new CustomEvent("a-coder:close-overlay"));
			useUiStore.getState().setInterfaceMode("advanced");
		},
		body: "The titlebar works like a browser: every open session is a tab, click to switch, and + opens another one without replacing the current chat. Drag a tab by its label to reorder, close with X or the middle mouse button, ⇧⌘T reopens the last closed tab, and ⇧⌘[ / ⇧⌘] cycles through them.",
		points: [
			"Platform sessions stay open side by side in their own tabs",
			"The active tab carries rename and session actions",
			"Background turns show live and unread dots",
		],
	},
	{
		id: "chat",
		title: "Chat is the engine's pedal",
		target: "tour-composer",
		body: "Ask in plain language. The agent plans, edits files, runs commands and can operate the desktop or browser; you approve before it acts on anything sensitive. For a multi-step screen goal, the computer tool's task planner loop observes, plans, acts and verifies step by step.",
		points: [
			"Attach files and images with the paperclip, or dictate with the mic",
			"Type / for the command list — recipes are saved deterministic replays",
			"Keep typing while it works — messages queue",
		],
	},
	{
		id: "palette",
		title: "One shortcut to everything",
		target: "tour-command-palette",
		drive: () => window.dispatchEvent(new CustomEvent("a-coder:command-palette")),
		body: "The command palette reaches every panel and action: sessions, find, settings sections, subagents, updates.",
		points: ["⌘K opens it anywhere", "Esc closes it — you won't lose your place"],
	},
	{
		id: "rail",
		title: "Sessions and projects live on the left",
		target: "tour-left-rail",
		drive: () => window.dispatchEvent(new CustomEvent("a-coder:close-overlay")),
		body: "The rail switches the sidebar between Sessions and Projects. Click the active icon to close it; the badge shows background jobs waiting on you.",
		points: ["Sessions resume where they left off", "The session tree lives under Sessions"],
	},
	{
		id: "capabilities",
		title: "Capabilities shape A-Coder around you",
		target: "tour-capabilities",
		drive: () => window.dispatchEvent(new CustomEvent("a-coder:close-overlay")),
		body: "Capabilities is where skills, integrations (MCP servers), extensions and automation recipes live. Built-in features can be switched on or off, Claude Code plugins can be installed from folders or git, and recipes can use local chat and decision models.",
		points: [
			"Extensions includes Browser, Voice, Office, Reviews and more",
			"Recipes are saved deterministic replays; computer task is the adaptive planner loop",
			"The onboarding profile plugin installs here",
		],
	},
	{
		id: "sidebar",
		title: "Work products stack up on the right",
		target: "tour-right-sidebar",
		drive: () => showRightSidebar("files"),
		body: "The right sidebar is a drawer of panels: files, review diffs, tasks, projects, widgets, documents and canvases, plus the browser panel the agent can drive while you inspect the page live. Pin the panels you use from the ⋯ menu.",
		points: ["Artifacts the agent writes open here", "The browser panel is a real native page"],
	},
	{
		id: "collaborate",
		title: "Sketch and write together",
		target: "tour-right-sidebar",
		drive: () => showRightSidebar("canvases"),
		body: "Canvas is a shared paint-style board: you and A-Coder can draw, move, restyle and erase elements together before spending tokens building a design. Documents share exact edits and comments, and Widgets hold live little dashboards.",
		points: ["Agent canvas saves preserve your concurrent edits", "Ask A-Coder from the canvas to turn a sketch into work"],
	},
	{
		id: "cron",
		title: "Give it work while you're away",
		target: "tour-right-sidebar",
		drive: () => showRightSidebar("cron"),
		body: "Scheduled tasks run the agent on a clock — a morning triage digest, a nightly test sweep, a weekly summary. Create them here or just ask in chat.",
		points: [
			"Runs land in history with results and costs",
			"Durable runs survive restarts and can use remote environments",
			"Triaged failures surface in the inbox next door",
		],
	},
	{
		id: "activity",
		title: "One inbox for what needs you",
		target: "tour-right-sidebar",
		drive: () => showRightSidebar("activity"),
		body: "The Decisions inbox collects everything that needs a human call: approvals, completed-run digests, failed-run verdicts. Snooze, resolve, move on.",
		points: ["The rail badge counts items that need you"],
	},
	{
		id: "office",
		title: "A workplace with a floor",
		target: "tour-right-sidebar",
		drive: () => showRightSidebar("office"),
		body: "The office gives your agents presence: avatars at desks, huddle chats, and voice calls. Talk to them like coworkers; they keep their own threads.",
		points: ["Voice calls can share your screen for context"],
	},
	{
		id: "ide",
		title: "Watch the work in the IDE",
		target: "tour-ide-rail",
		drive: () => {
			window.dispatchEvent(new CustomEvent("a-coder:close-overlay"));
			useUiStore.getState().setRightSidebarOpen(false);
			useUiStore.getState().setInterfaceMode("ide");
		},
		body: "IDE mode is a focused workspace: a Monaco editor with quick open, a git-aware explorer, workspace search, and a terminal. Ask the agent in chat; its edits land in your open tabs instantly.",
		points: ["⌘P jumps to any file", "The exit arrow on the rail returns to chat"],
	},
	{
		id: "settings",
		title: "Configure without ceremony",
		target: "tour-settings-panel",
		drive: () => {
			window.dispatchEvent(new CustomEvent("a-coder:close-overlay"));
			useUiStore.getState().setRightSidebarOpen(false);
			useUiStore.getState().setInterfaceMode("advanced");
			window.dispatchEvent(new CustomEvent("a-coder:open-settings"));
		},
		body: "Providers and keys, model defaults, decision models, voice providers, MCP integrations and per-project settings live here; Capabilities next door owns skills, extensions and recipes.",
		points: ["⌘, opens Settings", "Every field is searchable"],
	},
	{
		id: "wrapup",
		title: "You're set up",
		drive: () => {
			window.dispatchEvent(new CustomEvent("a-coder:close-overlay"));
			useUiStore.getState().setRightSidebarOpen(false);
			useUiStore.getState().setInterfaceMode("advanced");
		},
		body: "That's the tour. Start with a real task in the chat — the agent is ready whenever you are — and everything you just saw stays where you found it.",
		points: ["⌘K → Start guided tour replays this", "Updates arrive in-app with release notes"],
	},
];

const TOUR_CARD_WIDTH = 350;
/** Initial fallback height; the card is measured after render so placement
 *  never assumes a fixed height and overlaps the spotlight target. */
const TOUR_CARD_HEIGHT = 280;

/** Open a right-sidebar panel for a tour step, recovering if a saved width collapsed it. */
function showRightSidebar(tab: "files" | "canvases" | "cron" | "activity" | "office"): void {
	const ui = useUiStore.getState();
	// Give the panel enough room to show its tabs and content during the tour
	// (roughly 42% of the window, capped so the chat keeps a usable column).
	const preferred = Math.min(560, Math.max(340, Math.floor(window.innerWidth * 0.42)));
	if (
		!Number.isFinite(ui.rightSidebarWidth) ||
		Math.abs(ui.rightSidebarWidth - preferred) > 40 ||
		ui.rightSidebarWidth > preferred
	) {
		ui.setRightSidebarWidth(preferred);
	}
	ui.setRightSidebarTab(tab);
	ui.setRightSidebarOpen(true);
}

/** Screen-space dim panels: everything outside the spotlight cutout. */
export interface SpotlightPanel {
	left: number;
	top: number;
	width: number;
	height: number;
}

const SPOTLIGHT_PANEL_KEYS = ["above", "below", "left", "right"] as const;

/** Viewport-clamped cutout around the spotlight target. */
export function computeSpotlightCutout(spot: DOMRect, pad = 6): SpotlightPanel {
	const left = Math.max(0, spot.left - pad);
	const top = Math.max(0, spot.top - pad);
	const right = Math.min(window.innerWidth, spot.right + pad);
	const bottom = Math.min(window.innerHeight, spot.bottom + pad);
	return {
		left,
		top,
		width: Math.max(0, right - left),
		height: Math.max(0, bottom - top),
	};
}

/**
 * The four dim panels around a spotlight cutout. Deliberately NOT a single
 * element with a huge `box-shadow` spread: a 9999px shadow is a ~20k-px
 * composited layer, and WKWebView mis-handles hit-testing/painting of one on
 * Retina (the guided-tour card became unclickable). Four viewport-sized panels
 * are cheap and unambiguous. Values are clamped so an edge cutout never
 * produces negative geometry.
 */
export function computeSpotlightPanels(spot: DOMRect, pad = 6): SpotlightPanel[] {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const cut = computeSpotlightCutout(spot, pad);
	const bottom = cut.top + cut.height;
	const right = cut.left + cut.width;
	return [
		{ left: 0, top: 0, width: vw, height: cut.top },
		{ left: 0, top: bottom, width: vw, height: Math.max(0, vh - bottom) },
		{ left: 0, top: cut.top, width: cut.left, height: cut.height },
		{ left: right, top: cut.top, width: Math.max(0, vw - right), height: cut.height },
	];
}

/** Compare two measured rects so the 350ms tracker doesn't churn renders. */
function sameRect(a: DOMRect | null, b: DOMRect | null): boolean {
	if (!a || !b) return a === b;
	return (
		a.left === b.left &&
		a.top === b.top &&
		a.width === b.width &&
		a.height === b.height
	);
}

/**
 * Place the tour card near the spotlight without ever leaving the viewport:
 * attempts below → above → right → left of the spotlight, and a candidate
 * only wins when its unclamped position fits. Full-height targets (the rails,
 * the sidebar) fall through to the sides or a centered card. Every value is
 * clamped to the viewport regardless, so edges can never cut the card off.
 */
export function computeCardPosition(
	spot: DOMRect | null,
	width: number,
	cardHeight: number,
): { left: number; top: number } {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const margin = 12;
	if (!spot) {
		return {
			left: Math.max(margin, (vw - width) / 2),
			top: Math.max(margin, (vh - cardHeight) / 2 - 32),
		};
	}
	const candidates: Array<{ left: number; top: number }> = [
		// Below the spotlight, anchored to its horizontal middle.
		{ left: spot.left + (spot.width - width) / 2, top: spot.bottom + margin },
		// Above it.
		{ left: spot.left + (spot.width - width) / 2, top: spot.top - margin - cardHeight },
		// Right of it (tall spotlights like the left rail).
		{ left: spot.right + margin, top: spot.top + 24 },
		// Left of it (right-docked spotlights like the sidebar).
		{ left: spot.left - margin - width, top: spot.top + 24 },
	];
	for (const candidate of candidates) {
		const left = Math.max(margin, Math.min(candidate.left, vw - width - margin));
		const top = Math.max(margin, Math.min(candidate.top, vh - cardHeight - margin));
		if (candidate.left === left && candidate.top === top) return { left, top };
	}
	return {
		left: Math.max(margin, (vw - width) / 2),
		top: Math.max(margin, (vh - cardHeight) / 2 - 32),
	};
}

export function GuidedTour(): ReactNode {
	const stepIndex = useTourStore((s) => s.stepIndex);
	const next = useTourStore((s) => s.next);
	const back = useTourStore((s) => s.back);
	const end = useTourStore((s) => s.end);

	const [rect, setRect] = useState<DOMRect | null>(null);
	const [cardHeight, setCardHeight] = useState(TOUR_CARD_HEIGHT);
	const [settled, setSettled] = useState(false);
	const cardRef = useRef<HTMLDivElement | null>(null);
	const primaryRef = useRef<HTMLButtonElement | null>(null);
	const tourActive = stepIndex !== null;

	// Drive the app on step entry, then let layout settle before measuring.
	useEffect(() => {
		if (!tourActive) return;
		const current = STEPS[Math.min(stepIndex!, STEPS.length - 1)]!;
		if (stepIndex! >= STEPS.length) {
			end();
			return;
		}
		setSettled(false);
		setRect(null);
		try {
			current.drive?.();
		} catch (error) {
			console.error("Tour step drive failed", error);
		}
		let settleTimer = 0;
		const frame = requestAnimationFrame(() => {
			settleTimer = window.setTimeout(() => setSettled(true), 260);
		});
		return () => {
			cancelAnimationFrame(frame);
			if (settleTimer) window.clearTimeout(settleTimer);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [stepIndex, tourActive]);

	// Track the spotlight target while the step is settled.
	useEffect(() => {
		if (!tourActive) {
			setRect(null);
			return;
		}
		const current = STEPS[Math.min(stepIndex!, STEPS.length - 1)]!;
		if (!current.target) {
			setRect(null);
			return;
		}
		const measure = () => {
			const el = document.querySelector(`[data-tour-id="${current.target}"]`);
			const next = el instanceof HTMLElement ? el.getBoundingClientRect() : null;
			// Only publish real changes so the 350ms tracker does not churn renders.
			setRect((prev) => (sameRect(prev, next) ? prev : next));
		};
		measure();
		const timer = setInterval(measure, 350);
		window.addEventListener("resize", measure);
		return () => {
			clearInterval(timer);
			window.removeEventListener("resize", measure);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [stepIndex, settled, tourActive]);

	// The card owns the keyboard while the tour runs. Step drives open surfaces
	// that focus themselves (the command palette's input steals focus in a rAF),
	// which used to let Enter run the highlighted command instead of advancing
	// the tour. Focus the primary button after every step change and pull focus
	// back into the card whenever anything outside it tries to take it.
	useEffect(() => {
		if (!tourActive) return;
		const frame = requestAnimationFrame(() => primaryRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [stepIndex, tourActive]);

	useEffect(() => {
		if (!tourActive) return;
		const onFocusIn = (event: FocusEvent) => {
			const card = cardRef.current;
			if (!card) return;
			const target = event.target;
			if (target instanceof Node && card.contains(target)) return;
			primaryRef.current?.focus();
		};
		document.addEventListener("focusin", onFocusIn);
		return () => document.removeEventListener("focusin", onFocusIn);
	}, [tourActive]);

	// Measure the real card height for placement. A fixed estimate left longer
	// steps overlapping the spotlight target (for example the composer).
	useLayoutEffect(() => {
		if (!tourActive) return;
		const card = cardRef.current;
		if (!card) return;
		const measure = () => {
			const nextHeight = Math.ceil(card.getBoundingClientRect().height);
			if (nextHeight > 0) setCardHeight((previous) => (Math.abs(previous - nextHeight) > 1 ? nextHeight : previous));
		};
		measure();
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
		observer?.observe(card);
		window.addEventListener("resize", measure);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, [stepIndex, tourActive]);

	// Escape layer: Esc ends the tour. An overlay opened by a drive (palette,
	// settings) stays open in the background — a second Esc reaches it
	// normally once this layer is gone.
	useEffect(() => {
		if (!tourActive) return;
		const unregister = pushEscapeLayer(ESCAPE_PRIORITY.picker);
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (event.defaultPrevented || !isTopEscapeLayer(ESCAPE_PRIORITY.picker)) return;
			event.preventDefault();
			end();
		};
		window.addEventListener("keydown", onKey);
		return () => {
			unregister();
			window.removeEventListener("keydown", onKey);
		};
	}, [tourActive, end]);

	if (stepIndex === null) return null;
	if (stepIndex >= STEPS.length) return null;
	const step: TourStep = STEPS[stepIndex]!;
	const last = stepIndex === STEPS.length - 1;
	const spot = step.target ? rect : null;

	const cardStyle: React.CSSProperties = {
		...computeCardPosition(spot, TOUR_CARD_WIDTH, cardHeight),
		width: TOUR_CARD_WIDTH,
		pointerEvents: "auto",
	};
	const cutout = spot ? computeSpotlightCutout(spot) : null;

	return (
		<div
			role="dialog"
			aria-label="Guided tour"
			className="fixed inset-0"
			style={{ zIndex: 300 }}
		>
			{spot ? (
				<>
					{computeSpotlightPanels(spot).map((panel, index) => (
						<div
							key={`${stepIndex}-${SPOTLIGHT_PANEL_KEYS[index] ?? index}`}
							aria-hidden
							style={{
								position: "fixed",
								left: panel.left,
								top: panel.top,
								width: panel.width,
								height: panel.height,
								background: "rgba(6,8,12,0.62)",
								pointerEvents: "none",
							}}
						/>
					))}
					<div
						key={`cutout-${stepIndex}`}
						aria-hidden
						style={{
							position: "fixed",
							left: cutout?.left ?? 0,
							top: cutout?.top ?? 0,
							width: cutout?.width ?? 0,
							height: cutout?.height ?? 0,
							borderRadius: 14,
							boxShadow: "0 0 0 4px rgba(79,125,217,0.35)",
							pointerEvents: "none",
						}}
					/>
				</>
			) : (
				<div className="absolute inset-0 bg-pi-bg/70" />
			)}
			<TourCard
				ref={cardRef}
				primaryRef={primaryRef}
				step={step}
				index={stepIndex}
				total={STEPS.length}
				style={cardStyle}
				onNext={() => (last ? end() : next())}
				onBack={() => back()}
				onEnd={() => end()}
			/>
		</div>
	);
}

interface TourCardProps {
	step: TourStep;
	index: number;
	total: number;
	style: React.CSSProperties;
	ref?: RefObject<HTMLDivElement | null>;
	primaryRef: RefObject<HTMLButtonElement | null>;
	onNext: () => void;
	onBack: () => void;
	onEnd: () => void;
}

function TourCard({ step, index, total, style, ref, primaryRef, onNext, onBack, onEnd }: TourCardProps): ReactNode {
	const Icon = index === 0 ? Sparkles : Compass;
	const isLast = index === total - 1;
	return (
		<div
			ref={ref}
			className="absolute rounded-xl border border-pi-border-strong bg-pi-surface-overlay p-4 shadow-2xl"
			style={style}
			onClick={(event) => event.stopPropagation()}
		>
			<button
				type="button"
				onClick={onEnd}
				aria-label="Skip tour"
				className="absolute right-3 top-3 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-pi-text-faint transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
			>
				<X className="h-3.5 w-3.5" />
			</button>
			<div className="flex items-center gap-2 pr-8">
				<Icon className="h-4 w-4 shrink-0 text-pi-accent" />
				<h3 className="text-[13px] font-semibold tracking-tight text-pi-text">{step.title}</h3>
			</div>
			<p className="mt-2 text-xs leading-relaxed text-pi-text-secondary">{step.body}</p>
			{step.points && step.points.length > 0 && (
				<ul className="mt-2.5 space-y-1">
					{step.points.map((point) => (
						<li key={point} className="flex items-start gap-2 text-2xs text-pi-text-muted">
							<span className="mt-1 size-1 shrink-0 rounded-full bg-pi-accent" />
							{point}
						</li>
					))}
				</ul>
			)}
			<div className="mt-3.5 flex items-center justify-between">
				<div className="flex items-center gap-1.5" aria-label={`Step ${index + 1} of ${total}`}>
					{Array.from({ length: total }, (_, dot) => (
						<span
							key={dot}
							className={cn(
								"h-1 rounded-full transition-all",
								dot === index ? "w-4 bg-pi-accent" : "w-1 bg-pi-border-strong",
							)}
						/>
					))}
				</div>
				<div className="flex items-center gap-2">
					{index > 0 && (
						<button
							type="button"
							onClick={onBack}
							className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
						>
							<ArrowLeft className="h-3 w-3" />
							Back
						</button>
					)}
					<button
						ref={primaryRef}
						type="button"
						onClick={onNext}
						className="cursor-pointer rounded-md bg-pi-accent px-3 py-1 text-2xs font-medium text-pi-accent-foreground hover-paint hover:bg-pi-accent-hover"
					>
						{isLast ? "Finish" : "Next"}
					</button>
				</div>
			</div>
		</div>
	);
}