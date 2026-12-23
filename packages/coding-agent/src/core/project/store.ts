/** Project state on disk: `<projectsDir>/<id>/{meta.json,plan.md,durable/}`. */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectRecord } from "./types.ts";

/** Filesystem-safe project id. */
export function sanitizeProjectId(value: string): string {
	return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "project";
}

export class ProjectStore {
	readonly rootDir: string;

	constructor(rootDir: string) {
		this.rootDir = rootDir;
	}

	projectDir(id: string): string {
		return join(this.rootDir, sanitizeProjectId(id));
	}

	metaPath(id: string): string {
		return join(this.projectDir(id), "meta.json");
	}

	planPath(id: string): string {
		return join(this.projectDir(id), "plan.md");
	}

	/** Durable conversation storage directory for the project. */
	durableDir(id: string): string {
		return join(this.projectDir(id), "durable");
	}

	create(record: ProjectRecord, plan?: string): ProjectRecord {
		const dir = this.projectDir(record.id);
		mkdirSync(dir, { recursive: true });
		if (plan !== undefined) writeFileSync(this.planPath(record.id), plan, "utf8");
		this.save(record);
		return record;
	}

	save(record: ProjectRecord): void {
		record.updatedAt = Date.now();
		const path = this.metaPath(record.id);
		mkdirSync(this.projectDir(record.id), { recursive: true });
		const temp = `${path}.${process.pid}.tmp`;
		writeFileSync(temp, `${JSON.stringify(record, null, "\t")}\n`, "utf8");
		renameSync(temp, path);
	}

	get(id: string): ProjectRecord | undefined {
		const path = this.metaPath(id);
		if (!existsSync(path)) return undefined;
		try {
			return JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
		} catch {
			return undefined;
		}
	}

	list(): ProjectRecord[] {
		let names: string[];
		try {
			names = readdirSync(this.rootDir);
		} catch {
			return [];
		}
		const records: ProjectRecord[] = [];
		for (const name of names) {
			const record = this.get(name);
			if (record) records.push(record);
		}
		records.sort((a, b) => b.updatedAt - a.updatedAt);
		return records;
	}

	remove(id: string): boolean {
		const dir = this.projectDir(id);
		if (!existsSync(dir)) return false;
		rmSync(dir, { recursive: true, force: true });
		return true;
	}
}
