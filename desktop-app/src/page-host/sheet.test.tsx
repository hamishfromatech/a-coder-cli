import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressStringOf, stateOf } from "./history-bus";
import { navigate, startPageHistory, useScreenId } from "./route";
import { SheetCoordinator, sheetStackOf, sheetsOf, useSheet } from "./sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
	window.history.replaceState(null, "", "/");
});

describe("SheetCoordinator", () => {
	beforeEach(() => {
		startPageHistory(window);
	});

	it("opens the first sheet as a history entry and further sheets on the same entry", () => {
		navigate("/w/team?app=board");
		const coordinator = new SheetCoordinator(window);
		coordinator.open("details");
		expect(coordinator.isOpen("details")).toBe(true);
		expect(addressStringOf(window)).toBe("/w/team?app=board&sheet=details");
		const entry = stateOf(window).pageEntryId;
		const screen = stateOf(window).pageScreenId;
		expect(typeof stateOf(window).sheetBase).toBe("string");

		coordinator.open("share", { ended: true });
		expect(addressStringOf(window)).toBe("/w/team?app=board&sheet=share");
		expect(stateOf(window).pageEntryId).toBe(entry);
		expect(stateOf(window).pageScreenId).toBe(screen);
		expect(coordinator.isOpen("details")).toBe(true);
		expect(coordinator.isOpen("share")).toBe(true);
		expect(sheetStackOf(window).map((item) => item.id)).toEqual(["details", "share"]);
		expect(sheetStackOf(window).at(-1)?.ended).toBe(true);

		// Opening the top sheet again does not stack it twice.
		coordinator.open("share");
		expect(sheetStackOf(window).map((item) => item.id)).toEqual(["details", "share"]);
	});

	it("closes the top sheet in place and the last sheet by going Back", async () => {
		navigate("/w/team?app=board");
		const coordinator = new SheetCoordinator(window);
		coordinator.open("details");
		coordinator.open("share");
		coordinator.close();
		expect(addressStringOf(window)).toBe("/w/team?app=board&sheet=details");
		expect(sheetStackOf(window).map((item) => item.id)).toEqual(["details"]);
		expect(sheetStackOf(window).at(-1)?.ended).toBeUndefined();

		coordinator.open("share");
		coordinator.closeOwner("coordinator");
		expect(addressStringOf(window)).toBe("/w/team?app=board&sheet=details");
		coordinator.close();
		await vi.waitFor(() => {
			expect(addressStringOf(window)).toBe("/w/team?app=board");
		});
		expect(sheetStackOf(window)).toEqual([]);
	});

	it("closing an owner removes that owner's top sheet and every sheet above it", () => {
		navigate("/w/team");
		const coordinator = new SheetCoordinator(window);
		coordinator.open("a", { owner: "one" });
		coordinator.open("b", { owner: "two" });
		coordinator.open("c", { owner: "three" });
		coordinator.closeOwner("two");
		expect(sheetStackOf(window).map((item) => item.id)).toEqual(["a"]);
		expect(addressStringOf(window)).toBe("/w/team?sheet=a");
		coordinator.closeOwner("two");
		expect(sheetStackOf(window).map((item) => item.id)).toEqual(["a"]);
	});

	it("treats a deep-linked sheet as external and closes it by replacing the address", () => {
		navigate("/w/team");
		window.history.pushState({}, "", "#/w/team?sheet=details");
		const coordinator = sheetsOf(window);
		expect(coordinator.sheets()).toEqual([{ id: "details", owner: "" }]);
		expect(coordinator.isOpen("details")).toBe(true);
		coordinator.close();
		expect(addressStringOf(window)).toBe("/w/team");
		expect(sheetStackOf(window)).toEqual([]);
		expect(coordinator.isOpen("details")).toBe(false);
		expect(sheetsOf(window)).toBe(coordinator);
		expect(typeof coordinator.start).toBe("function");
		coordinator.start();
		coordinator.stop();
	});
});

describe("useSheet", () => {
	let container: HTMLDivElement;
	let root: Root;
	let sheet: ReturnType<typeof useSheet>;

	function Host(): null {
		sheet = useSheet();
		return null;
	}

	beforeEach(() => {
		startPageHistory(window);
		navigate("/w/team");
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	it("opens, reports open state, and closes its sheets on unmount", async () => {
		await act(async () => {
			root.render(<Host />);
		});
		expect(sheet!.isOpen("details")).toBe(false);
		act(() => {
			sheet!.open("details");
		});
		expect(sheet!.isOpen("details")).toBe(true);
		expect(addressStringOf(window)).toBe("/w/team?sheet=details");

		act(() => {
			sheet!.open("share");
		});
		expect(sheet!.isOpen("share")).toBe(true);

		act(() => {
			sheet!.close();
		});
		expect(sheet!.isOpen("share")).toBe(false);
		expect(sheet!.isOpen("details")).toBe(true);

		await act(async () => {
			root.unmount();
		});
		await vi.waitFor(() => {
			expect(addressStringOf(window)).toBe("/w/team");
		});
		container.remove();
	});

	it("keeps the screen id across a sheet entry", async () => {
		navigate("/w/team?app=board");
		let screen = "";
		function Id(): null {
			screen = useScreenId();
			sheet = useSheet();
			return null;
		}
		await act(async () => {
			root.render(<Id />);
		});
		const before = screen;
		act(() => {
			sheet!.open("details");
		});
		expect(screen).toBe(before);
		expect(stateOf(window).pageScreenId).toBe(before);
		act(() => {
			sheet!.open("share");
		});
		expect(screen).toBe(before);
	});
});
