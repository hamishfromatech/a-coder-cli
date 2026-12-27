import { beforeEach, describe, expect, it } from "vitest";
import { usePlatformTabsStore } from "./platform-tabs-store";

describe("platform-tabs-store", () => {
	beforeEach(() => {
		usePlatformTabsStore.getState().clear();
	});

	it("ensures a tab once and updates it without wiping a saved name", () => {
		const store = usePlatformTabsStore.getState();
		store.ensureTab({ id: "one", name: "Fix login" });
		store.ensureTab({ id: "one", name: "" });
		expect(usePlatformTabsStore.getState().tabs).toEqual([{ id: "one", name: "Fix login" }]);
		store.ensureTab({ id: "one", name: "Fix login v2", workspaceId: "ws1", workspaceName: "Workspace" });
		expect(usePlatformTabsStore.getState().tabs[0]).toMatchObject({
			id: "one",
			name: "Fix login v2",
			workspaceId: "ws1",
			workspaceName: "Workspace",
		});
	});

	it("reorders, renames and closes platform tabs", () => {
		const store = usePlatformTabsStore.getState();
		store.ensureTab({ id: "a", name: "A" });
		store.ensureTab({ id: "b", name: "B" });
		store.ensureTab({ id: "c", name: "C" });
		store.moveTabToIndex("c", 0);
		expect(usePlatformTabsStore.getState().tabs.map((tab) => tab.id)).toEqual(["c", "a", "b"]);
		store.moveTab("c", "b");
		expect(usePlatformTabsStore.getState().tabs.map((tab) => tab.id)).toEqual(["a", "c", "b"]);
		store.renameTab("b", "B renamed");
		expect(usePlatformTabsStore.getState().tabs.find((tab) => tab.id === "b")?.name).toBe("B renamed");
		store.closeTab("a");
		expect(usePlatformTabsStore.getState().tabs.map((tab) => tab.id)).toEqual(["c", "b"]);
	});
});
