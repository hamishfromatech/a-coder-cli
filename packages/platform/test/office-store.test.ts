import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isHuddleUnread, useOfficeReadStore } from "../plugins/office/read-store.ts";
import { officeHuddleListeners, useOfficeStore } from "../plugins/office/store.ts";
import type {
	OfficeActivityItem,
	OfficeHuddlePayload,
	OfficeMessage,
	OfficeSnapshot,
} from "../plugins/office/types.ts";
import { platformRequest } from "../src/api/v1/web.ts";

interface RecordedCall {
	readonly method: string;
	readonly path: string;
	readonly body: unknown;
}

interface StubResult {
	readonly status?: number;
	readonly body: unknown;
}

const realFetch = globalThis.fetch;
let calls: RecordedCall[] = [];

/** Replaces `fetch` (the page-host `platformRequest` transport) with a stub that records every office request. */
function stubFetch(handler: (call: RecordedCall) => StubResult): void {
	calls = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const method = init?.method ?? "GET";
		const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
		const call: RecordedCall = { method, path, body };
		calls.push(call);
		const result = handler(call);
		const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body);
		return new Response(text, { status: result.status ?? 200 });
	}) as typeof fetch;
}

function message(
	id: string,
	kind: OfficeMessage["from"]["kind"],
	text: string,
	at: number,
	authorId?: string,
): OfficeMessage {
	return {
		id,
		at,
		from: {
			kind,
			name: kind === "user" ? "User" : kind === "system" ? "Office" : "Atlas",
			...(authorId === undefined ? {} : { id: authorId }),
		},
		text,
	};
}

function payload(
	huddleId: string,
	log: OfficeMessage[],
	patch: Partial<OfficeHuddlePayload["data"]> = {},
): OfficeHuddlePayload {
	return {
		huddleId,
		working: {},
		data: { epoch: log.length, log, watermarks: {}, holds: {}, ...patch },
	};
}

function activityItem(index: number): OfficeActivityItem {
	return { coworkerId: "c1", kind: "turn_start", at: index };
}

const emptySnapshot: OfficeSnapshot = {
	coworkers: [],
	statuses: {},
	huddles: [],
	errands: [],
	pendingPrompts: [],
};

beforeEach(() => {
	useOfficeStore.setState({
		snapshot: null,
		huddles: {},
		openHuddleId: null,
		focusMessageId: null,
		error: null,
		activity: [],
		pinned: [],
	});
	useOfficeReadStore.setState({ readAt: {}, initializedAt: 0, unread: {}, mentions: {} });
});

afterEach(() => {
	globalThis.fetch = realFetch;
});

