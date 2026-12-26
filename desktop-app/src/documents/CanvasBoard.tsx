import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
	ArrowUpRight,
	Circle,
	Eraser,
	Minus,
	MousePointer2,
	PenLine,
	Square,
	type LucideIcon,
} from "lucide-react";
import { defaultCanvasClient, type CanvasClient } from "./client.ts";
import type {
	PlatformCanvasDetail,
	PlatformCanvasSummary,
	PlatformPresencePerson,
} from "../lib/platform-server.ts";

export type CanvasElementType = "note" | "card" | "rect" | "ellipse" | "line" | "arrow" | "stroke";
export type CanvasDrawTool = "select" | "pen" | "rect" | "ellipse" | "line" | "arrow" | "eraser";

export type CanvasPoint = {
	readonly x: number;
	readonly y: number;
};

export type CanvasElement = {
	readonly id: string;
	readonly type: CanvasElementType;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly text: string;
	readonly color?: string;
	/** Relative points for pen strokes and two-point lines/arrows (relative to x,y). */
	readonly points?: readonly CanvasPoint[];
	readonly strokeWidth?: number;
};

export type CanvasState = {
	readonly elements: readonly CanvasElement[];
};

export type CanvasBoardProps = {
	readonly canvasId: string;
	readonly client?: CanvasClient;
	readonly className?: string;
};

const ELEMENT_TYPES: readonly CanvasElementType[] = [
	"note",
	"card",
	"rect",
	"ellipse",
	"line",
	"arrow",
	"stroke",
];

const DRAW_COLOR = "#60a5fa";
const SHAPE_FILL = "#bfdbfe";
const GRID_SIZE = 24;

type DrawTool = Exclude<CanvasDrawTool, "select" | "eraser">;

type DrawDraft = {
	readonly tool: DrawTool;
	readonly points: readonly CanvasPoint[];
};

function isCanvasElementType(value: unknown): value is CanvasElementType {
	return typeof value === "string" && (ELEMENT_TYPES as readonly string[]).includes(value);
}

function parseState(value: unknown): CanvasState {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return { elements: [] };
	const rawElements = (value as { readonly elements?: unknown }).elements;
	if (!Array.isArray(rawElements)) return { elements: [] };
	const elements: CanvasElement[] = [];
	for (const raw of rawElements) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
		const record = raw as Record<string, unknown>;
		if (typeof record.id !== "string") continue;
		let type: CanvasElementType = isCanvasElementType(record.type) ? record.type : "note";
		const points: CanvasPoint[] = [];
		if (Array.isArray(record.points)) {
			for (const point of record.points) {
				if (point === null || typeof point !== "object" || Array.isArray(point)) continue;
				const coords = point as { readonly x?: unknown; readonly y?: unknown };
				if (typeof coords.x === "number" && typeof coords.y === "number") {
					points.push({ x: coords.x, y: coords.y });
				}
			}
		}
		// Older server builds normalized pen strokes to "note"; recover them when points are present.
		if (type === "note" && points.length > 0 && (typeof record.text !== "string" || record.text === "")) {
			type = "stroke";
		}
		elements.push({
			id: record.id,
			type,
			x: typeof record.x === "number" ? record.x : 0,
			y: typeof record.y === "number" ? record.y : 0,
			width: typeof record.width === "number" && record.width > 0 ? record.width : 160,
			height: typeof record.height === "number" && record.height > 0 ? record.height : 90,
			text: typeof record.text === "string" ? record.text : "",
			...(typeof record.color === "string" ? { color: record.color } : {}),
			...(points.length > 0 ? { points } : {}),
			...(typeof record.strokeWidth === "number" && record.strokeWidth > 0
				? { strokeWidth: record.strokeWidth }
				: {}),
		});
	}
	return { elements };
}

function cursorPoint(cursor: unknown): CanvasPoint | null {
	if (cursor === null || typeof cursor !== "object") return null;
	const record = cursor as { readonly x?: unknown; readonly y?: unknown };
	return typeof record.x === "number" && typeof record.y === "number" ? { x: record.x, y: record.y } : null;
}

function elementFill(element: CanvasElement): string {
	if (element.color !== undefined) return element.color;
	if (element.type === "note") return "#fef3c7";
	if (element.type === "card") return "#dbeafe";
	if (element.type === "ellipse") return SHAPE_FILL;
	return "#e2e8f0";
}

