import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Pointer-drag moving for frameless windows.
 *
 *  `startDragging()` hands the press to macOS through async IPC, and by the time
 *  the native call runs AppKit no longer has that mouse-down as its current
 *  event, so `performWindowDragWithEvent` is a no-op and the window never moves
 *  (the log shows "Window move completed without beginning"). Driving the
 *  position ourselves from pointer moves works in every case and keeps the
 *  press synchronous from the user's point of view.
 */
export interface DragOrigin {
	screenX: number;
	screenY: number;
	preventDefault(): void;
}

function frameLoop(onFrame: (dx: number, dy: number) => void, start: DragOrigin) {
	let frame = 0;
	let lastX = start.screenX;
	let lastY = start.screenY;
	let active = true;
	const onMove = (event: PointerEvent) => {
		lastX = event.screenX;
		lastY = event.screenY;
		if (frame) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			if (!active) return;
			onFrame(lastX - start.screenX, lastY - start.screenY);
		});
	};
	const onUp = () => {
		active = false;
		window.removeEventListener("pointermove", onMove, true);
		window.removeEventListener("pointerup", onUp, true);
		window.removeEventListener("pointercancel", onUp, true);
		if (frame) cancelAnimationFrame(frame);
	};
	window.addEventListener("pointermove", onMove, true);
	window.addEventListener("pointerup", onUp, true);
	window.addEventListener("pointercancel", onUp, true);
	return onUp;
}

export function beginWindowMove(event: DragOrigin) {
	event.preventDefault();
	const win = getCurrentWindow();
	const origin = win.outerPosition();
	const scale = win.scaleFactor();
	frameLoop((dx, dy) => {
		void Promise.all([origin, scale]).then(([position, factor]) => {
			void win.setPosition(
				new PhysicalPosition(Math.round(position.x + dx * factor), Math.round(position.y + dy * factor)),
			);
		});
	}, event);
}

export type ResizeDirection = "North" | "South" | "East" | "West" | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest";

const MIN_WIDTH = 340;
const MIN_HEIGHT = 240;

/** Pointer-drag resizing for frameless windows. tao's `drag_resize_window` is
 *  `NotSupported` on macOS, so compute the new frame and apply size + origin. */
export function beginWindowResize(event: DragOrigin, direction: ResizeDirection) {
	event.preventDefault();
	const win = getCurrentWindow();
	const bounds = Promise.all([win.outerPosition(), win.outerSize(), win.scaleFactor()]);
	const west = direction.includes("West");
	const east = direction.includes("East");
	const north = direction.includes("North");
	const south = direction.includes("South");
	frameLoop((dx, dy) => {
		void bounds.then(([position, size, factor]) => {
			const deltaX = Math.round(dx * factor);
			const deltaY = Math.round(dy * factor);
			let width = size.width;
			let height = size.height;
			let x = position.x;
			let y = position.y;
			if (east) width = Math.max(MIN_WIDTH, size.width + deltaX);
			if (west) {
				width = Math.max(MIN_WIDTH, size.width - deltaX);
				x = position.x + (size.width - width);
			}
			if (south) height = Math.max(MIN_HEIGHT, size.height + deltaY);
			if (north) {
				height = Math.max(MIN_HEIGHT, size.height - deltaY);
				y = position.y + (size.height - height);
			}
			if (x !== position.x || y !== position.y) void win.setPosition(new PhysicalPosition(x, y));
			if (width !== size.width || height !== size.height) {
				void win.setSize(new PhysicalSize(width, height));
			}
		});
	}, event);
}
