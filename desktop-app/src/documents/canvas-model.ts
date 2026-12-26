export type CanvasElementType =
	| "note"
	| "card"
	| "rect"
	| "ellipse"
	| "line"
	| "arrow"
	| "stroke"
	| "text";
export type CanvasDrawTool = "select" | "pen" | "rect" | "ellipse" | "line" | "arrow" | "text" | "eraser";
export type CanvasShapeTool = "pen" | "rect" | "ellipse" | "line" | "arrow" | "text";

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
	/** Outline/text color. Older note/card/shape elements may use this as their fill. */
	readonly color?: string;
	/** Shape background color; `"none"` draws an outline-only wireframe. */
	readonly fill?: string;
	readonly fillOpacity?: number;
	readonly textColor?: string;
	readonly fontSize?: number;
	readonly radius?: number;
	readonly dashed?: boolean;
	readonly opacity?: number;
	/** Relative points for pen strokes and two-point lines/arrows (relative to x,y). */
	readonly points?: readonly CanvasPoint[];
	readonly strokeWidth?: number;
};

export type CanvasState = {
	readonly elements: readonly CanvasElement[];
};

export type CanvasElementOp = {
	readonly upsert?: readonly CanvasElement[];
	readonly remove?: readonly string[];
};

export type CanvasHistoryEntry = {
	readonly undo: CanvasElementOp;
	readonly redo: CanvasElementOp;
};

export type CanvasResizeHandle = "nw" | "ne" | "se" | "sw";
export type CanvasEndpointHandle = 0 | 1;

export const ELEMENT_TYPES: readonly CanvasElementType[] = [
	"note",
	"card",
	"rect",
	"ellipse",
	"line",
	"arrow",
	"stroke",
	"text",
];

export const CANVAS_PALETTE: ReadonlyArray<{ readonly name: string; readonly value: string }> = [
	{ name: "Sky", value: "#60a5fa" },
	{ name: "Ink", value: "#e2e8f0" },
	{ name: "Emerald", value: "#34d399" },
	{ name: "Amber", value: "#fbbf24" },
	{ name: "Rose", value: "#fb7185" },
	{ name: "Violet", value: "#a78bfa" },
	{ name: "Cyan", value: "#22d3ee" },
	{ name: "Slate", value: "#64748b" },
];

export const CANVAS_BRUSH_SIZES: readonly number[] = [2, 4, 8, 14];

function parsePointList(raw: unknown): CanvasPoint[] {
	const points: CanvasPoint[] = [];
	if (!Array.isArray(raw)) return points;
	for (const point of raw) {
		if (point === null || typeof point !== "object" || Array.isArray(point)) continue;
		const coords = point as { readonly x?: unknown; readonly y?: unknown };
		if (typeof coords.x === "number" && typeof coords.y === "number") {
			points.push({ x: coords.x, y: coords.y });
		}
	}
	return points;
}

export function isCanvasElementType(value: unknown): value is CanvasElementType {
	return typeof value === "string" && (ELEMENT_TYPES as readonly string[]).includes(value);
}

