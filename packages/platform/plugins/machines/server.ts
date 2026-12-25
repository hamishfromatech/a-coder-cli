// Machine environments and port forwards. State lives in `<dataDir>/machines.json`. This device is always present;
// SSH and cloud machines are registered with host/user/port and carry See/Use/Work ticks. Port forwards map a machine
// port to a loopback URL the desktop/browser opens (built on the same local URL primitives as reach).

import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

type MachineKind = "local" | "ssh" | "cloud";
type Ticks = { see: boolean; use: boolean; work: boolean };
type Machine = {
	id: string;
	name: string;
	kind: MachineKind;
	host?: string;
	user?: string;
	port?: number;
	ticks: Ticks;
	createdAt: number;
};
type Forward = {
	id: string;
	machine: string;
	remotePort: number;
	localPort: number;
	url: string;
	enabled: boolean;
	createdAt: number;
};
type Store = { machines: Machine[]; forwards: Forward[] };

const LOCAL: Machine = {
	id: "local",
	name: "This device",
	kind: "local",
	ticks: { see: true, use: true, work: true },
	createdAt: 0,
};

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}
function statusError(message: string, status: number): Error {
	return Object.assign(new Error(message), { status });
}
async function readStore(dataDir: string): Promise<Store> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, "machines.json"), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const record = parsed as { readonly machines?: unknown; readonly forwards?: unknown };
			return {
				machines: Array.isArray(record.machines) ? (record.machines as Machine[]) : [],
				forwards: Array.isArray(record.forwards) ? (record.forwards as Forward[]) : [],
			};
		}
	} catch {
		// missing or corrupt store starts empty
	}
	return { machines: [], forwards: [] };
}
async function writeStore(dataDir: string, store: Store): Promise<void> {
	const path = join(dataDir, "machines.json");
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}
function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const explicit =
				typeof (error as { readonly status?: unknown } | null)?.status === "number"
					? (error as { readonly status: number }).status
					: undefined;
			return { kind: "error", status: explicit ?? (message === "not found" ? 404 : 400), message };
		}
	};
}
function checkPort(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65_535) {
		throw new Error(`${label} must be a port number between 1 and 65535`);
	}
	return value;
}