describe("office store", () => {
	it("refreshes the roster snapshot over the office route and reports route failures", async () => {
		stubFetch(() => ({ status: 500, body: { message: "roster unavailable" } }));
		await useOfficeStore.getState().refresh();
		expect(calls).toEqual([{ method: "GET", path: "/api/office/snapshot", body: undefined }]);
		expect(useOfficeStore.getState().snapshot).toBeNull();
		expect(useOfficeStore.getState().error).toBe("roster unavailable");

		stubFetch(() => ({ body: { snapshot: { ...emptySnapshot, coworkers: [] } } }));
		await useOfficeStore.getState().refresh();
		expect(useOfficeStore.getState().error).toBeNull();
		expect(useOfficeStore.getState().snapshot).toEqual(emptySnapshot);

		useOfficeStore.setState({ error: "stale" });
		useOfficeStore.getState().applySnapshot({ ...emptySnapshot, huddles: [{ id: "h1", name: "Room", members: [] }] });
		expect(useOfficeStore.getState().error).toBeNull();
		expect(useOfficeStore.getState().snapshot?.huddles).toHaveLength(1);
	});

	it("applies huddle payloads and deltas, voices new lines and counts unread coworker messages", () => {
		const seen: OfficeHuddlePayload[] = [];
		const listener = (entry: OfficeHuddlePayload): void => {
			seen.push(entry);
		};
		officeHuddleListeners.add(listener);

		const full = payload("h1", [message("m1", "user", "hello room", 10)]);
		useOfficeStore.getState().applyHuddle(full);
		expect(seen).toEqual([full]);
		expect(useOfficeStore.getState().huddles.h1?.data.log.map((entry) => entry.id)).toEqual(["m1"]);

		// New coworker lines append, bump the epoch and mark the room unread (with a mention).
		useOfficeStore.getState().applyHuddleDelta({
			huddleId: "h1",
			epoch: 2,
			messages: [message("m2", "coworker", "on it", 20, "c1"), message("m3", "coworker", "@user done", 21, "c1")],
			working: { c1: true },
		});
		expect(useOfficeStore.getState().huddles.h1?.data.log.map((entry) => entry.id)).toEqual(["m1", "m2", "m3"]);
		expect(useOfficeStore.getState().huddles.h1?.data.epoch).toBe(2);
		expect(useOfficeReadStore.getState().unread.h1).toBe(2);
		expect(useOfficeReadStore.getState().mentions.h1).toBe(true);

		// A re-delivered line is dropped; a genuinely new one counts once.
		useOfficeStore.getState().applyHuddleDelta({
			huddleId: "h1",
			epoch: 3,
			messages: [message("m3", "coworker", "@user done", 21, "c1"), message("m4", "user", "thanks", 30)],
			working: {},
		});
		expect(useOfficeStore.getState().huddles.h1?.data.log.map((entry) => entry.id)).toEqual(["m1", "m2", "m3", "m4"]);
		expect(useOfficeReadStore.getState().unread.h1).toBe(2);

		// A room that was never loaded keeps its unread count but is not materialized.
		useOfficeStore.getState().applyHuddleDelta({
			huddleId: "cold",
			epoch: 1,
			messages: [message("x1", "coworker", "ping", 40, "c1")],
			working: {},
		});
		expect(useOfficeStore.getState().huddles.cold).toBeUndefined();
		expect(useOfficeReadStore.getState().unread.cold).toBe(1);

		officeHuddleListeners.delete(listener);
	});

	it("keeps a bounded activity ring buffer for the floor view", () => {
		for (let index = 0; index < 305; index += 1) useOfficeStore.getState().applyActivity(activityItem(index));
		const buffered = useOfficeStore.getState().activity;
		expect(buffered).toHaveLength(300);
		expect(buffered[0]?.at).toBe(5);
		expect(buffered.at(-1)?.at).toBe(304);
	});

	it("opens, sends, stops, deletes and answers through the office routes", async () => {
		const full = payload("h2", [message("m1", "user", "open", 10)]);
		stubFetch((call) => {
			if (call.path === "/api/office/huddles/h2") return { body: { payload: full } };
			if (call.path === "/api/office/huddles/h2/messages") {
				const text = (call.body as { readonly text: string }).text;
				return {
					body: {
						message: message("m2", "user", text, 20),
						payload: payload("h2", [...full.data.log, message("m2", "user", text, 20)]),
					},
				};
			}
			if (call.path === "/api/office/huddles/h2/stop") {
				const stopped = [...full.data.log, message("m3", "system", "Stopped.", 30)];
				return { body: { payload: payload("h2", stopped, { holds: { c1: 30 } }) } };
			}
			if (call.path === "/api/office/huddles/h2/messages/m2") {
				return { body: { removed: true, payload: payload("h2", [full.data.log[0]!]) } };
			}
			if (call.path === "/api/office/respond") return { body: { handled: true } };
			throw new Error(`unexpected ${call.method} ${call.path}`);
		});

		await useOfficeStore.getState().openHuddle("h2", "m1");
		expect(useOfficeStore.getState().openHuddleId).toBe("h2");
		expect(useOfficeStore.getState().focusMessageId).toBe("m1");
		expect(useOfficeStore.getState().huddles.h2?.data.log).toHaveLength(1);
		expect(useOfficeReadStore.getState().readAt.h2).toBeGreaterThan(0);

		useOfficeStore.getState().clearFocusMessage();
		expect(useOfficeStore.getState().focusMessageId).toBeNull();

		await useOfficeStore.getState().send("  hello there  ");
		expect(calls.at(-1)).toEqual({
			method: "POST",
			path: "/api/office/huddles/h2/messages",
			body: { text: "hello there" },
		});
		expect(useOfficeStore.getState().huddles.h2?.data.log.map((entry) => entry.id)).toEqual(["m1", "m2"]);

		// Blank sends do nothing; attachments alone are enough.
		const before = calls.length;
		await useOfficeStore.getState().send("   ");
		expect(calls).toHaveLength(before);
		await useOfficeStore.getState().send("", [{ name: "shot.png", kind: "image", data: "aGk=" }]);
		expect(calls.at(-1)?.body).toEqual({ text: "", images: [{ name: "shot.png", kind: "image", data: "aGk=" }] });

		await useOfficeStore.getState().stop();
		expect(calls.at(-1)).toEqual({ method: "POST", path: "/api/office/huddles/h2/stop", body: undefined });
		expect(useOfficeStore.getState().huddles.h2?.data.holds).toEqual({ c1: 30 });
		expect(useOfficeStore.getState().huddles.h2?.data.log.at(-1)?.text).toBe("Stopped.");

		await useOfficeStore.getState().deleteMessage("m2");
		expect(calls.at(-1)).toEqual({ method: "DELETE", path: "/api/office/huddles/h2/messages/m2", body: undefined });
		expect(useOfficeStore.getState().huddles.h2?.data.log.map((entry) => entry.id)).toEqual(["m1"]);

		await useOfficeStore.getState().respond("r1", "approve");
		expect(calls.at(-1)).toEqual({
			method: "POST",
			path: "/api/office/respond",
			body: { requestId: "r1", choice: "approve" },
		});

		// A failed route rejects with the reason the route reported.
		stubFetch(() => ({ status: 400, body: { message: "Message is empty" } }));
		await expect(useOfficeStore.getState().send("still text")).rejects.toThrow("Message is empty");

		// Closing the room skips the fetch entirely.
		const beforeClose = calls.length;
		await useOfficeStore.getState().openHuddle(null);
		expect(useOfficeStore.getState().openHuddleId).toBeNull();
		expect(calls).toHaveLength(beforeClose);
	});

	it("keeps the plain-text reason routes answer on failure", async () => {
		stubFetch(() => ({ status: 400, body: 'A coworker named "Atlas" already exists' }));
		expect(await platformRequest("POST", "/api/office/coworkers", { name: "Atlas" })).toEqual({
			status: 400,
			body: 'A coworker named "Atlas" already exists',
		});
	});
});

