// The `@a-coder/desktop-host` bridge module: legacy desktop capabilities that migrated plugin web facets still need
// while fork features move out of the shell. Plugin facets import this specifier; the web-facet loader hands them this
// module object at runtime. New plugin code should prefer platform contracts (`@earendil-works/a-coder-platform/v1`).

import * as rpc from "../lib/rpc.ts";
import { convertFileSrc } from "@tauri-apps/api/core";
import oneLight from "react-syntax-highlighter/dist/esm/styles/prism/one-light";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import { PrismLight } from "react-syntax-highlighter";

export { rpc };
export { fileInfo, indexWorkspaceFiles } from "../lib/rpc.ts";
export { convertFileSrc, PrismLight as SyntaxHighlighter, oneLight, vscDarkPlus };
export type {
	CronCatchUpPolicy,
	CronConcurrencyPolicy,
	CronEnvSpec,
	CronEventTrigger,
	CronJob,
	CronJobRevision,
	CronRun,
	CronVariable,
	GitFileChange,
	LearnLessonSummary,
	BackgroundProcessRecord,
	BackgroundProcessStatus,
	SubAgentRecord,
	SubAgentTimelineEvent,
	WorkflowRunSummary,
	OpenTerminalContainerInfo,
	OpenTerminalDockerStatus,
	OpenTerminalFeatures,
	OpenTerminalStatus,
	OfficeActivityItem,
	OfficeAttachment,
	OfficeCoworker,
	OfficeCoworkerDetails,
	OfficeCoworkerInput,
	OfficeCoworkerStatus,
	OfficeErrand,
	OfficeErrandInput,
	OfficeFace,
	OfficeHuddleData,
	OfficeHuddleInput,
	OfficeHuddlePayload,
	OfficeHuddleSummary,
	OfficeMessage,
	OfficeMessageAuthor,
	OfficePrompt,
	OfficeSearchHit,
	OfficeSnapshot,
	FileInfo,
	IdeDirEntry,
	PredictionRequest,
	PredictionResult,
	StagedDiff,
	WorkspaceSearchMatch,
} from "../lib/rpc.ts";
export type { IdeRevealRequest, IdeSidebarTab, IdeTab } from "../stores/ide-store.ts";
export type { ArtifactViewMode, FileKind } from "../lib/files.ts";
export { huddleCall, useHuddleCallStore } from "../lib/huddle-call.ts";
export { useOfficeStore } from "../stores/office-store.ts";
export { isHuddleUnread, useOfficeReadStore } from "../stores/office-read-store.ts";
export { useSettingsStore } from "../stores/settings-store.ts";
export { useIdeStore } from "../stores/ide-store.ts";
export { useDarkMode } from "../hooks/useDarkMode.ts";
export { MermaidPreview } from "../components/panels/MermaidPreview.tsx";
export { FILE_ATTACHMENT_MIME } from "../lib/composer-attachments.ts";
export { clampSize, ResizeHandle } from "../components/ui/ResizeHandle.tsx";
export {
	canPreview,
	canShowRaw,
	getDefaultViewMode,
	getExtension,
	getFileKind,
	getLanguage,
	isTextFile,
} from "../lib/files.ts";
export {
	languageForPath,
	onPtyExit,
	onPtyOutput,
	openWorkspaceFile,
	ptyKill,
	ptyResize,
	ptySpawn,
	ptyWrite,
	readTextFile,
	tokenColor,
	tokenColorAlpha,
	writeTextFile,
} from "../lib/ide.ts";
export { SearchField } from "../components/ui/SearchField.tsx";
export {
	type OfficeRoomMessage,
	OfficeView,
	type VirtualOfficeFeed,
} from "../../../virtual-office-ui/src/index.ts";
export { cn } from "../lib/cn.ts";
export { ensureMonacoTheme } from "../lib/monaco-theme.ts";
export { getMonacoWorker } from "../lib/monaco-workers.ts";
export { openSessionFile } from "../lib/open-session.ts";
export { useSessionStore } from "../stores/session-store.ts";
export { useUiStore } from "../stores/ui-store.ts";
export { toast } from "../stores/toast-store.ts";
export { useCronStore } from "../stores/cron-store.ts";
export { type AgentAsk, type BrowserTab, type DownloadPrompt, normalizeUrl, useBrowserStore } from "../stores/browser-store.ts";
export { type RecentPage, useBrowserRecentStore } from "../stores/browser-recent-store.ts";
export { default as browser, boundsOf, type ViewBounds } from "../lib/browser.ts";
export { closeHole, updateHole } from "../lib/browser-hole.ts";
export { ESCAPE_PRIORITY, isTopEscapeLayer, pushEscapeLayer } from "../lib/escape-layers.ts";
export { openExternalLink } from "../lib/external-link.tsx";
export { Tip } from "../components/ui/Tip.tsx";
export { triggerHaptic } from "../lib/haptics.ts";
export { playCueVariant } from "../lib/completion-sound.ts";
export { confirm } from "../stores/confirm-store.ts";
export { MarkdownTextContent } from "../components/markdown/MarkdownText.tsx";
export { Button, IconButton } from "../components/ui/Button.tsx";
export { Input, Select, Textarea } from "../components/ui/Input.tsx";
export { Switch } from "../components/ui/Switch.tsx";
export { SegmentedControl } from "../components/ui/SegmentedControl.tsx";
export { open as openPath } from "@tauri-apps/plugin-shell";
// The Voice plugin runs its own call controller over platform routes; the shell's own call controller (used by the
// composer button, the Esc/Space call keys and the office huddle close path) stays on the bridge, and the plugin's
// panel borrows native screen-share capture and the call cues from the shell.
export { voiceCall } from "../lib/voice-call.ts";
export { screenShare, type ScreenSource, useScreenShareStore } from "../lib/screen-share.ts";
export { type AgentState, Orb } from "../components/ui/orb.tsx";
export { ShimmeringText } from "../components/ui/shimmering-text.tsx";
