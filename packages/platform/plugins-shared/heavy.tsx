// Heavy UI components are provided by the page host (desktop or PWA) as part of `@a-coder/plugin-ui`; these
// declarations give plugin bundles and the Node typecheck the component contracts.

import type { ComponentType, CSSProperties, ReactNode } from "react";

export interface OfficeFace {
	color?: string;
	shape: "circle" | "hexagon" | "squircle" | "triangle" | "drop" | "cloud";
	image?: string;
}

export interface OfficeCoworkerInfo {
	id: string;
	name: string;
	handle: string;
	title?: string;
	face: OfficeFace;
}

export interface OfficeActivityItem {
	coworkerId: string;
	kind: "turn_start" | "tool_start" | "tool_end" | "speaking" | "turn_end" | "error";
	toolName?: string;
	text?: string;
	at: number;
}

export interface OfficeRoomMessage {
	id: string;
	at: number;
	kind: "user" | "coworker" | "system";
	coworkerId?: string;
	text: string;
}

export interface VirtualOfficeFeed {
	coworkers: OfficeCoworkerInfo[];
	activity: OfficeActivityItem[];
	roomLog: OfficeRoomMessage[];
	roomRunning: boolean;
	roomMembers: string[];
	roomName?: string;
	roomId?: string;
}

export interface OfficeViewProps {
	feed: VirtualOfficeFeed;
	theme?: "dark" | "light";
	className?: string;
	style?: CSSProperties;
	view?: "2d" | "3d";
	onViewChange?: (view: "2d" | "3d") => void;
	onCoworkerClick?: (coworkerId: string) => void;
	onHuddleClick?: (huddleId: string) => void;
}

export interface MarkdownTextContentProps {
	text: string;
	isRunning: boolean;
	containerClassName?: string;
	containerProps?: { readonly className?: string; readonly children?: ReactNode };
}

export interface PdfJsPreviewProps {
	fullPath: string;
	onOpenExternal?: () => void;
}

export interface SyntaxHighlighterProps {
	language?: string;
	style?: unknown;
	showLineNumbers?: boolean;
	lineNumberStyle?: CSSProperties;
	customStyle?: CSSProperties;
	codeTagProps?: { readonly style?: CSSProperties };
	children?: ReactNode;
}

function hostOnly(name: string): never {
	throw new Error(`${name} is provided by the page host`);
}

export const OfficeView: ComponentType<OfficeViewProps> = () => hostOnly("OfficeView");
export const MarkdownTextContent: ComponentType<MarkdownTextContentProps> = () => hostOnly("MarkdownTextContent");
export const MermaidPreview: ComponentType<{ readonly code: string }> = () => hostOnly("MermaidPreview");
export const PdfJsPreview: ComponentType<PdfJsPreviewProps> = () => hostOnly("PdfJsPreview");
export const SyntaxHighlighter: ComponentType<SyntaxHighlighterProps> = () => hostOnly("SyntaxHighlighter");
export const oneLight: Record<string, unknown> = {};
export const vscDarkPlus: Record<string, unknown> = {};
