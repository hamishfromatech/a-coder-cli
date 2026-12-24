import { beforeEach, describe, expect, it, vi } from "vitest";

const setSessionNameMock = vi.fn();
const platformRenameSessionMock = vi.fn();

vi.mock("./rpc", () => ({
	setSessionName: (...args: unknown[]) => setSessionNameMock(...args),
}));

vi.mock("./platform-server", () => ({
	platformRenameSession: (...args: unknown[]) => platformRenameSessionMock(...args),
}));

import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { platformSessionId, setPlatformChatSession } from "./platform-chat";
import { renameActiveSession } from "./rename-session";

describe("renameActiveSession", () => {
	beforeEach(() => {
		setSessionNameMock.mockReset().mockResolvedValue(undefined);
		platformRenameSessionMock
			.mockReset()
			.mockImplementation(async (id: string, name: string) => ({ renamed: true, id, name }));
		useSettingsStore.setState({ platformChat: false });
		useSessionStore.setState({
			sessionId: "engine_session",
			sessionFile: "/tmp/sessions/engine_session.jsonl",
			sessionName: null,
		});
		setPlatformChatSession(null);
	});

	it("renames through the platform server while platform chat is on", async () => {
		useSettingsStore.setState({ platformChat: true });

		await expect(renameActiveSession("  Platform name  ")).resolves.toBe(true);

		expect(platformSessionId()).toBe("engine_session");
		expect(platformRenameSessionMock).toHaveBeenCalledWith("engine_session", "Platform name");
		expect(setSessionNameMock).not.toHaveBeenCalled();
		expect(useSessionStore.getState().sessionName).toBe("Platform name");
	});

	it("renames the selected platform session, not the engine session", async () => {
		useSettingsStore.setState({ platformChat: true });
		setPlatformChatSession("plat_selected");

		await renameActiveSession("Listed session");

		expect(platformRenameSessionMock).toHaveBeenCalledWith("plat_selected", "Listed session");
		expect(setSessionNameMock).not.toHaveBeenCalled();
		expect(useSessionStore.getState().sessionName).toBe("Listed session");
	});

	it("falls back to the engine RPC when platform chat is off", async () => {
		await expect(renameActiveSession(" Engine name ")).resolves.toBe(true);

		expect(setSessionNameMock).toHaveBeenCalledWith("Engine name");
		expect(platformRenameSessionMock).not.toHaveBeenCalled();
		expect(useSessionStore.getState().sessionName).toBe("Engine name");
	});

	it("ignores a blank name", async () => {
		await expect(renameActiveSession("   ")).resolves.toBe(false);

		expect(platformRenameSessionMock).not.toHaveBeenCalled();
		expect(setSessionNameMock).not.toHaveBeenCalled();
		expect(useSessionStore.getState().sessionName).toBeNull();
	});

	it("leaves the store name alone when the platform rename fails", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformRenameSessionMock.mockRejectedValueOnce(new Error("session not found"));

		await expect(renameActiveSession("Broken")).rejects.toThrow("session not found");

		expect(useSessionStore.getState().sessionName).toBeNull();
	});
});
