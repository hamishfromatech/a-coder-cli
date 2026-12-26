/**
 * Screen share for voice calls.
 *
 * The native side captures the selected display/window at ~2 Hz, compares a
 * small luma signature, and publishes a JPEG only when the screen materially
 * changed. The voice turn pulls the freshest frame and sends it through the
 * normal image-attachment path. Nothing streams continuously to the model.
 */

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

export interface ScreenSource {
	id: string;
	kind: "display" | "window";
	name: string;
	appName: string;
	width: number;
	height: number;
	primary: boolean;
	focused: boolean;
}

export interface ScreenSources {
	permission: boolean;
	sources: ScreenSource[];
}

export interface ScreenFrame {
	base64: string;
	mimeType: string;
	width: number;
	height: number;
	version: number;
	changedRatio: number;
	capturedAt: number;
	sourceName: string;
}

export interface ScreenCaptureResult {
	changed: boolean;
	version: number;
	changedRatio: number;
	frame: ScreenFrame | null;
}

export interface ScreenStatus {
	active: boolean;
	sourceId: string | null;
	sourceName: string | null;
	permission: boolean;
	version: number;
}

interface ScreenShareState {
	active: boolean;
	permission: boolean;
	sources: ScreenSource[];
	sourceId: string | null;
	sourceName: string;
	preview: string | null;
	version: number;
	error: string;
	busy: boolean;
}

interface ScreenShareActions {
	listSources: () => Promise<ScreenSources>;
	requestPermission: () => Promise<boolean>;
	refreshStatus: () => Promise<void>;
	start: (sourceId: string) => Promise<boolean>;
	stop: () => Promise<void>;
	/** Latest frame for a voice turn, or null when sharing is off. */
	captureForTurn: () => Promise<ImageContent | null>;
}

export type ScreenShareStore = ScreenShareState & ScreenShareActions;

type ImageContent = { readonly type: "image"; readonly data: string; readonly mimeType: string };

const POLL_MS = 600;
const SAME_FRAME_REFRESH_MS = 30_000;

let pollTimer: number | null = null;
let pollInFlight = false;
let lastAttachedVersion = -1;
let lastAttachedAt = 0;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function screenFrameDataUrl(frame: ScreenFrame): string {
	return `data:${frame.mimeType};base64,${frame.base64}`;
}

/** Attach the first frame, then only changed frames, with a slow refresh. */
export function shouldAttachScreenFrame(
	version: number,
	lastVersion: number,
	lastAt: number,
	now = Date.now(),
): boolean {
	return version !== lastVersion || now - lastAt >= SAME_FRAME_REFRESH_MS;
}

function stopPolling(): void {
	if (pollTimer !== null) {
		window.clearInterval(pollTimer);
		pollTimer = null;
	}
}

interface TauriInternals {
	readonly invoke?: unknown;
}

