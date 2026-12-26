import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
	ArrowUpRight,
	ChevronDown,
	ChevronLeft,
	Circle,
	Eraser,
	Maximize2,
	MessageSquarePlus,
	Minimize2,
	Minus,
	MousePointer2,
	PaintBucket,
	PenLine,
	Plus,
	Redo2,
	Square,
	Trash2,
	Type,
	Undo2,
	type LucideIcon,
} from "lucide-react";
import { defaultCanvasClient, type CanvasClient } from "./client.ts";
import {
	applyCanvasElementOp,
	arrowHeadPoints,
	boundsOfPoints,
	CANVAS_BRUSH_SIZES,
	CANVAS_PALETTE,
	elementEndpoint,
	elementHit,
	elementStrokeWidth,
	elementOpIsEmpty,
	newElementId,
	parseCanvasState,
	parsePresenceCursor,
	parsePresenceSelection,
	presenceColor,
	resizeElementBox,
	sampleLine,
	smoothSvgPath,
	moveElementEndpoint,
	type CanvasDrawTool,
	type CanvasElement,
	type CanvasElementType,
	type CanvasEndpointHandle,
	type CanvasHistoryEntry,
	type CanvasPoint,
	type CanvasResizeHandle,
	type CanvasShapeTool,
	type CanvasState,
} from "./canvas-model.ts";
import type {
	PlatformCanvasDetail,
	PlatformCanvasSummary,
	PlatformPresencePerson,
} from "../lib/platform-server.ts";

export type { CanvasDrawTool, CanvasElement, CanvasElementType, CanvasPoint, CanvasState };
export { parseCanvasState };

export type CanvasBoardProps = {
	readonly canvasId: string;
	readonly client?: CanvasClient;
	readonly className?: string;
	/** Optional board switcher menu, backed by the panel's canvas list. */
	readonly boards?: readonly PlatformCanvasSummary[];
	readonly onBack?: () => void;
	readonly onSelectBoard?: (id: string) => void;
	readonly onCreateBoard?: () => void;
	readonly onDeleteBoard?: (id: string) => void;
};

const DRAW_COLOR = "#60a5fa";
const SHAPE_FILL = "#bfdbfe";
const GRID_SIZE = 24;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;
const HISTORY_LIMIT = 60;

type DrawDraft = {
	readonly tool: CanvasShapeTool;
	readonly points: readonly CanvasPoint[];
	readonly color: string;
	readonly strokeWidth: number;
	readonly fillShapes: boolean;
};

type TransformDrag =
	| {
			readonly kind: "move";
			readonly id: string;
			readonly offsetX: number;
			readonly offsetY: number;
			readonly start: CanvasElement;
	  }
	| {
			readonly kind: "resize";
			readonly id: string;
			readonly handle: CanvasResizeHandle;
			readonly start: CanvasElement;
	  }
	| {
			readonly kind: "endpoint";
			readonly id: string;
			readonly index: CanvasEndpointHandle;
			readonly start: CanvasElement;
	  };

function editableElement(element: CanvasElement | null): boolean {
	return (
		element !== null &&
		element.type !== "stroke" &&
		element.type !== "line" &&
		element.type !== "arrow"
	);
}

function elementFill(element: CanvasElement): string {
	if (element.fill !== undefined) return element.fill;
	if (element.type === "rect" || element.type === "ellipse") return element.color ?? SHAPE_FILL;
	if (element.type === "note") return element.color ?? "#fef3c7";
	if (element.type === "card") return element.color ?? "#dbeafe";
	return "transparent";
}

function elementFillOpacity(element: CanvasElement): number {
	return element.fillOpacity ?? 1;
}

function elementOutline(element: CanvasElement): string {
	if (element.type === "rect" || element.type === "ellipse") {
		return element.fill !== undefined ? (element.color ?? DRAW_COLOR) : "#94a3b8";
	}
	if (element.type === "note" || element.type === "card") return "#94a3b8";
	if (element.type === "text") return "transparent";
	return element.color ?? DRAW_COLOR;
}

function elementTextColor(element: CanvasElement): string {
	if (element.textColor !== undefined) return element.textColor;
	if (element.type === "text") return element.color ?? "#e2e8f0";
	return "#0f172a";
}

function elementFontSize(element: CanvasElement): number {
	if (element.fontSize !== undefined) return element.fontSize;
	if (element.type === "text") return 16;
	return 12;
}

function textElementAt(
	point: CanvasPoint,
	color: string,
	brushSize: number,
	id: string = newElementId(),
): CanvasElement {
	const fontSize = brushSize <= 2 ? 14 : brushSize <= 4 ? 16 : brushSize <= 8 ? 22 : 28;
	return {
		id,
		type: "text",
		x: Math.round(point.x),
		y: Math.round(point.y),
		width: 200,
		height: Math.max(32, Math.round(fontSize * 1.8)),
		text: "Text",
		color,
		textColor: color,
		fontSize,
	};
}

