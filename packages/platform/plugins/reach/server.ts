// The reach plugin's server facet: owns the writable `hosts` contribution to Chord's Http registry. The platform
// server calls `allow({ hosts })` whenever Tailscale or Cloudflare Tunnel becomes active/inactive, so requests
// through a tunnel's public host are admitted and stop being admitted when the tunnel closes.

import { defineFacet, ReachHost } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpContribution } from "@earendil-works/a-coder-platform/v1/server";

export default defineFacet((host) => {
	host.serve(ReachHost, (_params, self) => {
		const allowed = self.writable<HttpContribution>({ hosts: [] });
		self.contribute(Http, allowed);
		return {
			allow: async ({ hosts }) => {
				allowed.set({ hosts: [...hosts] });
				return null;
			},
		};
	});
});