export default defineFacet((_host, self) => {
	let queue: Promise<unknown> = Promise.resolve();
	const mutate = async <T>(dataDir: string, change: (store: Store) => T | Promise<T>): Promise<T> => {
		const run = queue.then(async () => {
			const store = await readStore(dataDir);
			const result = await change(store);
			await writeStore(dataDir, store);
			return result;
		});
		queue = run.then(
			() => undefined,
			() => undefined,
		);
		return await run;
	};
	const dataDirOf = async (ctx: Parameters<HttpRoute>[1]): Promise<string> => (await ctx.get(AppInfo, {})).dataDir.value;
	const allMachines = (store: Store): Machine[] => [LOCAL, ...store.machines];

	self.contribute(Http, {
		routes: {
			"GET /api/machines": route(async (_request, ctx) => {
				const store = await readStore(await dataDirOf(ctx));
				return { kind: "json", value: { machines: allMachines(store) } as unknown as JsonValue };
			}),
			"POST /api/machines": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const kind: MachineKind = body.kind === "cloud" ? "cloud" : "ssh";
				if (typeof body.name !== "string" || body.name.trim() === "") throw new Error("name must not be empty");
				const name = body.name.trim().slice(0, 120);
				const host = typeof body.host === "string" && body.host.trim() !== "" ? body.host.trim().slice(0, 255) : undefined;
				if (kind !== "cloud" && host === undefined) throw new Error("host is required for an SSH machine");
				const machine: Machine = {
					id: randomUUID(),
					name,
					kind,
					...(host === undefined ? {} : { host }),
					...(typeof body.user === "string" && body.user.trim() !== "" ? { user: body.user.trim().slice(0, 120) } : {}),
					...(body.port === undefined ? {} : { port: checkPort(body.port, "port") }),
					ticks: { see: true, use: true, work: true },
					createdAt: Date.now(),
				};
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (store) => {
					store.machines.push(machine);
				});
				return { kind: "json", value: { machine } as unknown as JsonValue };
			}),
			"PATCH /api/machines/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const id = request.params.id ?? "";
				if (id === "local") throw statusError("the local machine is fixed", 400);
				const dataDir = await dataDirOf(ctx);
				const machine = await mutate(dataDir, (store) => {
					const found = store.machines.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					if (body.name !== undefined) {
						if (typeof body.name !== "string" || body.name.trim() === "") throw new Error("name must not be empty");
						found.name = body.name.trim().slice(0, 120);
					}
					if (body.host !== undefined) {
						if (typeof body.host !== "string" || body.host.trim() === "") throw new Error("host must not be empty");
						found.host = body.host.trim().slice(0, 255);
					}
					if (body.port !== undefined) found.port = checkPort(body.port, "port");
					return { ...found };
				});
				return { kind: "json", value: { machine } as unknown as JsonValue };
			}),
			"DELETE /api/machines/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				if (id === "local") throw statusError("the local machine is fixed", 400);
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (store) => {
					if (!store.machines.some((entry) => entry.id === id)) throw statusError("not found", 404);
					store.machines = store.machines.filter((entry) => entry.id !== id);
					store.forwards = store.forwards.filter((entry) => entry.machine !== id);
				});
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/machines/:id/ticks": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const store = await readStore(await dataDirOf(ctx));
				const machine = allMachines(store).find((entry) => entry.id === id);
				if (machine === undefined) throw statusError("not found", 404);
				return { kind: "json", value: { ticks: machine.ticks, machine: machine.id } };
			}),
			"PUT /api/machines/:id/ticks": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const id = request.params.id ?? "";
				if (id === "local") throw statusError("the local machine's ticks are fixed", 400);
				for (const key of ["see", "use", "work"] as const) {
					if (body[key] !== undefined && typeof body[key] !== "boolean") throw new Error(`${key} must be a boolean`);
				}
				const dataDir = await dataDirOf(ctx);
				const ticks = await mutate(dataDir, (store) => {
					const found = store.machines.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					found.ticks = {
						see: typeof body.see === "boolean" ? body.see : found.ticks.see,
						use: typeof body.use === "boolean" ? body.use : found.ticks.use,
						work: typeof body.work === "boolean" ? body.work : found.ticks.work,
					};
					return found.ticks;
				});
				return { kind: "json", value: { ticks, machine: id } };
			}),
			"GET /api/forwards": route(async (request, ctx) => {
				const store = await readStore(await dataDirOf(ctx));
				const machine = (request.query.get("machine") ?? "").trim();
				const forwards = machine === "" ? store.forwards : store.forwards.filter((entry) => entry.machine === machine);
				return { kind: "json", value: { forwards } as unknown as JsonValue };
			}),
			"POST /api/forwards": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const machineId = typeof body.machine === "string" ? body.machine : "";
				const remotePort = checkPort(body.remotePort, "remotePort");
				const dataDir = await dataDirOf(ctx);
				const forward = await mutate(dataDir, (store) => {
					const machine = allMachines(store).find((entry) => entry.id === machineId);
					if (machine === undefined) throw statusError("not found", 404);
					const used = new Set(store.forwards.map((entry) => entry.localPort));
					let localPort = body.localPort === undefined ? 20_000 + used.size : checkPort(body.localPort, "localPort");
					while (used.has(localPort)) localPort += 1;
					if (localPort > 65_535) throw new Error("no free local port");
					const created: Forward = {
						id: randomUUID(),
						machine: machineId,
						remotePort,
						localPort,
						url: `http://127.0.0.1:${localPort}`,
						enabled: true,
						createdAt: Date.now(),
					};
					store.forwards.push(created);
					return created;
				});
				return { kind: "json", value: { forward } as unknown as JsonValue };
			}),
			"POST /api/forwards/:id/toggle": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.enabled !== "boolean") throw new Error("enabled must be a boolean");
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				const forward = await mutate(dataDir, (store) => {
					const found = store.forwards.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					found.enabled = body.enabled as boolean;
					return { ...found };
				});
				return { kind: "json", value: { forward } as unknown as JsonValue };
			}),
			"DELETE /api/forwards/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (store) => {
					if (!store.forwards.some((entry) => entry.id === id)) throw statusError("not found", 404);
					store.forwards = store.forwards.filter((entry) => entry.id !== id);
				});
				return { kind: "json", value: { deleted: true } };
			}),
		},
	});
});
