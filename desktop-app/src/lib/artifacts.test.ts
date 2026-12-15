import { describe, expect, it } from "vitest";

import {
	absoluteArtifactPath,
	artifactKindOfPath,
	artifactPathFromToolCall,
	isArtifactPath,
	workspaceRelativePath,
} from "./artifacts";

describe("artifactKindOfPath", () => {
	it("recognises the kinds worth opening a pane for", () => {
		expect(artifactKindOfPath("site/index.html")).toBe("html");
		expect(artifactKindOfPath("logo.svg")).toBe("svg");
		expect(artifactKindOfPath("render.png")).toBe("image");
		expect(artifactKindOfPath("clip.mp4")).toBe("video");
		expect(artifactKindOfPath("voice.mp3")).toBe("audio");
		expect(artifactKindOfPath("report.pdf")).toBe("pdf");
		expect(artifactKindOfPath("rows.csv")).toBe("csv");
	});

	it("ignores source and documents, which get a diff card instead", () => {
		expect(artifactKindOfPath("src/app.tsx")).toBeNull();
		expect(artifactKindOfPath("README.md")).toBeNull();
		expect(artifactKindOfPath("diagram.mmd")).toBeNull();
		expect(artifactKindOfPath("")).toBeNull();
		expect(artifactKindOfPath(undefined)).toBeNull();
	});

	it("is case-insensitive about extensions", () => {
		expect(artifactKindOfPath("SCREENSHOT.PNG")).toBe("image");
		expect(artifactKindOfPath("Page.HTML")).toBe("html");
	});
});

describe("artifactPathFromToolCall", () => {
	it("reads the path of a writing tool", () => {
		expect(artifactPathFromToolCall("write", { path: "out/chart.png" })).toBe("out/chart.png");
		expect(artifactPathFromToolCall("edit", { path: "site/index.html", edits: [] })).toBe("site/index.html");
	});

	it("returns nothing for other tools, or for a source file", () => {
		expect(artifactPathFromToolCall("bash", { path: "out/chart.png" })).toBeNull();
		expect(artifactPathFromToolCall("write", { path: "src/main.ts" })).toBeNull();
		expect(artifactPathFromToolCall("write", {})).toBeNull();
		expect(artifactPathFromToolCall("write", undefined)).toBeNull();
	});
});

describe("absoluteArtifactPath", () => {
	it("joins a relative path onto the cwd", () => {
		expect(absoluteArtifactPath("/w/proj", "out/a.png")).toBe("/w/proj/out/a.png");
		// A trailing separator on the cwd must not double up.
		expect(absoluteArtifactPath("/w/proj/", "out/a.png")).toBe("/w/proj/out/a.png");
	});

	it("leaves absolute paths alone, including Windows ones", () => {
		expect(absoluteArtifactPath("/w/proj", "/tmp/a.png")).toBe("/tmp/a.png");
		expect(absoluteArtifactPath("C:\\w", "D:\\out\\a.png")).toBe("D:\\out\\a.png");
	});

	it("follows the cwd's separator style", () => {
		expect(absoluteArtifactPath("C:\\w\\proj", "out\\a.png")).toBe("C:\\w\\proj\\out\\a.png");
	});

	it("returns the path unchanged when there is no cwd", () => {
		expect(absoluteArtifactPath(null, "out/a.png")).toBe("out/a.png");
	});
});

describe("workspaceRelativePath", () => {
	it("produces the form ArtifactViewer wants", () => {
		expect(workspaceRelativePath("/w/proj", "/w/proj/out/a.png")).toBe("out/a.png");
	});

	it("returns null outside the workspace, so the pane is not pointed at a miss", () => {
		expect(workspaceRelativePath("/w/proj", "/tmp/a.png")).toBeNull();
		// A sibling that merely shares a prefix is still outside.
		expect(workspaceRelativePath("/w/proj", "/w/proj-other/a.png")).toBeNull();
	});

	it("handles Windows paths and case-insensitive separators", () => {
		expect(workspaceRelativePath("C:\\w\\proj", "C:/w/proj/out/a.png")).toBe("out/a.png");
	});
});

describe("isArtifactPath", () => {
	it("is the predicate the pipeline branches on", () => {
		expect(isArtifactPath("out/a.webm")).toBe(true);
		expect(isArtifactPath("out/a.ts")).toBe(false);
	});
});
