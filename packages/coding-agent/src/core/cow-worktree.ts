/**
 * Copy-on-write cloning of a worktree's gitignored state, so an agent worktree comes with the
 * environment the agent needs to run anything.
 *
 * Adapted from Void's `packages/cow-worktree` (MIT, Glass Devtools, Inc.,
 * https://github.com/voideditor/void). `git worktree add` is quick and exact for tracked
 * files, but it copies none of the gitignored state (node_modules, .env, build caches), so an
 * isolated agent has to reinstall and rebuild before it can do anything. Cloning that state
 * instead shares data blocks with the source until either side writes, so a 68k-file
 * node_modules lands in about a second on almost no extra disk.
 *
 * The clone has to be one syscall per entry, not one per file: `cp -c` (and any per-file
 * copyfile) costs ~125µs a file where cloning a whole directory costs microseconds, which is
 * the difference between a second and ten. So:
 *
 *   - macOS: `clonefile(2)` on the entry. Node has no binding for it and no native modules are
 *     shipped, so it goes through Python's ctypes (the same `python3` the built-in MCP servers
 *     and local TTS already use). No python3, no clone.
 *   - Linux: `cp --reflink=always` (FICLONE); Linux has no directory clone, but per-file
 *     reflink is cheap there.
 *   - Windows (NTFS; ReFS Dev Drives aside): no clone.
 *
 * Anywhere it cannot clone, the caller simply leaves the worktree without the ignored state,
 * exactly as before.
 */

import { execFile } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * `clonefile(2)` one path (file, symlink or whole directory tree) onto a path that does not
 * exist. Exits 3 when the filesystem cannot clone (EXDEV 18 across volumes, ENOTSUP 45), so
 * the caller can tell "not here" from "broken".
 */
const CLONEFILE = `
import ctypes, os, sys
libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
libc.clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
libc.clonefile.restype = ctypes.c_int
code = libc.clonefile(os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), 0x0001)
if code != 0:
    errno = ctypes.get_errno()
    sys.stderr.write("clonefile failed: errno %d\\n" % errno)
    sys.exit(3 if errno in (18, 45) else 1)
`;

/** Thrown when this platform or filesystem cannot clone: the caller leaves the state out. */
class CloneUnavailable extends Error {}

interface CloneResult {
	/** How many entries were cloned. */
	readonly cloned: number;
	/** Why cloning stopped before finishing, if it did. */
	readonly reason?: string;
}

async function run(
	command: string,
	args: readonly string[],
): Promise<{ readonly code: number; readonly stderr: string }> {
	try {
		await execFileAsync(command, args as string[], { maxBuffer: 16 * 1024 * 1024, windowsHide: true });
		return { code: 0, stderr: "" };
	} catch (error: unknown) {
		const e = error as NodeJS.ErrnoException & { readonly stderr?: string };
		return {
			code: typeof e?.code === "number" ? e.code : 127,
			stderr: e?.stderr?.trim() || e?.message || String(error),
		};
	}
}

/** Clone one entry (a file, symlink or whole tree) by copy-on-write, into a path that does not exist. */
async function cloneEntry(source: string, dest: string): Promise<void> {
	if (process.platform === "darwin") {
		const result = await run("python3", ["-c", CLONEFILE, source, dest]);
		if (result.code !== 0) throw new CloneUnavailable(result.stderr || `clonefile exited ${result.code}`);
		return;
	}
	if (process.platform === "linux") {
		const result = await run("cp", ["--reflink=always", "-a", "--", source, dest]);
		if (result.code !== 0) throw new CloneUnavailable(result.stderr || `cp exited ${result.code}`);
		return;
	}
	throw new CloneUnavailable(`${process.platform} has no copy-on-write clone here`);
}

/**
 * Clone `names` (each relative to `source`) into `dest`, one copy-on-write clone per entry.
 * An entry `dest` already holds is left alone, so this never overwrites what git checked out.
 */
export async function cloneEntries(source: string, dest: string, names: readonly string[]): Promise<CloneResult> {
	let cloned = 0;
	for (const name of names) {
		const from = path.join(source, name);
		const to = path.join(dest, name);
		if (
			await stat(to).then(
				() => true,
				() => false,
			)
		) {
			continue;
		}
		try {
			await mkdir(path.dirname(to), { recursive: true });
			await cloneEntry(from, to);
			cloned += 1;
		} catch (error: unknown) {
			const reason =
				error instanceof CloneUnavailable ? error.message : error instanceof Error ? error.message : String(error);
			return { cloned, reason };
		}
	}
	return { cloned };
}
