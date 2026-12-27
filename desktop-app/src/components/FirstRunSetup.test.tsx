import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const getAvailableModelsMock = vi.fn();
const sendCommandMock = vi.fn();
const platformRequestMock = vi.fn();
const browseProfileLinksMock = vi.fn();
const applyOnboardingSetupMock = vi.fn();
const markFirstRunSetupCompleteMock = vi.fn();
const transcribeMock = vi.fn();

vi.mock("../lib/rpc", () => ({
	getAvailableModels: (...args: unknown[]) => getAvailableModelsMock(...args),
	sendCommand: (...args: unknown[]) => sendCommandMock(...args),
}));
vi.mock("../lib/platform-server", () => ({
	platformRequest: (...args: unknown[]) => platformRequestMock(...args),
}));
vi.mock("../lib/onboarding-browse", () => ({
	browseProfileLinks: (...args: unknown[]) => browseProfileLinksMock(...args),
}));
vi.mock("../lib/onboarding-setup", () => ({
	applyOnboardingSetup: (...args: unknown[]) => applyOnboardingSetupMock(...args),
}));
vi.mock("../lib/onboarding", () => ({
	markFirstRunSetupComplete: (...args: unknown[]) => markFirstRunSetupCompleteMock(...args),
}));
vi.mock("../lib/voice", () => ({
	createMicRecorder: vi.fn(),
	transcribe: (...args: unknown[]) => transcribeMock(...args),
}));

import { useSettingsStore } from "../stores/settings-store";
import { FirstRunSetup } from "./FirstRunSetup";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function pressKey(key: string) {
	window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(textarea, value);
	textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("FirstRunSetup onboarding conversation", () => {
	let container: HTMLDivElement;
	let root: Root;
	let onClose: Mock<() => void>;
	let onOpenSettings: Mock<() => void>;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		onClose = vi.fn<() => void>();
		onOpenSettings = vi.fn<() => void>();
		getAvailableModelsMock.mockReset();
		sendCommandMock.mockReset();
		platformRequestMock.mockReset();
		browseProfileLinksMock.mockReset();
		applyOnboardingSetupMock.mockReset();
		markFirstRunSetupCompleteMock.mockReset();
		getAvailableModelsMock.mockResolvedValue({
			models: [
				{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", contextWindow: 200000, input: ["text", "image"] },
				{ provider: "openai", id: "gpt-5", name: "GPT-5", contextWindow: 128000, input: ["text"] },
			],
		});
		sendCommandMock.mockResolvedValue({ success: true });
		platformRequestMock.mockResolvedValue({ status: 200, body: {} });
		browseProfileLinksMock.mockImplementation(async (urls: string[], onProgress?: (url: string, status: string, detail?: string) => void) => {
			for (const url of urls) onProgress?.(url, "done", "Example");
			return urls.map((url) => ({ url, title: "Example", text: "Design studio and weekly content reports." }));
		});
		applyOnboardingSetupMock.mockImplementation(async ({ selected }: { selected: Array<{ id: string }> }) => ({
			enabled: ["cron"],
			disabled: [],
			plugin: "profile-assistant",
			errors: [],
			items: [
				{ id: "extension:cron", label: "Enable Scheduled jobs", status: "done", detail: "Enabled" },
				{ id: "plugin:profile-assistant", label: 'Create profile plugin "My A-Coder Profile"', status: "done" },
			],
			selectedCount: selected.length,
		}));
		useSettingsStore.setState({
			voiceEnabled: false,
			voiceSttProvider: "custom",
			voiceTtsProvider: "custom",
			voiceSttLocalModel: "parakeet-unified-en-0.6b",
			voiceSttBaseUrl: "",
			voiceSttApiKey: "",
			voiceSttModel: "whisper-1",
			voiceTtsBaseUrl: "",
			voiceTtsApiKey: "",
			voiceTtsModel: "gpt-4o-mini-tts",
			voiceTtsVoice: "alloy",
		});
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("asks one question at a time with A/B keyboard choices and finishes with cards then setup", async () => {
		await act(async () => {
			root.render(<FirstRunSetup onClose={onClose} onOpenSettings={onOpenSettings} />);
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(container.textContent).toContain("which model provider should I use");
		expect(container.textContent).toContain("anthropic");
		expect(container.textContent).toContain("openai");

		// A picks anthropic -> model question.
		await act(async () => {
			pressKey("a");
		});
		expect(container.textContent).toContain("Which model should I use from anthropic?");
		expect(container.textContent).toContain("Claude Sonnet");

		// A picks the first model -> voice question.
		await act(async () => {
			pressKey("a");
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(sendCommandMock).toHaveBeenCalledWith({
			type: "set_model",
			provider: "anthropic",
			modelId: "claude-sonnet",
		});
		expect(container.textContent).toContain("Would you like to use on-device voice");

		// A picks on-device voice -> profile question.
		await act(async () => {
			pressKey("a");
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(platformRequestMock).toHaveBeenCalledWith(
			"PUT",
			"/api/voice/settings",
			expect.objectContaining({ voiceSttProvider: "local", voiceTtsProvider: "local" }),
		);
		expect(container.textContent).toContain("tell me a little about you");

		const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
		expect(textarea).not.toBeNull();
		await act(async () => {
			if (textarea) setTextareaValue(textarea, "I run a design studio. Our site is example.com and I want weekly reports.");
		});
		const send = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
			button.textContent?.includes("Send"),
		);
		expect(send).toBeDefined();
		await act(async () => {
			send?.click();
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(browseProfileLinksMock).toHaveBeenCalledWith(
			["https://example.com"],
			expect.any(Function),
		);
		expect(container.textContent).toContain("A personal assistant that knows how you work");

		const card = container.querySelector<HTMLButtonElement>("button[aria-pressed='false']");
		expect(card).not.toBeNull();
		await act(async () => {
			card?.click();
		});
		const setupButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
			button.textContent?.includes("Set up 1 selected"),
		);
		expect(setupButton).toBeDefined();
		await act(async () => {
			setupButton?.click();
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(applyOnboardingSetupMock).toHaveBeenCalledWith(
			expect.objectContaining({
				profile: expect.objectContaining({ text: expect.stringContaining("design studio") }),
				selected: expect.any(Array),
			}),
		);
		expect(container.textContent).toContain("Your setup");
		const tourButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
			button.textContent?.includes("Start the guided tour"),
		);
		expect(tourButton).toBeDefined();
		await act(async () => {
			tourButton?.click();
		});
		expect(markFirstRunSetupCompleteMock).toHaveBeenCalledTimes(1);
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
