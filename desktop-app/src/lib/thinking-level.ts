/** Human-readable label for an engine/worker thinking level. */
export function thinkingLevelLabel(level: string | null | undefined): string {
	switch (level) {
		case "off":
			return "Off";
		case "minimal":
			return "Minimal";
		case "low":
			return "Low";
		case "medium":
			return "Medium";
		case "high":
			return "High";
		case "xhigh":
		case "max":
			return "Max";
		default:
			return level ?? "";
	}
}
