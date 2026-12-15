import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { builtinDecisionsModels } from "../../ai/src/providers/all.ts";
import { loadSkills, rankSkills } from "../src/core/skills.ts";
import { decideSkillTriage } from "../src/core/skills-triage.ts";

const AGENT_DIR = join(homedir(), ".a-coder", "cli", "agent");
// This script lives in packages/coding-agent/scripts; the library it evaluates is next door.
const bundled = join(import.meta.dirname, "..", "skills");

const loaded = loadSkills({ cwd: homedir(), agentDir: AGENT_DIR, skillPaths: [bundled], includeDefaults: true });
const skills = loaded.skills;
const duplicates = loaded.diagnostics.filter((entry) => entry.message.includes("same content"));
console.log(`skills loaded: ${skills.length}  (duplicates collapsed: ${duplicates.length})`);

// Fixtures use skills that exist in this library, with briefs the agents actually get.
const FIXTURES = [
	{ brief: "Generate 20 scroll-stopping hooks for the new ad.", expect: "hormozi-hooks" },
	{ brief: "Find the market for this offer and validate demand before we build.", expect: "market-research" },
	{ brief: "How should we price the new coaching program?", expect: "pricing-strategy" },
	// ponytail-review, not qa-review: qa-review is the Blender asset QA gate.
	{ brief: "Review this change for quality and bugs before it merges.", expect: "ponytail-review" },
	{ brief: "Spin up a new agent on the Paperclip board for the podcast.", expect: "paperclip-create-agent" },
	{ brief: "Write landing page copy for the new product launch.", expect: "landing-page-copy" },
	{ brief: "Turn this raw idea into a productised offer.", expect: "productize" },
	{ brief: "Make the offer sound worth it by stacking the bonuses.", expect: "bonus-stack" },
];

let inTop5 = 0;
let inShortlist = 0;
for (const fixture of FIXTURES) {
	const ranked = rankSkills(skills as never, fixture.brief, 24);
	const position = ranked.findIndex((entry: { skill: { name: string } }) => entry.skill.name === fixture.expect);
	if (position >= 0) inShortlist += 1;
	if (position >= 0 && position < 5) inTop5 += 1;
	console.log(
		`rank  ${fixture.expect.padEnd(24)} pos=${position < 0 ? "miss" : position + 1}  bm25top3=${ranked
			.slice(0, 3)
			.map((entry: { skill: { name: string } }) => entry.skill.name)
			.join(",")}`,
	);
}
console.log(`\nBM25 recall: top-5 ${inTop5}/${FIXTURES.length}, top-24 ${inShortlist}/${FIXTURES.length}\n`);

let auth: Record<string, { key?: string }> | undefined;
try {
	auth = JSON.parse(readFileSync(join(AGENT_DIR, "auth.json"), "utf8"));
} catch {
	// No CLI sign-in on this machine; the environment variable is the fallback.
}
process.env.OLLAMA_API_KEY ??= auth?.["ollama-cloud"]?.key ?? auth?.ollama?.key;

const models = builtinDecisionsModels();
await models.refresh().catch(() => {});
const model = models.getModel("ollama-cloud", "clef:27b") ?? models.getModels("ollama-cloud")[0];
if (!model) {
	throw new Error(`no ollama-cloud decision model; have ${models.getModels().map((m) => `${m.provider}/${m.id}`).join(",")}`);
}
console.log(`decision model: ${model.provider}/${model.id}\n`);

async function evaluate(strategy: "choice" | "noul"): Promise<void> {
	let hit = 0;
	const rows: string[] = [];
	for (const fixture of FIXTURES) {
		const started = Date.now();
		const result = await decideSkillTriage(
			{ requestText: fixture.brief, skills: skills as never, inject: 2, strategy },
			models,
			model as never,
		);
		const names = result.inject.map((skill) => skill.name);
		const ok = names.includes(fixture.expect);
		if (ok) hit += 1;
		rows.push(
			`${ok ? "PASS" : "FAIL"}  ${fixture.expect.padEnd(24)} got=${names.join(",").padEnd(40)} src=${result.source} p=${(result.confidence ?? 0).toFixed(2)} ${Date.now() - started}ms${result.reason ? ` (${result.reason})` : ""}`,
		);
	}
	console.log(`--- strategy=${strategy}: ${hit}/${FIXTURES.length}`);
	console.log(rows.join("\n"));
	console.log();
}

for (const strategy of ["choice", "noul"] as const) {
	try {
		await evaluate(strategy);
	} catch (error) {
		console.log(`strategy=${strategy} failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}
