// The Voice plugin's web facet: the right-sidebar voice-call panel. The call loop, its store, the speech provider
// calls and the session interaction all live in this plugin (server routes over platform APIs); the panel only borrows
// the shell's pure UI primitives.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { PhoneCall } from "lucide-react";
import { voiceCall } from "./call.ts";
import { useVoiceCallStore } from "./store.ts";
import { VoicePanel } from "./VoicePanel.tsx";

function VoiceIndicator() {
	const active = useVoiceCallStore((s) => s.active);
	return active ? <span className="h-1 w-1 rounded-full bg-rose-400" /> : null;
}

export default defineFacet((_host, self) => {
	// Other plugins (Office huddles) stop the standalone voice call before starting their own audio loop.
	window.addEventListener("a-coder:voice-stop", (event) => {
		const detail = (event as CustomEvent<{ readonly done?: () => void }>).detail;
		void voiceCall.stop().finally(() => detail?.done?.());
	});
	rightSidebarPanel(self, {
		id: "voice",
		title: "Voice call",
		short: "Voice",
		icon: PhoneCall,
		order: 70,
		indicator: VoiceIndicator,
		component: VoicePanel,
	});
});
