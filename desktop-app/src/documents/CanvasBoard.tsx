import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { defaultCanvasClient, type CanvasClient } from "./client.ts";
import type {
	PlatformCanvasDetail,
	PlatformCanvasSummary,
	PlatformPresencePerson,
} from "../lib/platform-server.ts";

export type CanvasElement = {
	readonly id: string;
	readonly type: "note" | "card" | "rect";
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly text: string;
	readonly color?: string;
};

export type CanvasState = {
	readonly elements: readonly CanvasElement[];
};

export type CanvasBoardProps = {
	readonly canvasId: string;
	readonly client?: CanvasClient;
	readonly className?: string;
};

function parseState(value: unknown): CanvasState {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return { elements: [] };
	const rawElements = (value as { readonly elements?: unknown }).elements;
	if (!Array.isArray(rawElements)) return { elements: [] };
	const elements: CanvasElement[] = [];
	for (const raw of rawElements) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
		const record = raw as Record<string, unknown>;
		if (typeof record.id !== "string") continue;
		const type = record.type === "card" || record.type === "rect" ? record.type : "note";
		elements.push({
			id: record.id,
			type,
			x: typeof record.x === "number" ? record.x : 0,
			y: typeof record.y === "number" ? record.y : 0,
			width: typeof record.width === "number" && record.width > 0 ? record.width : 160,
			height: typeof record.height === "number" && record.height > 0 ? record.height : 90,
			text: typeof record.text === "string" ? record.text : "",
			...(typeof record.color === "string" ? { color: record.color } : {}),
		});
	}
	return { elements };
}

function cursorPoint(cursor: unknown): { x: number; y: number } | null {
	if (cursor === null || typeof cursor !== "object") return null;
	const record = cursor as { readonly x?: unknown; readonly y?: unknown };
	return typeof record.x === "number" && typeof record.y === "number" ? { x: record.x, y: record.y } : null;
}

function elementFill(element: CanvasElement): string {
	if (element.color !== undefined) return element.color;
	if (element.type === "note") return "#fef3c7";
	if (element.type === "card") return "#dbeafe";
	return "#e2e8f0";
}

/** Collaborative canvas board: draggable notes/cards, live cursor presence and revision-checked saves. */
export function CanvasBoard({ canvasId, client = defaultCanvasClient, className }: CanvasBoardProps) {
	const [canvas, setCanvas] = useState<PlatformCanvasSummary | null>(null);
	const [elements, setElements] = useState<readonly CanvasElement[]>([]);
	const [revision, setRevision] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [people, setPeople] = useState<readonly PlatformPresencePerson[]>([]);
	const [editing, setEditing] = useState(false);
	const svgRef = useRef<SVGSVGElement | null>(null);
	const clientId = useMemo(() => `canvas-${Math.random().toString(36).slice(2, 10)}`, []);
	const revisionRef = useRef(0);
	const elementsRef = useRef<readonly CanvasElement[]>([]);
	/** The elements last acknowledged by the server, so local saves send only the difference. */
	const serverElementsRef = useRef<readonly CanvasElement[]>([]);
	const draggingRef = useRef<{ readonly id: string; readonly offsetX: number; readonly offsetY: number } | null>(null);
	const editingRef = useRef(false);
	const cursorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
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

	// Follow remote revisions unless dragging or editing an element.
	useEffect(() => {
		const timer = setInterval(() => {
			if (draggingRef.current !== null || editingRef.current) return;
			void client
				.get(canvasId)
				.then((latest) => {
					if (draggingRef.current === null && !editingRef.current && latest.revision !== revisionRef.current) {
						applyLoaded(latest);
					}
				})
				.catch(() => undefined);
		}, 700);
		return () => clearInterval(timer);
	}, [applyLoaded, client, canvasId]);

	const pointOf = (event: ReactPointerEvent): { x: number; y: number } => {
		const rect = svgRef.current?.getBoundingClientRect();
		return {
			x: Math.round(event.clientX - (rect?.left ?? 0)),
			y: Math.round(event.clientY - (rect?.top ?? 0)),
		};
	};

	const touchCursor = (point: { x: number; y: number }) => {
		cursorRef.current = point;
		const now = Date.now();
		if (now - lastPresenceRef.current < 150) return;
		lastPresenceRef.current = now;
		void client
			.touchPresence(canvasId, { client: clientId, name: "You", cursor: point })
			.then((presence) => setPeople(presence.people))
			.catch(() => undefined);
	};

	const addElement = (type: CanvasElement["type"]) => {
		const index = elementsRef.current.length;
		const id = `el-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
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

	if (canvas === null) {
		return (
			<div className={className} data-canvas-id={canvasId}>
				<div className="p-3 text-xs text-pi-text-muted">{error ?? "Loading canvas…"}</div>
			</div>
		);
	}

	return (
		<div className={className} data-canvas-id={canvasId} data-canvas-revision={revision}>
			<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-pi-border px-3 py-1.5">
					<span className="min-w-0 flex-1 truncate text-xs font-medium text-pi-text">{canvas.name}</span>
					<span className="font-mono text-3xs text-pi-text-faint">r{revision}</span>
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
							className="block h-full min-h-[240px] w-full touch-none select-none text-pi-text"
							onPointerMove={(event) => {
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
								if (draggingRef.current === null) return;
								draggingRef.current = null;
								svgRef.current?.releasePointerCapture?.(event.pointerId);
								void persist(elementsRef.current);
							}}
							onPointerCancel={() => {
								if (draggingRef.current === null) return;
								draggingRef.current = null;
								void persist(elementsRef.current);
							}}
						>
							<defs>
								<pattern
									id={`canvas-grid-${canvasId}`}
									width="24"
									height="24"
									patternUnits="userSpaceOnUse"
								>
									<path d="M 24 0 L 0 0 0 24" fill="none" stroke="currentColor" strokeOpacity="0.1" />
								</pattern>
							</defs>
							<rect width="100%" height="100%" fill={`url(#canvas-grid-${canvasId})`} />
							{elements.map((element) => {
								const lines = element.text.split("\n").slice(0, 5);
								const active = element.id === selectedId;
								return (
									<g
										key={element.id}
										data-element-id={element.id}
										data-element-type={element.type}
										transform={`translate(${element.x},${element.y})`}
										style={{ cursor: "grab" }}
										onPointerDown={(event) => {
											const point = pointOf(event);
											setSelectedId(element.id);
											draggingRef.current = {
												id: element.id,
												offsetX: point.x - element.x,
												offsetY: point.y - element.y,
											};
											svgRef.current?.setPointerCapture?.(event.pointerId);
										}}
									>
										<rect
											width={element.width}
											height={element.height}
											rx={8}
											fill={elementFill(element)}
											stroke={active ? "var(--pi-accent)" : "#94a3b8"}
											strokeWidth={active ? 2 : 1}
										/>
										<text x={10} y={22} fontSize={12} fill="#0f172a">
											{lines.map((line, index) => (
												<tspan key={index} x={10} dy={index === 0 ? 0 : 16}>
													{line}
												</tspan>
											))}
										</text>
									</g>
								);
							})}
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
						</svg>
					</div>
					{selected !== null && (
						<div className="flex w-48 shrink-0 flex-col gap-2 border-l border-pi-border p-2" data-canvas-selection>
							<div className="text-3xs uppercase tracking-wide text-pi-text-faint">
								{selected.type} · {selected.x},{selected.y}
							</div>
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
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