export function parseCanvasState(value: unknown): CanvasState {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return { elements: [] };
	const rawElements = (value as { readonly elements?: unknown }).elements;
	if (!Array.isArray(rawElements)) return { elements: [] };
	const elements: CanvasElement[] = [];
	for (const raw of rawElements) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
		const record = raw as Record<string, unknown>;
		if (typeof record.id !== "string") continue;
		let type: CanvasElementType = isCanvasElementType(record.type) ? record.type : "note";
		const points = parsePointList(record.points);
		// Older server builds normalized pen strokes to "note"; recover them when points are present.
		if (type === "note" && points.length > 0 && (typeof record.text !== "string" || record.text === "")) {
			type = "stroke";
		}
		const defaultWidth = type === "text" ? 180 : 160;
		const defaultHeight = type === "text" ? 40 : 90;
		elements.push({
			id: record.id,
			type,
			x: typeof record.x === "number" ? record.x : 0,
			y: typeof record.y === "number" ? record.y : 0,
			width: typeof record.width === "number" && record.width > 0 ? record.width : defaultWidth,
			height: typeof record.height === "number" && record.height > 0 ? record.height : defaultHeight,
			text: typeof record.text === "string" ? record.text : "",
			...(typeof record.color === "string" ? { color: record.color } : {}),
			...(typeof record.fill === "string" ? { fill: record.fill } : {}),
			...(typeof record.fillOpacity === "number" && record.fillOpacity >= 0 && record.fillOpacity <= 1
				? { fillOpacity: record.fillOpacity }
				: {}),
			...(typeof record.textColor === "string" ? { textColor: record.textColor } : {}),
			...(typeof record.fontSize === "number" && record.fontSize > 0 ? { fontSize: record.fontSize } : {}),
			...(typeof record.radius === "number" && record.radius >= 0 ? { radius: record.radius } : {}),
			...(typeof record.dashed === "boolean" ? { dashed: record.dashed } : {}),
			...(typeof record.opacity === "number" && record.opacity >= 0 && record.opacity <= 1
				? { opacity: record.opacity }
				: {}),
			...(points.length > 0 ? { points } : {}),
			...(typeof record.strokeWidth === "number" && record.strokeWidth > 0
				? { strokeWidth: record.strokeWidth }
				: {}),
		});
	}
	return { elements };
}

export function applyCanvasElementOp(
	elements: readonly CanvasElement[],
	op: CanvasElementOp,
): readonly CanvasElement[] {
	let next = [...elements];
	const removed = new Set(op.remove ?? []);
	if (removed.size > 0) next = next.filter((element) => !removed.has(element.id));
	for (const raw of op.upsert ?? []) {
		const index = next.findIndex((element) => element.id === raw.id);
		if (index >= 0) next[index] = { ...next[index], ...raw };
		else next.push(raw);
	}
	return next;
}

export function elementOpIsEmpty(op: CanvasElementOp): boolean {
	return (op.upsert?.length ?? 0) === 0 && (op.remove?.length ?? 0) === 0;
}

