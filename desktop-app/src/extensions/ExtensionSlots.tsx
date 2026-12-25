import type { ComposerPartProps, SessionPartProps, WebComponent } from "./contracts.ts";
import {
	useCodingRailSections,
	useComposerParts,
	useSessionParts,
	useTitleBarItems,
} from "./ExtensionProvider.tsx";

/** Title bar controls contributed through `TitleBarItems`; renders nothing while none exist. */
export function ExtensionTitleBarSlot({
	slot,
	session,
	workspace,
}: {
	slot: "start" | "end";
	session?: string;
	workspace?: string;
}) {
	const items = useTitleBarItems(slot);
	if (items.length === 0) return null;
	return (
		<div className="flex h-full shrink-0 items-center gap-0.5" data-extension-titlebar-slot={slot}>
			{items.map(({ value, plugin }) => {
				const Component = value.component;
				return (
					<span key={`${plugin}:${value.id}`} data-extension-titlebar-item={value.id}>
						<Component session={session} workspace={workspace} />
					</span>
				);
			})}
		</div>
	);
}

/** Coding rail header/body sections contributed through `CodingRailSections`. */
export function ExtensionRailSlot({ slot, root }: { slot: "header" | "body"; root: string }) {
	const sections = useCodingRailSections(slot);
	if (sections.length === 0) return null;
	return (
		<div className={slot === "header" ? "flex flex-col gap-px" : "flex flex-col gap-2"} data-extension-rail-slot={slot}>
			{sections.map(({ value, plugin }) => {
				const Component = value.component;
				return (
					<section key={`${plugin}:${value.part}`} data-extension-rail-section={value.part}>
						{value.slot === "body" && value.title !== undefined && (
							<div className="mb-1 px-2 font-mono text-4xs uppercase tracking-[0.18em] text-pi-text-faint">
								{value.title}
							</div>
						)}
						<Component root={root} model={{}} />
					</section>
				);
			})}
		</div>
	);
}

/** Session header items contributed through `SessionParts`. */
export function ExtensionSessionHeaderSlot({ session }: { session: string }) {
	const parts = useSessionParts("header");
	if (parts.length === 0) return null;
	return (
		<div className="flex shrink-0 items-center gap-1" data-extension-session-header>
			{parts.map(({ value, plugin }) => {
				if (value.slot !== "header") return null;
				const Component = value.component as WebComponent<SessionPartProps>;
				return (
					<span key={`${plugin}:${value.part}`} data-extension-session-part={value.part}>
						<Component session={session} />
					</span>
				);
			})}
		</div>
	);
}

/** Composer controls/footer/below parts contributed through `ComposerParts`. */
export function ExtensionComposerSlot({
	slot,
	session,
	text,
}: {
	slot: "controls" | "footer" | "below";
	session?: string;
	text?: string;
}) {
	const parts = useComposerParts(slot);
	const usable = parts.filter(({ value }) => value.slot === slot);
	if (usable.length === 0) return null;
	return (
		<div className="flex items-center gap-1" data-extension-composer-slot={slot}>
			{usable.map(({ value, plugin }) => {
				const Component = value.component as WebComponent<ComposerPartProps>;
				return <Component key={`${plugin}:${value.part}`} session={session} text={text} />;
			})}
		</div>
	);
}