/** Whether the page is running inside the desktop Tauri webview with the native capture commands. */
function hasNativeCapture(): boolean {
	const internals = (globalThis as { readonly __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
	return internals !== undefined && typeof internals === "object";
}

interface BrowserCapture {
	readonly stream: MediaStream;
	readonly video: HTMLVideoElement;
	readonly canvas: HTMLCanvasElement;
	version: number;
	lastSignature: string;
}

let browserCapture: BrowserCapture | null = null;

function stopBrowserCapture(): void {
	if (browserCapture !== null) {
		for (const track of browserCapture.stream.getTracks()) track.stop();
		browserCapture.video.srcObject = null;
		browserCapture = null;
	}
}

function browserCaptureFrame(): { readonly frame: ScreenFrame; readonly changed: boolean; readonly changedRatio: number } | null {
	if (browserCapture === null) return null;
	const { video, canvas } = browserCapture;
	if (video.videoWidth <= 0 || video.videoHeight <= 0) return null;
	const width = 128;
	const height = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * width));
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.drawImage(video, 0, 0, width, height);
	const pixels = context.getImageData(0, 0, width, height).data;
	let signature = "";
	let changed = 0;
	let samples = 0;
	for (let index = 0; index < pixels.length; index += 32) {
		const luma = (pixels[index]! * 3 + pixels[index + 1]! * 6 + pixels[index + 2]!) / 10;
		const bucket = Math.round(luma / 8);
		const char = String.fromCharCode(48 + bucket);
		signature += char;
		samples += 1;
	}
	if (browserCapture.lastSignature !== "") {
		const previous = browserCapture.lastSignature;
		const length = Math.min(previous.length, signature.length);
		let diff = Math.abs(previous.length - signature.length);
		for (let index = 0; index < length; index += 1) {
			if (previous[index] !== signature[index]) diff += 1;
		}
		changed = diff;
	}
	const changedRatio = samples === 0 ? 0 : changed / samples;
	const isChanged = browserCapture.lastSignature === "" || changedRatio >= 0.02;
	if (isChanged) {
		browserCapture.version += 1;
		browserCapture.lastSignature = signature;
	}
	const base64 = canvas.toDataURL("image/jpeg", 0.75).split(",")[1] ?? "";
	const track = browserCapture.stream.getVideoTracks()[0];
	const frame: ScreenFrame = {
		base64,
		mimeType: "image/jpeg",
		width: video.videoWidth,
		height: video.videoHeight,
		version: browserCapture.version,
		changedRatio,
		capturedAt: Date.now(),
		sourceName: track?.label || "Screen",
	};
	return { frame, changed: isChanged, changedRatio };
}

async function startBrowserCapture(): Promise<ScreenStatus> {
	if (typeof navigator.mediaDevices?.getDisplayMedia !== "function") {
		throw new Error("Screen sharing is not available in this host");
	}
	const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.srcObject = stream;
	await new Promise<void>((resolve) => {
		if (video.readyState >= 2) {
			resolve();
			return;
		}
		video.addEventListener("loadedmetadata", () => resolve(), { once: true });
	});
	await video.play().catch(() => undefined);
	const canvas = document.createElement("canvas");
	browserCapture = { stream, video, canvas, version: 0, lastSignature: "" };
	const track = stream.getVideoTracks()[0];
	return {
		active: true,
		sourceId: "browser-display",
		sourceName: track?.label || "Screen",
		permission: true,
		version: 0,
	};
}

