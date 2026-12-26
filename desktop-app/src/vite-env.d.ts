/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_POSTHOG_KEY?: string;
}

declare module "*?raw" {
	const content: string;
	export default content;
}

declare module "@monaco-editor-root/*";