export function boundsOfPoints(points: readonly CanvasPoint[]): {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
} {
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

export function distanceToSegment(point: CanvasPoint, start: CanvasPoint, end: CanvasPoint): number {
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	const lengthSquared = dx * dx + dy * dy;
	if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
	const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
	return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

export function elementStrokeWidth(element: CanvasElement): number {
	if (element.strokeWidth !== undefined && element.strokeWidth > 0) return element.strokeWidth;
	return element.type === "note" || element.type === "card" || element.type === "text" ? 2 : 3;
}

/** Whether a world-space eraser point hits an element. */
export function elementHit(element: CanvasElement, point: CanvasPoint): boolean {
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
			if (start !== undefined && end !== undefined && distanceToSegment(point, start, end) <= tolerance) {
				return true;
			}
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

export function sampleLine(from: CanvasPoint, to: CanvasPoint, step: number): CanvasPoint[] {
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	const count = Math.max(1, Math.ceil(distance / step));
	const samples: CanvasPoint[] = [];
	for (let index = 1; index <= count; index++) {
		const t = index / count;
		samples.push({ x: Math.round(from.x + (to.x - from.x) * t), y: Math.round(from.y + (to.y - from.y) * t) });
	}
	return samples;
}

export function pointsText(points: readonly CanvasPoint[]): string {
	return points.map((point) => `${point.x},${point.y}`).join(" ");
}

/** Catmull-Rom spline converted to cubic Beziers, so freehand strokes look smooth like ink instead of jagged polylines. */
export function smoothSvgPath(points: readonly CanvasPoint[]): string {
	const first = points[0];
	if (first === undefined) return "";
	if (points.length === 1) return `M ${first.x} ${first.y} l 0.01 0`;
	if (points.length === 2) {
		const second = points[1]!;
		return `M ${first.x} ${first.y} L ${second.x} ${second.y}`;
	}
	let path = `M ${first.x} ${first.y}`;
	for (let index = 0; index < points.length - 1; index++) {
		const p0 = points[Math.max(0, index - 1)]!;
		const p1 = points[index]!;
		const p2 = points[index + 1]!;
		const p3 = points[Math.min(points.length - 1, index + 2)]!;
		const cp1x = p1.x + (p2.x - p0.x) / 6;
		const cp1y = p1.y + (p2.y - p0.y) / 6;
		const cp2x = p2.x - (p3.x - p1.x) / 6;
		const cp2y = p2.y - (p3.y - p1.y) / 6;
		path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x} ${p2.y}`;
	}
	return path;
}

export function arrowHeadPoints(points: readonly CanvasPoint[], strokeWidth: number): string | undefined {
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

export function newElementId(): string {
	return `el-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function elementEndpoint(element: CanvasElement, index: CanvasEndpointHandle): CanvasPoint {
	const point = element.points?.[index] ?? { x: 0, y: 0 };
	return { x: element.x + point.x, y: element.y + point.y };
}

export function moveElementEndpoint(
	element: CanvasElement,
	index: CanvasEndpointHandle,
	worldPoint: CanvasPoint,
): CanvasElement {
	const current = element.points ?? [
		{ x: 0, y: 0 },
		{ x: element.width, y: element.height },
	];
	const first = current[0] ?? { x: 0, y: 0 };
	const second = current[1] ?? { x: element.width, y: element.height };
	const worldStart = index === 0 ? worldPoint : { x: element.x + first.x, y: element.y + first.y };
	const worldEnd = index === 1 ? worldPoint : { x: element.x + second.x, y: element.y + second.y };
	const bounds = boundsOfPoints([worldStart, worldEnd]);
	const points = [
		{ x: Math.round(worldStart.x - bounds.x), y: Math.round(worldStart.y - bounds.y) },
		{ x: Math.round(worldEnd.x - bounds.x), y: Math.round(worldEnd.y - bounds.y) },
	];
	return {
		...element,
		x: bounds.x,
		y: bounds.y,
		width: bounds.width,
		height: bounds.height,
		points: [points[0]!, points[1]!],
	};
}

const MIN_ELEMENT_SIZE = 24;

export function resizeElementBox(
	start: CanvasElement,
	handle: CanvasResizeHandle,
	worldPoint: CanvasPoint,
): CanvasElement {
	const right = start.x + start.width;
	const bottom = start.y + start.height;
	let x = start.x;
	let y = start.y;
	let width = start.width;
	let height = start.height;
	if (handle === "nw" || handle === "sw") {
		x = Math.min(worldPoint.x, right - MIN_ELEMENT_SIZE);
		width = right - x;
	} else {
		width = Math.max(MIN_ELEMENT_SIZE, worldPoint.x - start.x);
	}
	if (handle === "nw" || handle === "ne") {
		y = Math.min(worldPoint.y, bottom - MIN_ELEMENT_SIZE);
		height = bottom - y;
	} else {
		height = Math.max(MIN_ELEMENT_SIZE, worldPoint.y - start.y);
	}
	return {
		...start,
		x: Math.round(x),
		y: Math.round(y),
		width: Math.round(width),
		height: Math.round(height),
	};
}

export function parsePresenceSelection(selection: unknown): string[] {
	if (!Array.isArray(selection)) return [];
	return selection.filter((entry): entry is string => typeof entry === "string" && entry !== "");
}

export function parsePresenceCursor(cursor: unknown): CanvasPoint | null {
	if (cursor === null || typeof cursor !== "object") return null;
	const record = cursor as { readonly x?: unknown; readonly y?: unknown };
	return typeof record.x === "number" && typeof record.y === "number" ? { x: record.x, y: record.y } : null;
}

/** Stable color for a collaborator cursor from their client id. */
export function presenceColor(client: string): string {
	let hash = 0;
	for (let index = 0; index < client.length; index++) hash = (hash * 31 + client.charCodeAt(index)) | 0;
	const palette = ["#6366f1", "#ec4899", "#14b8a6", "#f59e0b", "#8b5cf6", "#ef4444", "#0ea5e9"];
	return palette[Math.abs(hash) % palette.length]!;
}