export const useScreenShareStore = create<ScreenShareStore>()((set, get) => {
	async function poll(): Promise<void> {
		if (!get().active || pollInFlight) return;
		pollInFlight = true;
		const sourceId = get().sourceId;
		try {
			if (!hasNativeCapture()) {
				const captured = browserCaptureFrame();
				if (!get().active || get().sourceId !== sourceId) return;
				if (captured !== null) {
					const patch: Partial<ScreenShareState> = { version: captured.frame.version, error: "" };
					if (captured.changed) {
						patch.preview = screenFrameDataUrl(captured.frame);
						patch.sourceName = captured.frame.sourceName;
					}
					set(patch);
				}
				return;
			}
			const result = await invoke<ScreenCaptureResult>("screen_share_capture");
			// A stop (or a new source) may have won while capture was in flight.
			if (!get().active || get().sourceId !== sourceId) return;
			const patch: Partial<ScreenShareState> = { version: result.version, error: "" };
			if (result.frame) {
				patch.preview = screenFrameDataUrl(result.frame);
				patch.sourceName = result.frame.sourceName;
			}
			set(patch);
		} catch (error) {
			stopPolling();
			if (hasNativeCapture()) void invoke("screen_share_stop").catch(() => undefined);
			else stopBrowserCapture();
			set({
				active: false,
				preview: null,
				version: 0,
				error: errorMessage(error),
			});
		} finally {
			pollInFlight = false;
		}
	}

	function startPolling(): void {
		stopPolling();
		pollTimer = window.setInterval(() => void poll(), POLL_MS);
		void poll();
	}

	return {
		active: false,
		permission: true,
		sources: [],
		sourceId: null,
		sourceName: "",
		preview: null,
		version: 0,
		error: "",
		busy: false,

		async listSources() {
			if (!hasNativeCapture()) {
				const available =
					typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
				const result: ScreenSources = {
					permission: available,
					sources: available
						? [
								{
									id: "browser-display",
									kind: "display",
									name: "Screen (browser picker)",
									appName: "",
									width: 0,
									height: 0,
									primary: true,
									focused: true,
								},
							]
						: [],
				};
				set({ sources: result.sources, permission: result.permission });
				return result;
			}
			const result = await invoke<ScreenSources>("screen_share_sources");
			set({ sources: result.sources, permission: result.permission });
			return result;
		},

		async requestPermission() {
			if (!hasNativeCapture()) {
				const permission =
					typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
				set({ permission });
				return permission;
			}
			try {
				const permission = await invoke<boolean>("screen_share_request_permission");
				set({ permission });
				return permission;
			} catch (error) {
				set({ error: errorMessage(error) });
				return false;
			}
		},

		async refreshStatus() {
			if (!hasNativeCapture()) {
				const active = browserCapture !== null;
				set({
					active,
					permission: typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function",
					sourceId: active ? "browser-display" : null,
					sourceName: active ? (browserCapture?.stream.getVideoTracks()[0]?.label ?? "Screen") : "",
					version: browserCapture?.version ?? 0,
				});
				return;
			}
			try {
				const status = await invoke<ScreenStatus>("screen_share_status");
				set({
					active: status.active,
					permission: status.permission,
					sourceId: status.sourceId,
					sourceName: status.sourceName ?? "",
					version: status.version,
				});
			} catch (error) {
				set({ error: errorMessage(error) });
			}
		},

		async start(sourceId) {
			set({ busy: true, error: "" });
			try {
				const status = hasNativeCapture()
					? await invoke<ScreenStatus>("screen_share_start", { sourceId })
					: await startBrowserCapture();
				lastAttachedVersion = -1;
				lastAttachedAt = 0;
				set({
					active: status.active,
					permission: status.permission,
					sourceId: status.sourceId ?? sourceId,
					sourceName: status.sourceName ?? "",
					preview: null,
					version: status.version,
					busy: false,
				});
				startPolling();
				return true;
			} catch (error) {
				set({ busy: false, error: errorMessage(error) });
				return false;
			}
		},

		async stop() {
			stopPolling();
			lastAttachedVersion = -1;
			lastAttachedAt = 0;
			if (hasNativeCapture()) await invoke("screen_share_stop").catch(() => undefined);
			else stopBrowserCapture();
			set({
				active: false,
				sourceId: null,
				sourceName: "",
				preview: null,
				version: 0,
				error: "",
				busy: false,
			});
		},

		async captureForTurn() {
			if (!get().active) return null;
			try {
				let frame: ScreenFrame;
				if (hasNativeCapture()) {
					frame = await invoke<ScreenFrame>("screen_share_latest");
				} else {
					const captured = browserCaptureFrame();
					if (captured === null) return null;
					frame = captured.frame;
				}
				set({
					preview: screenFrameDataUrl(frame),
					sourceName: frame.sourceName,
					version: frame.version,
					error: "",
				});
				const now = Date.now();
				if (!shouldAttachScreenFrame(frame.version, lastAttachedVersion, lastAttachedAt, now)) {
					return null;
				}
				lastAttachedVersion = frame.version;
				lastAttachedAt = now;
				return { type: "image", data: frame.base64, mimeType: frame.mimeType };
			} catch (error) {
				set({ error: errorMessage(error) });
				return null;
			}
		},
	};
});

export const screenShare = useScreenShareStore.getState();