function elementFromDraft(draft: DrawDraft): CanvasElement | undefined {
	const id = newElementId();
	if (draft.tool === "pen") {
		if (draft.points.length === 0) return undefined;
		const rawPoints =
			draft.points.length === 1
				? [draft.points[0]!, { x: draft.points[0]!.x + 0.5, y: draft.points[0]!.y + 0.5 }]
				: draft.points;
		const bounds = boundsOfPoints(rawPoints);
		const points = rawPoints.map((point) => ({ x: point.x - bounds.x, y: point.y - bounds.y }));
		return {
			id,
			type: "stroke",
			x: bounds.x,
			y: bounds.y,
			width: bounds.width,
			height: bounds.height,
			text: "",
			color: draft.color,
			strokeWidth: draft.strokeWidth,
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
			color: draft.color,
			fill: draft.fillShapes ? draft.color : "none",
			fillOpacity: draft.fillShapes ? 0.18 : 0,
			strokeWidth: draft.strokeWidth,
			...(draft.tool === "rect" ? { radius: 8 } : {}),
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
		color: draft.color,
		strokeWidth: draft.strokeWidth,
		points: [
			{ x: start.x - bounds.x, y: start.y - bounds.y },
			{ x: finish.x - bounds.x, y: finish.y - bounds.y },
		],
	};
}

const CANVAS_TOOLS: ReadonlyArray<{
	readonly id: CanvasDrawTool;
	readonly label: string;
	readonly shortcut: string;
	readonly icon: LucideIcon;
}> = [
	{ id: "select", label: "Select and move", shortcut: "V", icon: MousePointer2 },
	{ id: "pen", label: "Pen", shortcut: "P", icon: PenLine },
	{ id: "rect", label: "Rectangle", shortcut: "R", icon: Square },
	{ id: "ellipse", label: "Ellipse", shortcut: "O", icon: Circle },
	{ id: "line", label: "Line", shortcut: "L", icon: Minus },
	{ id: "arrow", label: "Arrow", shortcut: "A", icon: ArrowUpRight },
	{ id: "text", label: "Text", shortcut: "T", icon: Type },
	{ id: "eraser", label: "Eraser", shortcut: "E", icon: Eraser },
];

/** Draft preview rendered in world coordinates while a pen stroke or shape is being dragged out. */
function DraftPreview({ draft }: { draft: DrawDraft }) {
	if (draft.tool === "pen") {
		return (
			<path
				d={smoothSvgPath(draft.points)}
				fill="none"
				stroke={draft.color}
				strokeWidth={draft.strokeWidth}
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
		const head = draft.tool === "arrow" ? arrowHeadPoints(points, draft.strokeWidth) : undefined;
		return (
			<g pointerEvents="none">
				<line
					x1={start.x}
					y1={start.y}
					x2={end.x}
					y2={end.y}
					stroke={draft.color}
					strokeWidth={draft.strokeWidth}
					strokeLinecap="round"
					strokeDasharray={draft.tool === "arrow" ? undefined : "5 4"}
				/>
				{head !== undefined && <polygon points={head} fill={draft.color} />}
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
					fill={draft.fillShapes ? draft.color : "transparent"}
					fillOpacity={draft.fillShapes ? 0.18 : 1}
					stroke={draft.color}
					strokeWidth={draft.strokeWidth}
					strokeDasharray="4 4"
				/>
			) : (
				<rect
					x={x}
					y={y}
					width={width}
					height={height}
					rx={8}
					fill={draft.fillShapes ? draft.color : "transparent"}
					fillOpacity={draft.fillShapes ? 0.18 : 1}
					stroke={draft.color}
					strokeWidth={draft.strokeWidth}
					strokeDasharray="4 4"
				/>
			)}
		</g>
	);
}

/** Collaborative canvas board: paint-like ink and shapes, UI wireframe blocks, selection/resize, undo, pan/zoom, live presence and element-level saves. */
export function CanvasBoard({
	canvasId,
	client = defaultCanvasClient,
	className,
	boards,
	onBack,
	onSelectBoard,
	onCreateBoard,
	onDeleteBoard,
}: CanvasBoardProps) {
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
	const [viewport, setViewport] = useState<{ readonly x: number; readonly y: number; readonly scale: number }>({
		x: 0,
		y: 0,
		scale: 1,
	});
	const [isPanning, setIsPanning] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [paintColor, setPaintColor] = useState(CANVAS_PALETTE[0]!.value);
	const [brushSize, setBrushSize] = useState(4);
	const [fillShapes, setFillShapes] = useState(false);
	const [historyTick, setHistoryTick] = useState(0);
	const [focusTextTick, setFocusTextTick] = useState(0);
	const [boardMenuOpen, setBoardMenuOpen] = useState(false);
	const svgRef = useRef<SVGSVGElement | null>(null);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const clientId = useMemo(() => `canvas-${Math.random().toString(36).slice(2, 10)}`, []);
	const revisionRef = useRef(0);
	const elementsRef = useRef<readonly CanvasElement[]>([]);
	/** The elements last acknowledged by the server, so local saves send only the difference. */
	const serverElementsRef = useRef<readonly CanvasElement[]>([]);
	const transformRef = useRef<TransformDrag | null>(null);
	const panRef = useRef<{
		readonly startClientX: number;
		readonly startClientY: number;
		readonly originX: number;
		readonly originY: number;
	} | null>(null);
	const drawingRef = useRef<DrawDraft | null>(null);
	const erasingRef = useRef<Set<string> | null>(null);
	const erasedElementsRef = useRef<CanvasElement[]>([]);
	const lastEraserPointRef = useRef<CanvasPoint | null>(null);
	const editingRef = useRef(false);
	const editStartRef = useRef<CanvasElement | null>(null);
	const cursorRef = useRef<CanvasPoint>({ x: 0, y: 0 });
	const selectedIdRef = useRef<string | null>(null);
	const lastPresenceRef = useRef(0);
	const paintColorRef = useRef(paintColor);
	const brushSizeRef = useRef(brushSize);
	const fillShapesRef = useRef(fillShapes);
	const localVersionRef = useRef(0);
	const pendingSavesRef = useRef(0);
	const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
	const pendingRemovedRef = useRef<Set<string>>(new Set());
	const historyRef = useRef<{ readonly undo: CanvasHistoryEntry[]; readonly redo: CanvasHistoryEntry[] }>({
		undo: [],
		redo: [],
	});
	revisionRef.current = revision;
	elementsRef.current = elements;
	editingRef.current = editing;
	paintColorRef.current = paintColor;
	brushSizeRef.current = brushSize;
	fillShapesRef.current = fillShapes;
	selectedIdRef.current = selectedId;

	const applyLoaded = useCallback((loaded: PlatformCanvasDetail) => {
		const parsed = parseCanvasState(loaded.state);
		setCanvas(loaded.canvas);
		setElements(parsed.elements);
		elementsRef.current = parsed.elements;
		serverElementsRef.current = parsed.elements;
		pendingRemovedRef.current.clear();
		localVersionRef.current++;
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
		transformRef.current = null;
		erasingRef.current = null;
		erasedElementsRef.current = [];
		lastEraserPointRef.current = null;
		setEraserPoint(null);
		setViewport({ x: 0, y: 0, scale: 1 });
		setIsPanning(false);
		panRef.current = null;
		setBoardMenuOpen(false);
		historyRef.current.undo.length = 0;
		historyRef.current.redo.length = 0;
		setHistoryTick((value) => value + 1);
		pendingRemovedRef.current.clear();
		void load();
	}, [load]);

	const setLocalElements = useCallback((next: readonly CanvasElement[]) => {
		elementsRef.current = next;
		localVersionRef.current++;
		setElements(next);
	}, []);

	const persist = useCallback(
		(next?: readonly CanvasElement[]): Promise<void> => {
			if (next !== undefined) {
				const previous = elementsRef.current;
				if (next !== previous) {
					elementsRef.current = next;
					setElements(next);
					localVersionRef.current++;
					const nextIds = new Set(next.map((element) => element.id));
					for (const element of next) pendingRemovedRef.current.delete(element.id);
					for (const element of previous) {
						if (!nextIds.has(element.id)) pendingRemovedRef.current.add(element.id);
					}
				}
			}
			pendingSavesRef.current++;
			const task = async () => {
				try {
					const local = elementsRef.current;
					const before = new Map(serverElementsRef.current.map((element) => [element.id, element] as const));
					const after = new Set(local.map((element) => element.id));
					const upsert = local.filter((element) => {
						const previous = before.get(element.id);
						return previous === undefined || JSON.stringify(previous) !== JSON.stringify(element);
					});
					const remove = serverElementsRef.current
						.filter((element) => !after.has(element.id))
						.map((element) => element.id);
					if (upsert.length === 0 && remove.length === 0) return;
					const versionAtSend = localVersionRef.current;
					const saved = await client.update(canvasId, {
						elementOps: {
							...(upsert.length > 0 ? { upsert } : {}),
							...(remove.length > 0 ? { remove } : {}),
						},
					});
					const savedElements = parseCanvasState(saved.state).elements;
					serverElementsRef.current = savedElements;
					setCanvas(saved.canvas);
					setRevision(saved.revision);
					revisionRef.current = saved.revision;
					for (const id of remove) {
						if (!elementsRef.current.some((element) => element.id === id)) pendingRemovedRef.current.delete(id);
					}
					if (localVersionRef.current === versionAtSend) {
						elementsRef.current = savedElements;
						setElements(savedElements);
						pendingRemovedRef.current.clear();
						setSelectedId((current) =>
							current !== null && savedElements.some((element) => element.id === current) ? current : null,
						);
					} else {
						// Newer local edits are still queued: keep local elements, but merge remote additions.
						const current = elementsRef.current;
						const ids = new Set(current.map((element) => element.id));
						const merged = [...current];
						for (const element of savedElements) {
							if (!ids.has(element.id) && !pendingRemovedRef.current.has(element.id)) {
								merged.push(element);
								ids.add(element.id);
							}
						}
						elementsRef.current = merged;
						setElements(merged);
					}
				} catch (saveError) {
					const message = saveError instanceof Error ? saveError.message : String(saveError);
					setError(message);
					await load();
				}
			};
			persistQueueRef.current = persistQueueRef.current.then(task, task).finally(() => {
				pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
			});
			return persistQueueRef.current;
		},
		[client, canvasId, load],
	);

	const recordHistory = useCallback((entry: CanvasHistoryEntry) => {
		if (elementOpIsEmpty(entry.undo) && elementOpIsEmpty(entry.redo)) return;
		const history = historyRef.current;
		history.undo.push(entry);
		if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
		history.redo.length = 0;
		setHistoryTick((value) => value + 1);
	}, []);

	const undo = useCallback(() => {
		const history = historyRef.current;
		const entry = history.undo.pop();
		if (entry === undefined) return;
		history.redo.push(entry);
		setHistoryTick((value) => value + 1);
		const next = applyCanvasElementOp(elementsRef.current, entry.undo);
		setSelectedId((current) =>
			current !== null && next.some((element) => element.id === current) ? current : null,
		);
		void persist(next);
	}, [persist]);

	const redo = useCallback(() => {
		const history = historyRef.current;
		const entry = history.redo.pop();
		if (entry === undefined) return;
		history.undo.push(entry);
		setHistoryTick((value) => value + 1);
		const next = applyCanvasElementOp(elementsRef.current, entry.redo);
		setSelectedId((current) =>
			current !== null && next.some((element) => element.id === current) ? current : null,
		);
		void persist(next);
	}, [persist]);

	// Presence heartbeat and follow.
	useEffect(() => {
		let alive = true;
		const touch = () => {
			const selection = selectedIdRef.current === null ? [] : [selectedIdRef.current];
			void client
				.touchPresence(canvasId, {
					client: clientId,
					name: "You",
					cursor: cursorRef.current,
					selection,
				})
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

	// Follow remote revisions unless dragging, drawing, editing or saving an element.
	useEffect(() => {
		const timer = setInterval(() => {
			if (
				transformRef.current !== null ||
				drawingRef.current !== null ||
				editingRef.current ||
				pendingSavesRef.current > 0
			) {
				return;
			}
			void client
				.get(canvasId)
				.then((latest) => {
					if (
						transformRef.current === null &&
						drawingRef.current === null &&
						!editingRef.current &&
						pendingSavesRef.current === 0 &&
						latest.revision !== revisionRef.current
					) {
						applyLoaded(latest);
					}
				})
				.catch(() => undefined);
		}, 700);
		return () => clearInterval(timer);
	}, [applyLoaded, client, canvasId]);

	useEffect(() => {
		if (focusTextTick === 0) return;
		const timer = requestAnimationFrame(() => {
			textareaRef.current?.focus();
			textareaRef.current?.select();
		});
		return () => cancelAnimationFrame(timer);
	}, [focusTextTick]);

	const pointOf = (event: ReactPointerEvent | { readonly clientX: number; readonly clientY: number }): CanvasPoint => {
		const rect = svgRef.current?.getBoundingClientRect();
		return {
			x: Math.round((event.clientX - (rect?.left ?? 0) - viewport.x) / viewport.scale),
			y: Math.round((event.clientY - (rect?.top ?? 0) - viewport.y) / viewport.scale),
		};
	};

	const touchPresenceNow = useCallback(
		(cursor?: CanvasPoint) => {
			const selection = selectedIdRef.current === null ? [] : [selectedIdRef.current];
			void client
				.touchPresence(canvasId, {
					client: clientId,
					name: "You",
					...(cursor === undefined ? { cursor: cursorRef.current } : { cursor }),
					selection,
				})
				.then((presence) => setPeople(presence.people))
				.catch(() => undefined);
		},
		[client, clientId, canvasId],
	);

	const touchCursor = (point: CanvasPoint) => {
		cursorRef.current = point;
		const now = Date.now();
		if (now - lastPresenceRef.current < 150) return;
		lastPresenceRef.current = now;
		touchPresenceNow(point);
	};

	const chooseTool = (next: CanvasDrawTool) => {
		if (next !== "select") setSelectedId(null);
		panRef.current = null;
		setIsPanning(false);
		drawingRef.current = null;
		setDraft(null);
		transformRef.current = null;
		erasingRef.current = null;
		erasedElementsRef.current = [];
		lastEraserPointRef.current = null;
		setEraserPoint(null);
		setTool(next);
	};

	const updateElementWithHistory = (nextElement: CanvasElement) => {
		const before = elementsRef.current.find((element) => element.id === nextElement.id);
		if (before === undefined || JSON.stringify(before) === JSON.stringify(nextElement)) return;
		const next = elementsRef.current.map((element) => (element.id === nextElement.id ? nextElement : element));
		recordHistory({ undo: { upsert: [before] }, redo: { upsert: [nextElement] } });
		void persist(next);
	};

	const chooseColor = (color: string) => {
		setPaintColor(color);
		paintColorRef.current = color;
		if (selectedId === null) return;
		const selected = elementsRef.current.find((element) => element.id === selectedId);
		if (selected === undefined) return;
		if (selected.type === "note" || selected.type === "card") {
			updateElementWithHistory({ ...selected, color });
		} else if (selected.type === "rect" || selected.type === "ellipse") {
			updateElementWithHistory({
				...selected,
				color,
				fill: selected.fill === "none" ? "none" : color,
				fillOpacity: selected.fill === "none" ? 0 : (selected.fillOpacity ?? 0.18),
			});
		} else if (selected.type === "text") {
			updateElementWithHistory({ ...selected, color, textColor: color });
		} else {
			updateElementWithHistory({ ...selected, color });
		}
	};

	const chooseBrushSize = (size: number) => {
		setBrushSize(size);
		brushSizeRef.current = size;
		if (selectedId === null) return;
		const selected = elementsRef.current.find((element) => element.id === selectedId);
		if (selected === undefined) return;
		if (selected.type === "text") return;
		updateElementWithHistory({ ...selected, strokeWidth: size });
	};

	const toggleFill = () => {
		const next = !fillShapes;
		setFillShapes(next);
		fillShapesRef.current = next;
		if (selectedId === null) return;
		const selected = elementsRef.current.find((element) => element.id === selectedId);
		if (selected === undefined || (selected.type !== "rect" && selected.type !== "ellipse")) return;
		if (next) {
			updateElementWithHistory({
				...selected,
				fill: selected.color ?? paintColor,
				fillOpacity: 0.18,
			});
		} else {
			updateElementWithHistory({ ...selected, fill: "none", fillOpacity: 0 });
		}
	};

	const addElementsWithHistory = (added: readonly CanvasElement[]) => {
		if (added.length === 0) return;
		const next = [...elementsRef.current, ...added];
		const ids = added.map((element) => element.id);
		recordHistory({ undo: { remove: ids }, redo: { upsert: added } });
		setSelectedId(added[added.length - 1]?.id ?? null);
		void persist(next);
	};

	const addElement = (type: "note" | "card" | "text") => {
		const index = elementsRef.current.length;
		const id = newElementId();
		if (type === "text") {
			const element = textElementAt({ x: 48 + (index % 5) * 36, y: 48 + (index % 5) * 28 }, paintColor, brushSize, id);
			addElementsWithHistory([element]);
			setFocusTextTick((tick) => tick + 1);
			return;
		}
		const element: CanvasElement = {
			id,
			type,
			x: 40 + (index % 5) * 36,
			y: 40 + (index % 5) * 28,
			width: type === "note" ? 170 : 150,
			height: type === "note" ? 96 : 84,
			text: type === "note" ? "New note" : "New card",
		};
		addElementsWithHistory([element]);
	};

	const removeSelected = () => {
		if (selectedId === null) return;
		const selected = elementsRef.current.find((element) => element.id === selectedId);
		if (selected === undefined) return;
		const next = elementsRef.current.filter((element) => element.id !== selectedId);
		recordHistory({ undo: { upsert: [selected] }, redo: { remove: [selectedId] } });
		setSelectedId(null);
		void persist(next);
	};

	const startElementDrag = (element: CanvasElement, event: ReactPointerEvent) => {
		// Drawing tools draw over existing elements: let the pointer event reach the SVG handler.
		if (tool !== "select") return;
		event.stopPropagation();
		if (event.button !== 0) return;
		rootRef.current?.focus({ preventScroll: true });
		const point = pointOf(event);
		setSelectedId(element.id);
		selectedIdRef.current = element.id;
		touchPresenceNow(point);
		transformRef.current = {
			kind: "move",
			id: element.id,
			offsetX: point.x - element.x,
			offsetY: point.y - element.y,
			start: element,
		};
		svgRef.current?.setPointerCapture?.(event.pointerId);
	};

	const startResizeDrag = (element: CanvasElement, handle: CanvasResizeHandle, event: ReactPointerEvent) => {
		if (event.button !== 0) return;
		event.stopPropagation();
		rootRef.current?.focus({ preventScroll: true });
		transformRef.current = { kind: "resize", id: element.id, handle, start: element };
		svgRef.current?.setPointerCapture?.(event.pointerId);
	};

	const startEndpointDrag = (element: CanvasElement, index: CanvasEndpointHandle, event: ReactPointerEvent) => {
		if (event.button !== 0) return;
		event.stopPropagation();
		rootRef.current?.focus({ preventScroll: true });
		transformRef.current = { kind: "endpoint", id: element.id, index, start: element };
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
				erasedElementsRef.current.push(candidate);
				next = next.filter((element) => element.id !== candidate.id);
				changed = true;
				setSelectedId((current) => (current === candidate.id ? null : current));
				break;
			}
		}
		if (changed) setLocalElements(next);
	};

	const finishErase = (pointerId?: number) => {
		const erased = erasingRef.current;
		if (erased === null) return;
		erasingRef.current = null;
		lastEraserPointRef.current = null;
		setEraserPoint(null);
		if (pointerId !== undefined) svgRef.current?.releasePointerCapture?.(pointerId);
		if (erased.size > 0) {
			const removed = erasedElementsRef.current;
			recordHistory({
				undo: { upsert: removed },
				redo: { remove: removed.map((element) => element.id) },
			});
			void persist(elementsRef.current);
		}
		erasedElementsRef.current = [];
	};

	const finishTransform = (pointerId?: number) => {
		const drag = transformRef.current;
		if (drag === null) return;
		transformRef.current = null;
		if (pointerId !== undefined) svgRef.current?.releasePointerCapture?.(pointerId);
		const current = elementsRef.current.find((element) => element.id === drag.id);
		if (current === undefined || JSON.stringify(drag.start) === JSON.stringify(current)) return;
		recordHistory({ undo: { upsert: [drag.start] }, redo: { upsert: [current] } });
		void persist(elementsRef.current);
	};

	const selected = elements.find((element) => element.id === selectedId) ?? null;
	const editableSelected = editableElement(selected);
	const zoomBy = (factor: number, clientX?: number, clientY?: number) => {
		setViewport((current) => {
			const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(current.scale * factor * 100) / 100));
			if (scale === current.scale) return current;
			if (clientX === undefined || clientY === undefined) return { ...current, scale };
			const rect = svgRef.current?.getBoundingClientRect();
			const localX = clientX - (rect?.left ?? 0);
			const localY = clientY - (rect?.top ?? 0);
			const worldX = (localX - current.x) / current.scale;
			const worldY = (localY - current.y) / current.scale;
			return { x: Math.round(localX - worldX * scale), y: Math.round(localY - worldY * scale), scale };
		});
	};

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.tagName === "INPUT" ||
				target.tagName === "TEXTAREA" ||
				target.tagName === "SELECT" ||
				target.isContentEditable)
		) {
			return;
		}
		const key = event.key.toLowerCase();
		if (event.metaKey || event.ctrlKey) {
			if (key === "z") {
				event.preventDefault();
				if (event.shiftKey) redo();
				else undo();
			} else if (key === "y") {
				event.preventDefault();
				redo();
			}
			return;
		}
		if (key === "delete" || key === "backspace") {
			if (selectedIdRef.current !== null) {
				event.preventDefault();
				removeSelected();
			}
			return;
		}
		if (key === "escape") {
			setSelectedId(null);
			chooseTool("select");
			return;
		}
		const shortcuts: Record<string, CanvasDrawTool> = {
			v: "select",
			p: "pen",
			r: "rect",
			o: "ellipse",
			l: "line",
			a: "arrow",
			t: "text",
			e: "eraser",
		};
		const nextTool = shortcuts[key];
		if (nextTool !== undefined) {
			event.preventDefault();
			chooseTool(nextTool);
		}
	};

	const askAgent = () => {
		if (canvas === null) return;
		const selection = selected ? ` I have selected element "${selected.id}" (${selected.type}${selected.text ? `: ${selected.text}` : ""}).` : "";
		const prompt = `Let's refine the canvas "${canvas.name}" (canvas id: ${canvasId}).${selection} Read the current board, then sketch or adjust a quick low-fidelity UI/layout wireframe with me before we build it.`;
		window.dispatchEvent(new CustomEvent("a-coder:set-editor-text", { detail: { text: prompt } }));
	};

	const canUndo = historyRef.current.undo.length > 0;
	const canRedo = historyRef.current.redo.length > 0;
	void historyTick;

	if (canvas === null) {
		return (
			<div className={className} data-canvas-id={canvasId}>
				<div className="p-3 text-xs text-pi-text-muted">{error ?? "Loading canvas…"}</div>
			</div>
		);
	}

	const gridStep = GRID_SIZE * viewport.scale;
	const gridOffsetX = ((viewport.x % gridStep) + gridStep) % gridStep;
	const gridOffsetY = ((viewport.y % gridStep) + gridStep) % gridStep;
	const contentTransform =
		viewport.scale === 1
			? `translate(${viewport.x},${viewport.y})`
			: `translate(${viewport.x},${viewport.y}) scale(${viewport.scale})`;
	const remoteSelections = new Map<string, string>();
	for (const person of people) {
		if (person.client === clientId) continue;
		for (const id of parsePresenceSelection(person.selection)) remoteSelections.set(id, presenceColor(person.client));
	}
	const handleSize = 8 / viewport.scale;

	const body = (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
			<div className="relative flex shrink-0 flex-wrap items-center gap-1.5 border-b border-pi-border px-3 py-1.5">
				{onBack !== undefined && (
					<button
						type="button"
						aria-label="All canvases"
						title="All canvases"
						onClick={() => {
							setBoardMenuOpen(false);
							onBack();
						}}
						className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
					>
						<ChevronLeft className="h-3.5 w-3.5" aria-hidden />
					</button>
				)}
				{boards !== undefined && onSelectBoard !== undefined ? (
					<div className="relative min-w-0 flex-1">
						<button
							type="button"
							aria-label="Canvas board menu"
							aria-expanded={boardMenuOpen}
							data-canvas-board-menu
							title="Switch, create or delete a canvas"
							onClick={() => setBoardMenuOpen((open) => !open)}
							className="inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-xs font-medium text-pi-text hover:bg-pi-surface-raised focus-visible:outline-none"
						>
							<span className="max-w-[150px] truncate">{canvas.name}</span>
							<ChevronDown
								className={`h-3 w-3 shrink-0 text-pi-text-faint transition-transform ${boardMenuOpen ? "rotate-180" : ""}`}
								aria-hidden
							/>
						</button>
						{boardMenuOpen && (
							<>
								<button
									type="button"
									aria-label="Close canvas board menu"
									className="fixed inset-0 z-10 cursor-default"
									onClick={() => setBoardMenuOpen(false)}
								/>
								<div
									role="menu"
									data-canvas-board-menu-panel
									className="absolute left-0 top-full z-20 mt-1 w-64 rounded-lg border border-pi-border bg-pi-surface p-1 shadow-xl"
								>
									<div className="px-2 py-1 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
										Canvases
									</div>
									<div className="max-h-64 overflow-y-auto">
										{boards.length === 0 && (
											<div className="px-2 py-1.5 text-2xs text-pi-text-faint">No canvases yet.</div>
										)}
										{boards.map((board) => (
											<button
												key={board.id}
												type="button"
												role="menuitem"
												data-canvas-board-option={board.id}
												onClick={() => {
													setBoardMenuOpen(false);
													if (board.id !== canvasId) onSelectBoard(board.id);
												}}
												className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${
													board.id === canvasId
														? "bg-pi-accent-soft font-medium text-pi-accent"
														: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
												}`}
											>
												<span className="min-w-0 flex-1 truncate">{board.name}</span>
												<span className="font-mono text-3xs text-pi-text-faint">r{board.revision}</span>
											</button>
										))}
									</div>
									<div className="my-1 h-px bg-pi-border" aria-hidden />
									{onCreateBoard !== undefined && (
										<button
											type="button"
											role="menuitem"
											data-canvas-board-new
											onClick={() => {
												setBoardMenuOpen(false);
												onCreateBoard();
											}}
											className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
										>
											<Plus className="h-3 w-3" aria-hidden /> New canvas
										</button>
									)}
									{onDeleteBoard !== undefined && (
										<button
											type="button"
											role="menuitem"
											data-canvas-board-delete
											onClick={() => {
												setBoardMenuOpen(false);
												onDeleteBoard(canvasId);
											}}
											className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-error"
										>
											<Trash2 className="h-3 w-3" aria-hidden /> Delete this canvas
										</button>
									)}
								</div>
							</>
						)}
					</div>
				) : (
					<span className="min-w-0 max-w-[160px] flex-1 truncate text-xs font-medium text-pi-text">
						{canvas.name}
					</span>
				)}
				<span className="font-mono text-3xs text-pi-text-faint">r{revision}</span>
				<div
					className="flex items-center gap-0.5 rounded-md border border-pi-border bg-pi-bg/50 p-0.5"
					role="toolbar"
					aria-label="Canvas drawing tools"
				>
					{CANVAS_TOOLS.map(({ id, label, shortcut, icon: Icon }) => (
						<button
							key={id}
							type="button"
							aria-label={label}
							aria-pressed={tool === id}
							title={`${label} (${shortcut})`}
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
				<button
					type="button"
					aria-label="Undo"
					title="Undo (⌘Z)"
					disabled={!canUndo}
					onClick={undo}
					className="flex h-5 w-5 items-center justify-center rounded text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text disabled:opacity-35"
				>
					<Undo2 className="h-3 w-3" aria-hidden />
				</button>
				<button
					type="button"
					aria-label="Redo"
					title="Redo (⇧⌘Z)"
					disabled={!canRedo}
					onClick={redo}
					className="flex h-5 w-5 items-center justify-center rounded text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text disabled:opacity-35"
				>
					<Redo2 className="h-3 w-3" aria-hidden />
				</button>
				<button
					type="button"
					data-canvas-ask-agent
					title="Ask A-Coder to sketch or refine on this canvas"
					onClick={askAgent}
					className="inline-flex items-center gap-1 rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
				>
					<MessageSquarePlus className="h-3 w-3" aria-hidden /> Ask A-Coder
				</button>
				<button
					type="button"
					aria-label={expanded ? "Exit full screen canvas" : "Expand canvas"}
					title={expanded ? "Exit full screen" : "Expand canvas"}
					onClick={() => setExpanded((value) => !value)}
					className="flex h-5 w-5 items-center justify-center rounded text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
				>
					{expanded ? <Minimize2 className="h-3 w-3" aria-hidden /> : <Maximize2 className="h-3 w-3" aria-hidden />}
				</button>
			</div>
			<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-pi-border bg-pi-surface/40 px-3 py-1.5">
				<div className="flex items-center gap-1" role="group" aria-label="Paint color">
					{CANVAS_PALETTE.map((swatch) => (
						<button
							key={swatch.value}
							type="button"
							aria-label={`Color ${swatch.name}`}
							title={swatch.name}
							data-canvas-color={swatch.value}
							aria-pressed={paintColor === swatch.value}
							onClick={() => chooseColor(swatch.value)}
							className={`h-3.5 w-3.5 rounded-full border transition-transform hover:scale-110 focus-visible:outline-none ${
								paintColor === swatch.value ? "border-pi-text ring-1 ring-pi-accent" : "border-black/20"
							}`}
							style={{ backgroundColor: swatch.value }}
						/>
					))}
					<input
						type="color"
						aria-label="Custom paint color"
						title="Custom color"
						value={paintColor}
						onChange={(event) => chooseColor(event.target.value)}
						className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
					/>
				</div>
				<span className="h-3 w-px bg-pi-border" aria-hidden />
				<div className="flex items-center gap-0.5" role="group" aria-label="Brush size">
					{CANVAS_BRUSH_SIZES.map((size) => (
						<button
							key={size}
							type="button"
							aria-label={`Brush size ${size}`}
							title={`${size}px`}
							data-canvas-brush={size}
							aria-pressed={brushSize === size}
							onClick={() => chooseBrushSize(size)}
							className={`flex h-5 w-5 items-center justify-center rounded transition-colors ${
								brushSize === size
									? "bg-pi-accent-soft text-pi-accent"
									: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
							}`}
						>
							<span
								className="rounded-full bg-current"
								style={{ width: Math.min(12, size), height: Math.min(12, size) }}
							/>
						</button>
					))}
				</div>
				<button
					type="button"
					data-canvas-fill-toggle
					aria-label="Fill shapes"
					aria-pressed={fillShapes}
					title="Fill new shapes (and toggle fill on the selected shape)"
					onClick={toggleFill}
					className={`inline-flex h-5 items-center gap-1 rounded px-1.5 text-3xs ${
						fillShapes ? "bg-pi-accent-soft text-pi-accent" : "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
					}`}
				>
					<PaintBucket className="h-3 w-3" aria-hidden /> Fill
				</button>
				<span className="h-3 w-px bg-pi-border" aria-hidden />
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
					onClick={() => addElement("text")}
					className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text"
				>
					+ Text
				</button>
				<button
					type="button"
					onClick={removeSelected}
					disabled={selectedId === null}
					className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-error disabled:opacity-50"
				>
					Delete
				</button>
				<div className="ml-auto flex items-center gap-0.5">
					<button
						type="button"
						aria-label="Zoom out"
						title="Zoom out"
						onClick={() => zoomBy(0.85)}
						className="flex h-5 w-5 items-center justify-center rounded border border-pi-border text-3xs text-pi-text-muted hover:text-pi-text"
					>
						−
					</button>
					<span className="min-w-[32px] text-center font-mono text-3xs text-pi-text-faint">
						{Math.round(viewport.scale * 100)}%
					</span>
					<button
						type="button"
						aria-label="Zoom in"
						title="Zoom in"
						onClick={() => zoomBy(1.15)}
						className="flex h-5 w-5 items-center justify-center rounded border border-pi-border text-3xs text-pi-text-muted hover:text-pi-text"
					>
						+
					</button>
					{(viewport.x !== 0 || viewport.y !== 0 || viewport.scale !== 1) && (
						<button
							type="button"
							onClick={() => setViewport({ x: 0, y: 0, scale: 1 })}
							className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text"
						>
							Reset view
						</button>
					)}
				</div>
			</div>
			{people.length > 0 && (
				<div className="flex shrink-0 flex-wrap gap-1 border-b border-pi-border px-3 py-1" data-canvas-presence>
					{people.map((person) => (
						<span
							key={person.client}
							className={`inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-3xs ${
								person.client === clientId
									? "bg-pi-accent-soft text-pi-accent"
									: "bg-pi-surface-raised text-pi-text-muted"
							}`}
						>
							<span
								className="h-1.5 w-1.5 rounded-full"
								style={{ backgroundColor: person.client === clientId ? "currentColor" : presenceColor(person.client) }}
							/>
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
							tool !== "select" ? "cursor-crosshair" : isPanning ? "cursor-grabbing" : "cursor-grab"
						}`}
						onWheel={(event) => {
							if (!event.ctrlKey && !event.metaKey) return;
							event.preventDefault();
							zoomBy(event.deltaY < 0 ? 1.1 : 0.9, event.clientX, event.clientY);
						}}
						onPointerDown={(event) => {
							if (event.button !== 0) return;
							rootRef.current?.focus({ preventScroll: true });
							const point = pointOf(event);
							if (tool === "text") {
								const element = textElementAt(point, paintColorRef.current, brushSizeRef.current);
								addElementsWithHistory([element]);
								setFocusTextTick((tick) => tick + 1);
								event.preventDefault();
								return;
							}
							if (tool === "eraser") {
								erasingRef.current = new Set<string>();
								erasedElementsRef.current = [];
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
									color: paintColorRef.current,
									strokeWidth: brushSizeRef.current,
									fillShapes: fillShapesRef.current,
								};
								drawingRef.current = nextDraft;
								setDraft(nextDraft);
								svgRef.current?.setPointerCapture?.(event.pointerId);
								event.preventDefault();
								return;
							}
							setSelectedId(null);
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
										...drawing,
										points: [...drawing.points, point].slice(-4000),
									};
									drawingRef.current = nextDraft;
									setDraft(nextDraft);
								} else {
									const start = drawing.points[0];
									if (start === undefined) return;
									const nextDraft: DrawDraft = { ...drawing, points: [start, point] };
									drawingRef.current = nextDraft;
									setDraft(nextDraft);
								}
								return;
							}
							const transform = transformRef.current;
							if (transform !== null) {
								const point = pointOf(event);
								let updated: CanvasElement | undefined;
								if (transform.kind === "move") {
									updated = {
										...transform.start,
										x: Math.round(point.x - transform.offsetX),
										y: Math.round(point.y - transform.offsetY),
									};
								} else if (transform.kind === "resize") {
									updated = resizeElementBox(transform.start, transform.handle, point);
								} else {
									updated = moveElementEndpoint(transform.start, transform.index, point);
								}
								setLocalElements(
									elementsRef.current.map((element) => (element.id === transform.id ? updated : element)),
								);
								return;
							}
							const panning = panRef.current;
							if (panning !== null) {
								setViewport((current) => ({
									...current,
									x: Math.round(panning.originX + event.clientX - panning.startClientX),
									y: Math.round(panning.originY + event.clientY - panning.startClientY),
								}));
								return;
							}
							touchCursor(pointOf(event));
						}}
						onPointerUp={(event) => {
							if (erasingRef.current !== null) {
								finishErase(event.pointerId);
								return;
							}
							if (drawingRef.current !== null) {
								const finished = drawingRef.current;
								drawingRef.current = null;
								setDraft(null);
								svgRef.current?.releasePointerCapture?.(event.pointerId);
								const element = elementFromDraft(finished);
								if (element !== undefined) addElementsWithHistory([element]);
								return;
							}
							if (transformRef.current !== null) {
								finishTransform(event.pointerId);
								return;
							}
							if (panRef.current !== null) {
								panRef.current = null;
								setIsPanning(false);
								svgRef.current?.releasePointerCapture?.(event.pointerId);
							}
						}}
						onPointerCancel={(event) => {
							if (erasingRef.current !== null) {
								finishErase(event.pointerId);
								return;
							}
							if (drawingRef.current !== null) {
								drawingRef.current = null;
								setDraft(null);
								return;
							}
							if (transformRef.current !== null) {
								finishTransform(event.pointerId);
								return;
							}
							if (panRef.current !== null) {
								panRef.current = null;
								setIsPanning(false);
							}
						}}
					>
						<defs>
							<pattern
								id={`canvas-grid-${canvasId}`}
								width={GRID_SIZE}
								height={GRID_SIZE}
								patternUnits="userSpaceOnUse"
								patternTransform={
									viewport.scale === 1
										? `translate(${gridOffsetX},${gridOffsetY})`
										: `translate(${gridOffsetX},${gridOffsetY}) scale(${viewport.scale})`
								}
							>
								<path d="M 24 0 L 0 0 0 24" fill="none" stroke="currentColor" strokeOpacity="0.1" />
							</pattern>
						</defs>
						<rect width="100%" height="100%" fill={`url(#canvas-grid-${canvasId})`} />
						<g data-canvas-content transform={contentTransform}>
							{elements.map((element) => {
								const lines = element.text.split("\n").slice(0, 6);
								const active = element.id === selectedId;
								const remoteColor = remoteSelections.get(element.id);
								const points = element.points ?? [];
								const common = {
									key: element.id,
									"data-element-id": element.id,
									"data-element-type": element.type,
									"data-remote-selected": remoteColor === undefined ? undefined : "true",
									transform: `translate(${element.x},${element.y})`,
									onPointerDown: (event: ReactPointerEvent) => startElementDrag(element, event),
									onDoubleClick: (event: ReactMouseEvent) => {
										if (!editableElement(element)) return;
										event.stopPropagation();
										chooseTool("select");
										setSelectedId(element.id);
										setFocusTextTick((tick) => tick + 1);
									},
								} as const;
								if (element.type === "stroke") {
									const d = smoothSvgPath(points);
									const color = active ? "var(--pi-accent)" : remoteColor ?? element.color ?? DRAW_COLOR;
									return (
										<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
											<path
												d={d}
												fill="none"
												stroke="transparent"
												strokeWidth={Math.max(14, elementStrokeWidth(element) + 10)}
												strokeLinecap="round"
												strokeLinejoin="round"
											/>
											<path
												d={d}
												fill="none"
												stroke={color}
												strokeWidth={elementStrokeWidth(element)}
												strokeLinecap="round"
												strokeLinejoin="round"
												opacity={element.opacity ?? 1}
												strokeDasharray={element.dashed ? "6 5" : undefined}
											/>
										</g>
									);
								}
								if (element.type === "line" || element.type === "arrow") {
									const start = points[0] ?? { x: 0, y: 0 };
									const end = points[1] ?? { x: 0, y: 0 };
									const color = active ? "var(--pi-accent)" : remoteColor ?? element.color ?? DRAW_COLOR;
									const head =
										element.type === "arrow" ? arrowHeadPoints(points, elementStrokeWidth(element)) : undefined;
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
												stroke={color}
												strokeWidth={elementStrokeWidth(element)}
												strokeLinecap="round"
												opacity={element.opacity ?? 1}
												strokeDasharray={element.dashed ? "6 5" : undefined}
											/>
											{head !== undefined && <polygon points={head} fill={color} opacity={element.opacity ?? 1} />}
										</g>
									);
								}
								if (element.type === "text") {
									const fontSize = elementFontSize(element);
									return (
										<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
											{active && (
												<rect
													width={element.width}
													height={element.height}
													rx={4}
													fill="none"
													stroke="var(--pi-accent)"
													strokeWidth={1}
													strokeDasharray="3 3"
												/>
											)}
											<rect width={element.width} height={element.height} fill="transparent" stroke="transparent" />
											<text
												x={4}
												y={fontSize + 2}
												fontSize={fontSize}
												fontWeight={element.strokeWidth !== undefined && element.strokeWidth > 6 ? 600 : 400}
												fill={elementTextColor(element)}
												opacity={element.opacity ?? 1}
											>
												{lines.map((line, index) => (
													<tspan key={index} x={4} dy={index === 0 ? 0 : fontSize * 1.25}>
														{line || " "}
													</tspan>
												))}
											</text>
										</g>
									);
								}
								const strokeColor = active ? "var(--pi-accent)" : remoteColor ?? elementOutline(element);
								const fontSize = elementFontSize(element);
								const showText = lines.length > 0 && (element.text !== "" || element.type === "note" || element.type === "card");
								if (element.type === "ellipse") {
									return (
										<g {...common} style={{ cursor: tool === "select" ? "grab" : "crosshair" }}>
											<ellipse
												cx={element.width / 2}
												cy={element.height / 2}
												rx={element.width / 2}
												ry={element.height / 2}
												fill={elementFill(element)}
												fillOpacity={elementFillOpacity(element)}
												stroke={strokeColor}
												strokeWidth={active || remoteColor ? 2 : (element.strokeWidth ?? 2)}
												strokeDasharray={element.dashed ? "6 5" : undefined}
												opacity={element.opacity ?? 1}
											/>
											{showText && (
												<text
													x={element.width / 2}
													y={element.height / 2 - ((lines.length - 1) * fontSize * 1.3) / 2 + fontSize * 0.35}
													textAnchor="middle"
													fontSize={fontSize}
													fill={elementTextColor(element)}
												>
													{lines.map((line, index) => (
														<tspan key={index} x={element.width / 2} dy={index === 0 ? 0 : fontSize * 1.3}>
															{line || " "}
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
											rx={element.radius ?? 8}
											fill={elementFill(element)}
											fillOpacity={elementFillOpacity(element)}
											stroke={strokeColor}
											strokeWidth={active || remoteColor ? 2 : (element.strokeWidth ?? 1)}
											strokeDasharray={element.dashed ? "6 5" : undefined}
											opacity={element.opacity ?? 1}
										/>
										{showText && (
											<text x={12} y={fontSize + 8} fontSize={fontSize} fill={elementTextColor(element)}>
												{lines.map((line, index) => (
													<tspan key={index} x={12} dy={index === 0 ? 0 : fontSize * 1.35}>
														{line || " "}
													</tspan>
												))}
											</text>
										)}
									</g>
								);
							})}
							{draft !== null && <DraftPreview draft={draft} />}
							{selected !== null &&
								tool === "select" &&
								!editableSelected &&
								selected.type !== "stroke" &&
								selected.points !== undefined &&
								selected.points.length >= 2 && (
									<g data-canvas-handles>
										{([0, 1] as const).map((index) => {
											const point = elementEndpoint(selected, index);
											return (
												<circle
													key={index}
													data-canvas-endpoint={index}
													cx={point.x}
													cy={point.y}
													r={6 / viewport.scale}
													fill="var(--pi-bg, #0f172a)"
													stroke="var(--pi-accent)"
													strokeWidth={2 / viewport.scale}
													style={{ cursor: "crosshair" }}
													onPointerDown={(event) => startEndpointDrag(selected, index, event)}
												/>
											);
										})}
									</g>
								)}
							{selected !== null && tool === "select" && editableSelected && (
								<g data-canvas-handles>
									{(
										[
											{ handle: "nw", x: selected.x, y: selected.y },
											{ handle: "ne", x: selected.x + selected.width, y: selected.y },
											{ handle: "se", x: selected.x + selected.width, y: selected.y + selected.height },
											{ handle: "sw", x: selected.x, y: selected.y + selected.height },
										] as const
									).map(({ handle, x, y }) => (
										<rect
											key={handle}
											data-canvas-resize-handle={handle}
											x={x - handleSize / 2}
											y={y - handleSize / 2}
											width={handleSize}
											height={handleSize}
											rx={2 / viewport.scale}
											fill="var(--pi-bg, #0f172a)"
											stroke="var(--pi-accent)"
											strokeWidth={1.5 / viewport.scale}
											style={{ cursor: `${handle}-resize` }}
											onPointerDown={(event) => startResizeDrag(selected, handle, event)}
										/>
									))}
								</g>
							)}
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
								const point = parsePresenceCursor(person.cursor);
								if (point === null || person.client === clientId) return null;
								const color = presenceColor(person.client);
								return (
									<g
										key={person.client}
										data-presence-client={person.client}
										transform={`translate(${point.x},${point.y})`}
										pointerEvents="none"
									>
										<path d="M 0 0 L 0 12 L 3.5 8.8 L 6.4 14.4 L 8.6 13.2 L 5.7 7.7 L 10.6 7.3 Z" fill={color} />
										<circle r={2.5} cx={2} cy={2} fill={color} />
										<text x={12} y={13} fontSize={11} fontWeight={600} fill={color}>
											{person.name || person.client}
										</text>
									</g>
								);
							})}
						</g>
					</svg>
				</div>
				{selected !== null && (
					<div className="flex w-52 shrink-0 flex-col gap-2 overflow-y-auto border-l border-pi-border p-2" data-canvas-selection>
						<div className="flex items-center justify-between gap-1 text-3xs uppercase tracking-wide text-pi-text-faint">
							<span>
								{selected.type} · {selected.x},{selected.y}
							</span>
							<span className="font-mono normal-case">
								{selected.width}×{selected.height}
							</span>
						</div>
						{editableSelected && (
							<textarea
								ref={textareaRef}
								aria-label="Selected element text"
								value={selected.text}
								onFocus={() => {
									editStartRef.current = selected;
									setEditing(true);
								}}
								onBlur={() => {
									setEditing(false);
									const start = editStartRef.current;
									editStartRef.current = null;
									if (start !== null) {
										const current = elementsRef.current.find((element) => element.id === start.id);
										if (current !== undefined && JSON.stringify(start) !== JSON.stringify(current)) {
											recordHistory({ undo: { upsert: [start] }, redo: { upsert: [current] } });
										}
									}
									void persist(elementsRef.current);
								}}
								onChange={(event) => {
									const next = elementsRef.current.map((element) =>
										element.id === selected.id ? { ...element, text: event.target.value } : element,
									);
									setLocalElements(next);
								}}
								rows={selected.type === "text" ? 3 : 4}
								placeholder="Label or text"
								className="w-full resize-none rounded border border-pi-border bg-pi-surface p-1.5 text-2xs text-pi-text"
							/>
						)}
						{!editableSelected && (
							<div className="text-2xs leading-relaxed text-pi-text-faint">
								{selected.type === "stroke"
									? "Freehand ink. Drag with Select to move it, or use Eraser to remove it."
									: "Drag the round handles to move each endpoint; use Delete or Eraser to remove."}
							</div>
						)}
						{(selected.type === "rect" || selected.type === "ellipse") && (
							<label className="flex items-center justify-between text-2xs text-pi-text-muted">
								<span>Corner radius</span>
								<input
									type="number"
									min={0}
									max={80}
									value={selected.radius ?? 8}
									onChange={(event) => {
										const radius = Math.max(0, Math.min(80, Number(event.target.value) || 0));
										const next = elementsRef.current.map((element) =>
											element.id === selected.id ? { ...element, radius } : element,
										);
										setLocalElements(next);
									}}
									onBlur={() => void persist(elementsRef.current)}
									className="w-14 rounded border border-pi-border bg-pi-surface px-1 py-0.5 text-2xs text-pi-text"
								/>
							</label>
						)}
						{selected.type === "text" && (
							<label className="flex items-center justify-between text-2xs text-pi-text-muted">
								<span>Font size</span>
								<input
									type="number"
									min={10}
									max={96}
									value={elementFontSize(selected)}
									onChange={(event) => {
										const fontSize = Math.max(10, Math.min(96, Number(event.target.value) || 16));
										const next = elementsRef.current.map((element) =>
											element.id === selected.id ? { ...element, fontSize } : element,
										);
										setLocalElements(next);
									}}
									onBlur={() => void persist(elementsRef.current)}
									className="w-14 rounded border border-pi-border bg-pi-surface px-1 py-0.5 text-2xs text-pi-text"
								/>
							</label>
						)}
						<div className="text-2xs leading-relaxed text-pi-text-faint">
							Double-click a shape or note to edit its label. Tip: use <span className="font-mono">P</span> to
							draw, <span className="font-mono">R</span> for a box, <span className="font-mono">T</span> for text.
						</div>
					</div>
				)}
			</div>
		</div>
	);

	if (expanded) {
		return createPortal(
			<div
				ref={rootRef}
				className="fixed inset-4 z-[120] flex flex-col overflow-hidden rounded-xl border border-pi-border bg-pi-bg shadow-2xl"
				data-canvas-id={canvasId}
				data-canvas-expanded="true"
				data-canvas-revision={revision}
				data-canvas-tool={tool}
				tabIndex={0}
				onKeyDown={handleKeyDown}
			>
				{body}
			</div>,
			document.body,
		);
	}

	return (
		<div
			ref={rootRef}
			className={className}
			data-canvas-id={canvasId}
			data-canvas-revision={revision}
			data-canvas-tool={tool}
			tabIndex={0}
			onKeyDown={handleKeyDown}
		>
			{body}
		</div>
	);
}
