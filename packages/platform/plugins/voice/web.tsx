// The Voice plugin's web facet: the right-sidebar voice-call panel. Voice engine, audio capture and screen sharing
// stay host services (they are also used by the composer, Esc-to-hang-up and the session event pipeline); this facet
// owns the panel UI and the call-active tab indicator.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { useVoiceCallStore } from "@a-coder/desktop-host";
import { PhoneCall } from "lucide-react";
import { VoicePanel } from "./VoicePanel.tsx";

function VoiceIndicator() {
	const active = useVoiceCallStore((s) => s.active);
	return active ? <span className="h-1 w-1 rounded-full bg-rose-400" /> : null;
}

export default defineFacet((_host, self) => {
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
