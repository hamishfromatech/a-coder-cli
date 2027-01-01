// Stage the platform plugins beside the compiled engine binary (`dist/`).
//
// The server resolves its built-in plugin root as `plugins/` next to the
// executable (`builtInRoot()` in packages/platform/src/index.ts), so the
// archive ships that folder. The plugins that import the coding-agent
// (`@earendil-works/pi-coding-agent/...`) list it under `chord.external`:
// Chord keeps such an import external and the plugin worker answers it with
// Node resolution from the plugin's own folder (`createRequire` in
// packages/chord/src/node/plugins/evaluate.ts). The repository satisfies that
// through the workspace's root `node_modules`; the shipped engine has no such
// tree, so the engine package itself is linked under a `node_modules` beside
// the plugins, and each such plugin declares the dependency it resolves.
//
// Usage: node scripts/stage-binary-plugins.mjs   (run from packages/coding-agent)
//   stages into dist/ and links the engine package under dist/node_modules.
//   node scripts/stage-binary-plugins.mjs --out <dir>
//   stages plugins/ into a release archive dir (build-binaries.sh); no node_modules link: the engine registers
//   its own modules with the platform, which a compiled binary resolves before any on-disk lookup.

import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const source = resolve(here, "..", "platform", "plugins");
const engine = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const engineName = engine.name;

const args = process.argv.slice(2);
const outFlag = args.indexOf("--out");
const linkEngine = outFlag < 0;
const dist = linkEngine ? join(here, "dist") : resolve(args[outFlag + 1]);
if (linkEngine) {
	if (args.length > 0) throw new Error(`unknown arguments: ${args.join(" ")}`);
}

const plugins = join(dist, "plugins");
rmSync(plugins, { recursive: true, force: true });
cpSync(source, plugins, { recursive: true });

// Tests are not shipped; they are not loaded as plugins either way.
function pruneTests(dir) {
	for (const entry of entries(dir)) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "node_modules") {
				rmSync(path, { recursive: true, force: true });
				continue;
			}
			pruneTests(path);
		} else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
			rmSync(path, { force: true });
		}
	}
}

function entries(dir) {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

/** The scope folder of a package name (`@scope`), or `undefined` for an unscoped name. */
function scopeOf(name) {
	const slash = name.indexOf("/");
	return name.startsWith("@") && slash > 0 ? name.slice(0, slash) : undefined;
}

pruneTests(plugins);

if (linkEngine) {
	// Link the engine package where the plugins' workers can resolve it.
	const scope = join(dist, "node_modules", scopeOf(engineName) ?? "");
	rmSync(join(dist, "node_modules"), { recursive: true, force: true });
	mkdirSync(scope, { recursive: true });
	// A relative symlink keeps the archive relocatable (install dir is user-chosen).
	symlinkSync(join("..", "..", ".."), join(dist, "node_modules", engineName), "dir");
}

// Declare the dependency on each plugin that resolves the engine externally.
let declared = 0;
for (const entry of entries(plugins)) {
	if (!entry.isDirectory()) continue;
	const manifest = join(plugins, entry.name, "package.json");
	if (!existsSync(manifest)) continue;
	const pkg = JSON.parse(readFileSync(manifest, "utf8"));
	const external = pkg.chord?.external ?? [];
	if (!external.some((name) => name === engineName || name.startsWith(`${engineName}/`))) continue;
	pkg.dependencies ??= {};
	if (pkg.dependencies[engineName] === undefined) {
		pkg.dependencies[engineName] = engine.version;
		writeFileSync(manifest, `${JSON.stringify(pkg, null, "\t")}\n`);
		declared += 1;
	}
}

const shipped = entries(plugins).filter((e) => e.isDirectory()).length;
console.log(`staged ${shipped} plugins into ${plugins} (${declared} declared ${engineName})`);
if (linkEngine) {
	const link = join(dist, "node_modules", engineName);
	if (!existsSync(join(link, "package.json"))) {
		console.error(`${link} does not reach the engine package`);
		process.exit(1);
	}
}
