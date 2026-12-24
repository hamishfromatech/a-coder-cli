import { type ClientIdentity, PI_ATTRIBUTION } from "@earendil-works/pi-ai";
import { VERSION } from "../config.ts";

/**
 * How a-coder-cli's requests identify it to providers: a detailed `User-Agent` with its version, and attribution to
 * a-coder-cli as a CLI agent.
 */
export function getClientIdentity(): ClientIdentity {
	return {
		userAgent: "detailed",
		version: VERSION,
		attribution: PI_ATTRIBUTION,
	};
}