describe("office read pointers", () => {
	it("marks rooms unread until they are read", () => {
		const read = useOfficeReadStore.getState();
		expect(isHuddleUnread(200, { room: 100 }, 0, "room")).toBe(true);
		expect(isHuddleUnread(90, { room: 100 }, 0, "room")).toBe(false);
		expect(isHuddleUnread(undefined, { room: 100 }, 0, "room")).toBe(false);
		expect(isHuddleUnread(200, {}, 300, "room")).toBe(false);
		expect(isHuddleUnread(400, {}, 300, "room")).toBe(true);

		read.recordActivity("room", 2, false);
		read.recordActivity("room", 1, true);
		read.recordActivity("room", 0, false);
		expect(useOfficeReadStore.getState().unread.room).toBe(3);
		expect(useOfficeReadStore.getState().mentions.room).toBe(true);

		read.markRead("room", 600);
		expect(useOfficeReadStore.getState().unread.room).toBeUndefined();
		expect(useOfficeReadStore.getState().mentions.room).toBeUndefined();
		expect(useOfficeReadStore.getState().readAt.room).toBe(600);

		// The pointer never moves backwards.
		read.markRead("room", 200);
		expect(useOfficeReadStore.getState().readAt.room).toBe(600);
	});

	it("pins and unpins rooms", () => {
		useOfficeStore.getState().togglePinned("dm:c1");
		expect(useOfficeStore.getState().pinned).toEqual(["dm:c1"]);
		useOfficeStore.getState().togglePinned("h1");
		expect(useOfficeStore.getState().pinned).toEqual(["dm:c1", "h1"]);
		useOfficeStore.getState().togglePinned("dm:c1");
		expect(useOfficeStore.getState().pinned).toEqual(["h1"]);
	});
});