function elementStroke(element: CanvasElement): string {
	return element.color ?? (element.type === "stroke" || element.type === "line" || element.type === "arrow" ? DRAW_COLOR : "#94a3b8");
}

function elementStrokeWidth(element: CanvasElement): number {
	return element.strokeWidth ?? 3;
}

function pointsText(points: readonly CanvasPoint[]): string {
	return points.map((point) => `${point.x},${point.y}`).join(" ");
}

function boundsOfPoints(points: readonly CanvasPoint[]): { x: number; y: number; width: number; height: number } {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const point of points) {
		minX = Math.min(minX, point.x);
		minY = Math.min(minY, point.y);
		maxX = Math.max(maxX, point.x);
		maxY = Math.max(maxY, point.y);
	}
	if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
		return { x: 0, y: 0, width: 1, height: 1 };
	}
	return {
		x: Math.round(minX),
		y: Math.round(minY),
		width: Math.max(1, Math.round(maxX - minX)),
		height: Math.max(1, Math.round(maxY - minY)),
	};
}

function distanceToSegment(point: CanvasPoint, start: CanvasPoint, end: CanvasPoint): number {
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	const lengthSquared = dx * dx + dy * dy;
	if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
	const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
	return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

/** Whether a world-space eraser point hits an element. */
function elementHit(element: CanvasElement, point: CanvasPoint): boolean {
	if (element.type === "stroke" || element.type === "line" || element.type === "arrow") {
		const points = element.points ?? [];
		if (points.length === 0) return false;
		const tolerance = Math.max(10, elementStrokeWidth(element) / 2 + 6);
		const world = points.map((relative) => ({ x: element.x + relative.x, y: element.y + relative.y }));
		if (world.length === 1) {
			const single = world[0];
			return single !== undefined && Math.hypot(point.x - single.x, point.y - single.y) <= tolerance;
		}
		for (let index = 0; index < world.length - 1; index++) {
			const start = world[index];
			const end = world[index + 1];
			if (start !== undefined && end !== undefined && distanceToSegment(point, start, end) <= tolerance) return true;
		}
		return false;
	}
	const tolerance = 4;
	if (element.type === "ellipse") {
		const rx = Math.max(1, element.width / 2 + tolerance);
		const ry = Math.max(1, element.height / 2 + tolerance);
		const cx = element.x + element.width / 2;
		const cy = element.y + element.height / 2;
		return ((point.x - cx) / rx) ** 2 + ((point.y - cy) / ry) ** 2 <= 1;
	}
	return (
		point.x >= element.x - tolerance &&
		point.x <= element.x + element.width + tolerance &&
		point.y >= element.y - tolerance &&
		point.y <= element.y + element.height + tolerance
	);
}

function sampleLine(from: CanvasPoint, to: CanvasPoint, step: number): CanvasPoint[] {
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	const count = Math.max(1, Math.ceil(distance / step));
	const samples: CanvasPoint[] = [];
	for (let index = 1; index <= count; index++) {
		const t = index / count;
		samples.push({ x: Math.round(from.x + (to.x - from.x) * t), y: Math.round(from.y + (to.y - from.y) * t) });
	}
	return samples;
}

function arrowHeadPoints(points: readonly CanvasPoint[], strokeWidth: number): string | undefined {
	const start = points[0];
	const end = points[1];
	if (start === undefined || end === undefined) return undefined;
	const angle = Math.atan2(end.y - start.y, end.x - start.x);
	const length = 12 + strokeWidth * 2;
	const spread = Math.PI * 0.82;
	const first = { x: end.x + Math.cos(angle + spread) * length, y: end.y + Math.sin(angle + spread) * length };
	const second = { x: end.x + Math.cos(angle - spread) * length, y: end.y + Math.sin(angle - spread) * length };
	return `${end.x},${end.y} ${first.x},${first.y} ${second.x},${second.y}`;
}

function newElementId(): string {
	return `el-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function elementFromDraft(draft: DrawDraft): CanvasElement | undefined {
	const id = newElementId();
	if (draft.tool === "pen") {
		if (draft.points.length < 2) return undefined;
		const bounds = boundsOfPoints(draft.points);
		const points = draft.points.map((point) => ({ x: point.x - bounds.x, y: point.y - bounds.y }));
		return {
			id,
			type: "stroke",
			x: bounds.x,
			y: bounds.y,
			width: bounds.width,
			height: bounds.height,
			text: "",
			color: DRAW_COLOR,
			strokeWidth: 3,
			points,
		};
	}
	const start = draft.points[0];
	const end = draft.points[1] ?? start;
	if (start === undefined || end === undefined) return undefined;
	if (draft.tool === "rect" || draft.tool === "ellipse") {
		let width = Math.abs(end.x - start.x);
		let height = Math.abs(end.y - start.y);
		let x = Math.min(start.x, end.x);
		let y = Math.min(start.y, end.y);
		if (width < 4 && height < 4) {
			x = start.x;
			y = start.y;
			width = draft.tool === "ellipse" ? 120 : 140;
			height = 90;
		}
		return {
			id,
			type: draft.tool,
			x: Math.round(x),
			y: Math.round(y),
			width: Math.max(4, Math.round(width)),
			height: Math.max(4, Math.round(height)),
			text: "",
			color: SHAPE_FILL,
		};
	}
	let dx = end.x - start.x;
	let dy = end.y - start.y;
	if (Math.hypot(dx, dy) < 4) {
		dx = 120;
		dy = 0;
	}
	const finish = { x: start.x + dx, y: start.y + dy };
	const bounds = boundsOfPoints([start, finish]);
	return {
		id,
		type: draft.tool,
		x: bounds.x,
		y: bounds.y,
		width: bounds.width,
		height: bounds.height,
		text: "",
		color: DRAW_COLOR,
		strokeWidth: 3,
		points: [
			{ x: start.x - bounds.x, y: start.y - bounds.y },
			{ x: finish.x - bounds.x, y: finish.y - bounds.y },
		],
	};
}

const CANVAS_TOOLS: ReadonlyArray<{ readonly id: CanvasDrawTool; readonly label: string; readonly icon: LucideIcon }> = [
	{ id: "select", label: "Select and pan", icon: MousePointer2 },
	{ id: "pen", label: "Pen", icon: PenLine },
	{ id: "rect", label: "Rectangle", icon: Square },
	{ id: "ellipse", label: "Ellipse", icon: Circle },
	{ id: "line", label: "Line", icon: Minus },
	{ id: "arrow", label: "Arrow", icon: ArrowUpRight },
	{ id: "eraser", label: "Eraser", icon: Eraser },
];

/** Draft preview rendered in world coordinates while a pen stroke or shape is being dragged out. */
function DraftPreview({ draft }: { draft: DrawDraft }) {
	if (draft.tool === "pen") {
		return (
			<polyline
				points={pointsText(draft.points)}
				fill="none"
				stroke={DRAW_COLOR}
				strokeWidth={3}
				strokeLinecap="round"
				strokeLinejoin="round"
				pointerEvents="none"
			/>
		);
	}
	const start = draft.points[0];
	const end = draft.points[1] ?? start;
	if (start === undefined || end === undefined) return null;
	if (draft.tool === "line" || draft.tool === "arrow") {
		const points = [
			{ x: start.x, y: start.y },
			{ x: end.x, y: end.y },
		];
		const head = draft.tool === "arrow" ? arrowHeadPoints(points, 3) : undefined;
		return (
			<g pointerEvents="none">
				<line
					x1={start.x}
					y1={start.y}
					x2={end.x}
					y2={end.y}
					stroke={DRAW_COLOR}
					strokeWidth={3}
					strokeLinecap="round"
				/>
				{head !== undefined && <polygon points={head} fill={DRAW_COLOR} />}
			</g>
		);
	}
	const x = Math.min(start.x, end.x);
	const y = Math.min(start.y, end.y);
	const width = Math.abs(end.x - start.x);
	const height = Math.abs(end.y - start.y);
	return (
		<g pointerEvents="none">
			{draft.tool === "ellipse" ? (
				<ellipse
					cx={x + width / 2}
					cy={y + height / 2}
					rx={width / 2}
					ry={height / 2}
					fill="transparent"
					stroke={DRAW_COLOR}
					strokeWidth={2}
					strokeDasharray="4 4"
				/>
			) : (
				<rect
					x={x}
					y={y}
					width={width}
					height={height}
					rx={8}
					fill="transparent"
					stroke={DRAW_COLOR}
					strokeWidth={2}
					strokeDasharray="4 4"
				/>
			)}
		</g>
	);
}

/** Collaborative canvas board: draggable notes/cards/shapes, pen strokes, panning, live presence and element-level saves. */
export function CanvasBoard({ canvasId, client = defaultCanvasClient, className }: CanvasBoardProps) {
	const [canvas, setCanvas] = useState<PlatformCanvasSummary | null>(null);
	const [elements, setElements] = useState<readonly CanvasElement[]>([]);
	const [revision, setRevision] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [people, setPeople] = useState<readonly PlatformPresencePerson[]>([]);
	const [editing, setEditing] = useState(false);
	const [tool, setTool] = useState<CanvasDrawTool>("select");
	const [draft, setDraft] = useState<DrawDraft | null>(null);
	const [eraserPoint, setEraserPoint] = useState<CanvasPoint | null>(null);
	const [viewport, setViewport] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
	const [isPanning, setIsPanning] = useState(false);
	const svgRef = useRef<SVGSVGElement | null>(null);
	const clientId = useMemo(() => `canvas-${Math.random().toString(36).slice(2, 10)}`, []);
	const revisionRef = useRef(0);
	const elementsRef = useRef<readonly CanvasElement[]>([]);
	/** The elements last acknowledged by the server, so local saves send only the difference. */
	const serverElementsRef = useRef<readonly CanvasElement[]>([]);
	const draggingRef = useRef<{ readonly id: string; readonly offsetX: number; readonly offsetY: number } | null>(null);
	const panRef = useRef<{
		readonly startClientX: number;
		readonly startClientY: number;
		readonly originX: number;
		readonly originY: number;
	} | null>(null);
	const drawingRef = useRef<DrawDraft | null>(null);
	const erasingRef = useRef<Set<string> | null>(null);
	const lastEraserPointRef = useRef<CanvasPoint | null>(null);
	const editingRef = useRef(false);
	const cursorRef = useRef<CanvasPoint>({ x: 0, y: 0 });
	const lastPresenceRef = useRef(0);
	revisionRef.current = revision;
	elementsRef.current = elements;
	editingRef.current = editing;

	const applyLoaded = useCallback((loaded: PlatformCanvasDetail) => {
		const parsed = parseState(loaded.state);
		setCanvas(loaded.canvas);
		setElements(parsed.elements);
		elementsRef.current = parsed.elements;
		serverElementsRef.current = parsed.elements;
		setRevision(loaded.revision);
		revisionRef.current = loaded.revision;
		setSelectedId((current) =>
			current !== null && parsed.elements.some((element) => element.id === current) ? current : null,
		);
	}, []);

	const load = useCallback(async () => {
		setError(null);
		try {
			applyLoaded(await client.get(canvasId));
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : String(loadError));
		}
	}, [applyLoaded, client, canvasId]);

	useEffect(() => {
		setCanvas(null);
		setElements([]);
		setRevision(0);
		setSelectedId(null);
		setTool("select");
		setDraft(null);
		drawingRef.current = null;
		erasingRef.current = null;
		lastEraserPointRef.current = null;
		setEraserPoint(null);
		setViewport({ x: 0, y: 0 });
		setIsPanning(false);
		panRef.current = null;
		void load();
	}, [load]);

	const persist = useCallback(
		async (next: readonly CanvasElement[]) => {
			elementsRef.current = next;
			const before = new Map(serverElementsRef.current.map((element) => [element.id, element] as const));
			const after = new Set(next.map((element) => element.id));
			const upsert = next.filter((element) => {
				const previous = before.get(element.id);
				return previous === undefined || JSON.stringify(previous) !== JSON.stringify(element);
			});
			const remove = serverElementsRef.current
				.filter((element) => !after.has(element.id))
				.map((element) => element.id);
			if (upsert.length === 0 && remove.length === 0) return;
			try {
				const saved = await client.update(canvasId, {
					elementOps: {
						...(upsert.length > 0 ? { upsert } : {}),
						...(remove.length > 0 ? { remove } : {}),
					},
				});
				applyLoaded({ canvas: saved.canvas, revision: saved.revision, state: saved.state });
			} catch (saveError) {
				const message = saveError instanceof Error ? saveError.message : String(saveError);
				setError(message);
				await load();
			}
		},
		[applyLoaded, client, canvasId, load],
	);

	// Presence heartbeat and follow.
	useEffect(() => {
		let alive = true;
		const touch = () => {
			void client
				.touchPresence(canvasId, { client: clientId, name: "You", cursor: cursorRef.current })
				.then((presence) => {
					if (alive) setPeople(presence.people);
				})
				.catch(() => undefined);
		};
		touch();
		const heartbeat = setInterval(touch, 4000);
		const follow = setInterval(() => {
			void client
				.presence(canvasId)
				.then((presence) => {
					if (alive) setPeople(presence.people);
				})
				.catch(() => undefined);
		}, 1000);
		return () => {
			alive = false;
			clearInterval(heartbeat);
			clearInterval(follow);
			void client.leavePresence(canvasId, clientId).catch(() => undefined);
		};
	}, [client, clientId, canvasId]);

	// Follow remote revisions unless dragging, drawing or editing an element.
	useEffect(() => {
		const timer = setInterval(() => {
			if (draggingRef.current !== null || drawingRef.current !== null || editingRef.current) return;
			void client
				.get(canvasId)
				.then((latest) => {
					if (
						draggingRef.current === null &&
						drawingRef.current === null &&
						!editingRef.current &&
						latest.revision !== revisionRef.current
					) {
						applyLoaded(latest);
					}
				})
				.catch(() => undefined);
		}, 700);
		return () => clearInterval(timer);
	}, [applyLoaded, client, canvasId]);

	const pointOf = (event: ReactPointerEvent): CanvasPoint => {
		const rect = svgRef.current?.getBoundingClientRect();
		return {
			x: Math.round(event.clientX - (rect?.left ?? 0) - viewport.x),
			y: Math.round(event.clientY - (rect?.top ?? 0) - viewport.y),
		};
	};

	const touchCursor = (point: CanvasPoint) => {
		cursorRef.current = point;
		const now = Date.now();
		if (now - lastPresenceRef.current < 150) return;
		lastPresenceRef.current = now;
		void client
			.touchPresence(canvasId, { client: clientId, name: "You", cursor: point })
			.then((presence) => setPeople(presence.people))
			.catch(() => undefined);
	};

	const chooseTool = (next: CanvasDrawTool) => {
		if (next !== "select") setSelectedId(null);
		panRef.current = null;
		setIsPanning(false);
		drawingRef.current = null;
		setDraft(null);
		erasingRef.current = null;
		lastEraserPointRef.current = null;
		setEraserPoint(null);
		setTool(next);
	};

	const elementPointerDown = (element: CanvasElement, event: ReactPointerEvent) => {
		// Drawing tools draw over existing elements: let the pointer event reach the SVG handler.
		if (tool !== "select") return;
		event.stopPropagation();
		if (event.button !== 0) return;
		const point = pointOf(event);
		setSelectedId(element.id);
		draggingRef.current = {
			id: element.id,
			offsetX: point.x - element.x,
			offsetY: point.y - element.y,
		};
		svgRef.current?.setPointerCapture?.(event.pointerId);
	};

	const erasePoints = (points: readonly CanvasPoint[]) => {
		const erased = erasingRef.current;
		if (erased === null) return;
		let next = elementsRef.current;
		let changed = false;
		for (const point of points) {
			for (let index = next.length - 1; index >= 0; index--) {
				const candidate = next[index];
				if (candidate === undefined || erased.has(candidate.id) || !elementHit(candidate, point)) continue;
				erased.add(candidate.id);
				next = next.filter((element) => element.id !== candidate.id);
				changed = true;
				setSelectedId((current) => (current === candidate.id ? null : current));
				break;
			}
		}
		if (changed) {
			elementsRef.current = next;
			setElements(next);
		}
	};

	const addElement = (type: CanvasElement["type"]) => {
		const index = elementsRef.current.length;
		const id = newElementId();
		const element: CanvasElement = {
			id,
			type,
			x: 40 + (index % 5) * 36,
			y: 40 + (index % 5) * 28,
			width: type === "note" ? 170 : 150,
			height: type === "note" ? 96 : 84,
			text: type === "note" ? "New note" : type === "card" ? "New card" : "",
		};
		const next = [...elementsRef.current, element];
		setElements(next);
		elementsRef.current = next;
		setSelectedId(id);
		void persist(next);
	};

	const removeSelected = () => {
		if (selectedId === null) return;
		const next = elementsRef.current.filter((element) => element.id !== selectedId);
		setElements(next);
		elementsRef.current = next;
		setSelectedId(null);
		void persist(next);
	};

	const selected = elements.find((element) => element.id === selectedId) ?? null;
	const editableSelected =
		selected !== null && selected.type !== "stroke" && selected.type !== "line" && selected.type !== "arrow";
	const gridOffsetX = ((viewport.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
	const gridOffsetY = ((viewport.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;

	if (canvas === null) {
		return (
			<div className={className} data-canvas-id={canvasId}>
				<div className="p-3 text-xs text-pi-text-muted">{error ?? "Loading canvas…"}</div>
			</div>
		);
	}

	return (
		<div className={className} data-canvas-id={canvasId} data-canvas-revision={revision} data-canvas-tool={tool}>
			<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-pi-border px-3 py-1.5">
					<span className="min-w-0 flex-1 truncate text-xs font-medium text-pi-text">{canvas.name}</span>
					<span className="font-mono text-3xs text-pi-text-faint">r{revision}</span>
					<div
						className="flex items-center gap-0.5 rounded-md border border-pi-border bg-pi-bg/50 p-0.5"
						role="toolbar"
						aria-label="Canvas drawing tools"
					>
						{CANVAS_TOOLS.map(({ id, label, icon: Icon }) => (
							<button
								key={id}
								type="button"
								aria-label={label}
								aria-pressed={tool === id}
								title={label}
								data-canvas-tool={id}
								onClick={() => chooseTool(id)}
								className={`flex h-5 w-5 items-center justify-center rounded transition-colors focus-visible:outline-none ${
									tool === id
										? "bg-pi-accent-soft text-pi-accent"
										: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
								}`}
							>
								<Icon className="h-3 w-3" aria-hidden />
							</button>
						))}
					</div>
					{(viewport.x !== 0 || viewport.y !== 0) && (
						<button
							type="button"
							onClick={() => setViewport({ x: 0, y: 0 })}
							className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text"
						>
							Reset view
						</button>
					)}
					<button
						type="button"
						onClick={() => addElement("note")}
						className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text"
					>
						+ Note
					</button>
					<button
						type="button"
						onClick={() => addElement("card")}
						className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text"
					>
						+ Card
					</button>
					<button
						type="button"
						onClick={removeSelected}
						disabled={selectedId === null}
						className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-error disabled:opacity-50"
					>
						Delete
					</button>
				</div>
				{people.length > 0 && (
					<div className="flex shrink-0 flex-wrap gap-1 border-b border-pi-border px-3 py-1" data-canvas-presence>
						{people.map((person) => (
							<span
								key={person.client}
								className={`rounded px-1 py-0.5 font-mono text-3xs ${
									person.client === clientId
										? "bg-pi-accent-soft text-pi-accent"
										: "bg-pi-surface-raised text-pi-text-muted"
								}`}
							>
								{person.name || person.client}
								{person.client === clientId ? " (you)" : ""}
							</span>
						))}
					</div>
				)}
				{error !== null && (
					<div className="shrink-0 border-b border-pi-border px-3 py-1.5 text-2xs text-pi-error">{error}</div>
				)}
				<div className="flex min-h-0 flex-1">
					<div className="relative min-h-0 flex-1 overflow-hidden">
						<svg
							ref={svgRef}
							role="application"
							aria-label={`Canvas ${canvas.name}`}
							className={`block h-full min-h-[240px] w-full touch-none select-none text-pi-text ${
								tool !== "select"
									? "cursor-crosshair"
									: isPanning
										? "cursor-grabbing"
										: "cursor-grab"
							}`}
							onPointerDown={(event) => {
								if (event.button !== 0) return;
								const point = pointOf(event);
								if (tool === "eraser") {
									erasingRef.current = new Set<string>();
									lastEraserPointRef.current = point;
									setEraserPoint(point);
									erasePoints([point]);
									svgRef.current?.setPointerCapture?.(event.pointerId);
									event.preventDefault();
									return;
								}
								if (tool !== "select") {
									const nextDraft: DrawDraft = {
										tool,
										points: tool === "pen" ? [point] : [point, point],
									};
									drawingRef.current = nextDraft;
									setDraft(nextDraft);
									svgRef.current?.setPointerCapture?.(event.pointerId);
									event.preventDefault();
									return;
								}
								panRef.current = {
									startClientX: event.clientX,
									startClientY: event.clientY,
									originX: viewport.x,
									originY: viewport.y,
								};
								setIsPanning(true);
								svgRef.current?.setPointerCapture?.(event.pointerId);
								event.preventDefault();
							}}
							onPointerMove={(event) => {
								if (erasingRef.current !== null) {
									const point = pointOf(event);
									setEraserPoint(point);
									const previous = lastEraserPointRef.current ?? point;
									erasePoints(sampleLine(previous, point, 4));
									lastEraserPointRef.current = point;
									return;
								}
								const drawing = drawingRef.current;
								if (drawing !== null) {
									const point = pointOf(event);
									if (drawing.tool === "pen") {
										const last = drawing.points[drawing.points.length - 1];
										if (last !== undefined && Math.hypot(point.x - last.x, point.y - last.y) < 1.5) return;
										const nextDraft: DrawDraft = {
											tool: "pen",
											points: [...drawing.points, point].slice(-4000),
										};
										drawingRef.current = nextDraft;
										setDraft(nextDraft);
									} else {
										const start = drawing.points[0];
										if (start === undefined) return;
										const nextDraft: DrawDraft = { tool: drawing.tool, points: [start, point] };
										drawingRef.current = nextDraft;
										setDraft(nextDraft);
									}
									return;
								}
								const panning = panRef.current;
								if (panning !== null) {
									setViewport({
										x: Math.round(panning.originX + event.clientX - panning.startClientX),
										y: Math.round(panning.originY + event.clientY - panning.startClientY),
									});
									return;
								}
								const point = pointOf(event);
								touchCursor(point);
								const dragging = draggingRef.current;
								if (dragging === null) return;
								const next = elementsRef.current.map((element) =>
									element.id === dragging.id
										? {
												...element,
												x: Math.round(point.x - dragging.offsetX),
												y: Math.round(point.y - dragging.offsetY),
											}
										: element,
								);
								elementsRef.current = next;
								setElements(next);
							}}
							onPointerUp={(event) => {
								if (erasingRef.current !== null) {
									const erased = erasingRef.current;
									erasingRef.current = null;
									lastEraserPointRef.current = null;
									setEraserPoint(null);
									svgRef.current?.releasePointerCapture?.(event.pointerId);
									if (erased.size > 0) void persist(elementsRef.current);
									return;
								}
								if (drawingRef.current !== null) {
									const finished = drawingRef.current;
									drawingRef.current = null;
									setDraft(null);
									svgRef.current?.releasePointerCapture?.(event.pointerId);
									const element = elementFromDraft(finished);
									if (element !== undefined) {
										const next = [...elementsRef.current, element];
										setElements(next);
										elementsRef.current = next;
										setSelectedId(element.id);
										void persist(next);
									}
									return;
								}
								if (panRef.current !== null) {
									panRef.current = null;
									setIsPanning(false);
									svgRef.current?.releasePointerCapture?.(event.pointerId);
									return;
								}
								if (draggingRef.current === null) return;
								draggingRef.current = null;
								svgRef.current?.releasePointerCapture?.(event.pointerId);
								void persist(elementsRef.current);
							}}
							onPointerCancel={() => {
								if (erasingRef.current !== null) {
									erasingRef.current = null;
									lastEraserPointRef.current = null;
									setEraserPoint(null);
									return;
								}
								if (drawingRef.current !== null) {
									drawingRef.current = null;
									setDraft(null);
									return;
								}
								if (panRef.current !== null) {
									panRef.current = null;
									setIsPanning(false);
									return;
								}
								if (draggingRef.current === null) return;
								draggingRef.current = null;
								void persist(elementsRef.current);
							}}
						>
							<defs>
								<pattern
									id={`canvas-grid-${canvasId}`}
									width={GRID_SIZE}
									height={GRID_SIZE}
									patternUnits="userSpaceOnUse"
									patternTransform={`translate(${gridOffsetX},${gridOffsetY})`}
								>
									<path d="M 24 0 L 0 0 0 24" fill="none" stroke="currentColor" strokeOpacity="0.1" />
								</pattern>
							</defs>
							<rect width="100%" height="100%" fill={`url(#canvas-grid-${canvasId})`} />
							<g data-canvas-content transform={`translate(${viewport.x},${viewport.y})`}>
								{elements.map((element) => {
									const lines = element.text.split("\n").slice(0, 5);
									const active = element.id === selectedId;
									const points = element.points ?? [];
									const common = {
										key: element.id,
										"data-element-id": element.id,
										"data-element-type": element.type,
										transform: `translate(${element.x},${element.y})`,
										onPointerDown: (event: ReactPointerEvent) => elementPointerDown(element, event),
									} as const;
									if (element.type === "stroke") {
										return (
											<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
												<polyline
													points={pointsText(points)}
													fill="none"
													stroke="transparent"
													strokeWidth={Math.max(14, elementStrokeWidth(element) + 10)}
													strokeLinecap="round"
													strokeLinejoin="round"
												/>
												<polyline
													points={pointsText(points)}
													fill="none"
													stroke={active ? "var(--pi-accent)" : elementStroke(element)}
													strokeWidth={elementStrokeWidth(element)}
													strokeLinecap="round"
													strokeLinejoin="round"
												/>
											</g>
										);
									}
									if (element.type === "line" || element.type === "arrow") {
										const start = points[0] ?? { x: 0, y: 0 };
										const end = points[1] ?? { x: 0, y: 0 };
										const head = element.type === "arrow" ? arrowHeadPoints(points, elementStrokeWidth(element)) : undefined;
										return (
											<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
												<line
													x1={start.x}
													y1={start.y}
													x2={end.x}
													y2={end.y}
													stroke="transparent"
													strokeWidth={Math.max(14, elementStrokeWidth(element) + 10)}
													strokeLinecap="round"
												/>
												<line
													x1={start.x}
													y1={start.y}
													x2={end.x}
													y2={end.y}
													stroke={active ? "var(--pi-accent)" : elementStroke(element)}
													strokeWidth={elementStrokeWidth(element)}
													strokeLinecap="round"
												/>
												{head !== undefined && (
													<polygon points={head} fill={active ? "var(--pi-accent)" : elementStroke(element)} />
												)}
											</g>
										);
									}
									if (element.type === "ellipse") {
										return (
											<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
												<ellipse
													cx={element.width / 2}
													cy={element.height / 2}
													rx={element.width / 2}
													ry={element.height / 2}
													fill={elementFill(element)}
													stroke={active ? "var(--pi-accent)" : "#94a3b8"}
													strokeWidth={active ? 2 : 1}
												/>
												{lines.length > 0 && (
													<text x={10} y={22} fontSize={12} fill="#0f172a">
														{lines.map((line, index) => (
															<tspan key={index} x={10} dy={index === 0 ? 0 : 16}>
																{line}
															</tspan>
														))}
													</text>
												)}
											</g>
										);
									}
									return (
										<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
											<rect
												width={element.width}
												height={element.height}
												rx={8}
												fill={elementFill(element)}
												stroke={active ? "var(--pi-accent)" : "#94a3b8"}
												strokeWidth={active ? 2 : 1}
											/>
											{lines.length > 0 && (
												<text x={10} y={22} fontSize={12} fill="#0f172a">
													{lines.map((line, index) => (
														<tspan key={index} x={10} dy={index === 0 ? 0 : 16}>
															{line}
														</tspan>
													))}
												</text>
											)}
										</g>
									);
								})}
								{draft !== null && <DraftPreview draft={draft} />}
								{eraserPoint !== null && (
									<circle
										data-canvas-eraser
										cx={eraserPoint.x}
										cy={eraserPoint.y}
										r={14}
										fill="none"
										stroke="var(--pi-accent)"
										strokeWidth={1.5}
										strokeDasharray="3 3"
										pointerEvents="none"
									/>
								)}
								{people.map((person) => {
									const point = cursorPoint(person.cursor);
									if (point === null || person.client === clientId) return null;
									return (
										<g
											key={person.client}
											data-presence-client={person.client}
											transform={`translate(${point.x},${point.y})`}
											pointerEvents="none"
										>
											<circle r={4} fill="#6366f1" />
											<text x={8} y={-6} fontSize={11} fill="#6366f1">
												{person.name || person.client}
											</text>
										</g>
									);
								})}
							</g>
						</svg>
					</div>
					{selected !== null && (
						<div className="flex w-48 shrink-0 flex-col gap-2 border-l border-pi-border p-2" data-canvas-selection>
							<div className="text-3xs uppercase tracking-wide text-pi-text-faint">
								{selected.type} · {selected.x},{selected.y}
							</div>
							{editableSelected && (
								<textarea
									aria-label="Selected element text"
									value={selected.text}
									onFocus={() => setEditing(true)}
									onBlur={() => {
										setEditing(false);
										void persist(elementsRef.current);
									}}
									onChange={(event) => {
										const next = elementsRef.current.map((element) =>
											element.id === selected.id ? { ...element, text: event.target.value } : element,
										);
										elementsRef.current = next;
										setElements(next);
									}}
									rows={5}
									className="w-full resize-none rounded border border-pi-border bg-pi-surface p-1.5 text-2xs text-pi-text"
								/>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
