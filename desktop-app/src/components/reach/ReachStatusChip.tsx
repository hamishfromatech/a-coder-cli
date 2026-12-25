import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { platformReachStatus, type PlatformReachStatus } from "../../lib/platform-server.ts";
import { useUiStore } from "../../stores/ui-store.ts";

/** Title-bar chip shown when an external reach provider is active; opens the Roam & Share sheet. */
export function ReachStatusChip() {
	const [statuses, setStatuses] = useState<readonly PlatformReachStatus[]>([]);
	const setRightSidebarTab = useUiStore((state) => state.setRightSidebarTab);
	const setRightSidebarOpen = useUiStore((state) => state.setRightSidebarOpen);

	useEffect(() => {
		let alive = true;
		const load = () => {
			void platformReachStatus()
				.then((list) => {
					if (alive) setStatuses(list);
				})
				.catch(() => undefined);
		};
		load();
		const timer = setInterval(load, 15_000);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, []);

	const active = statuses.find((status) => status.id !== "local" && status.active);
	if (active === undefined) return null;
	return (
		<button
			type="button"
			data-reach-chip
			onClick={() => {
				setRightSidebarTab("share");
				setRightSidebarOpen(true);
			}}
			title={`Reach active: ${active.title}${active.baseUrl ? ` (${active.baseUrl})` : ""}`}
			className="mr-1 flex h-6 items-center gap-1 rounded-pi-md border border-pi-success/40 bg-pi-success/10 px-1.5 text-3xs text-pi-success transition-hover hover:bg-pi-success/20 focus-visible:shadow-focus focus-visible:outline-none"
		>
			<Globe className="h-3 w-3" aria-hidden />
			<span>{active.id === "tailscale" ? "Tailscale" : "Cloudflare"}</span>
		</button>
	);
}
