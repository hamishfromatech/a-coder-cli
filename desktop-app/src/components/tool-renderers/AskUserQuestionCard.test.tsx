// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/rpc", () => ({
	sendUiResponse: vi.fn(async () => {}),
}));

vi.mock("../../lib/haptics", () => ({
	triggerHaptic: vi.fn(),
}));

import * as rpc from "../../lib/rpc";
import { useSessionStore, type QuestionUiRequest } from "../../stores/session-store";
import { AskUserQuestionCard } from "./AskUserQuestionCard";

const question = {
	question: "Which deployment target?",
	header: "Deploy",
	options: [{ label: "Staging" }, { label: "Production" }],
	multiSelect: false,
};

const request: QuestionUiRequest = { id: "req-1", questions: [question] };

let container: HTMLDivElement;
let root: Root;

function typeInto(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (!setter) throw new Error("no value setter");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	useSessionStore.getState().resetSession();
	useSessionStore.getState().setQuestionRequest(request);
	vi.mocked(rpc.sendUiResponse).mockClear();
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	useSessionStore.getState().setQuestionRequest(null);
});

describe("AskUserQuestionCard Other input", () => {
	it("does not submit on the first keystroke and waits for Enter", () => {
		act(() => {
			root.render(
				<AskUserQuestionCard
					toolCall={{ name: "ask_user_question", arguments: { questions: [question] } }}
				/>,
			);
		});

		const input = container.querySelector<HTMLInputElement>('input[placeholder="Other"]');
		expect(input).not.toBeNull();

		act(() => {
			input!.focus();
			typeInto(input!, "A");
		});
		expect(rpc.sendUiResponse).not.toHaveBeenCalled();

		act(() => {
			input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(rpc.sendUiResponse).toHaveBeenCalledTimes(1);
		expect(rpc.sendUiResponse).toHaveBeenCalledWith({
			type: "extension_ui_response",
			id: "req-1",
			answers: { [question.question]: "A" },
		});
	});

	it("keeps the full draft when the user types it before confirming", () => {
		act(() => {
			root.render(
				<AskUserQuestionCard
					toolCall={{ name: "ask_user_question", arguments: { questions: [question] } }}
				/>,
			);
		});

		const input = container.querySelector<HTMLInputElement>('input[placeholder="Other"]')!;
		act(() => {
			input.focus();
			typeInto(input, "Both");
		});
		expect(input.value).toBe("Both");
		expect(rpc.sendUiResponse).not.toHaveBeenCalled();

		act(() => {
			input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(rpc.sendUiResponse).toHaveBeenCalledWith({
			type: "extension_ui_response",
			id: "req-1",
			answers: { [question.question]: "Both" },
		});
	});
});
