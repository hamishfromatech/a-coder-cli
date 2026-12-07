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

describe("AskUserQuestionCard options", () => {
	it("selects an option when the model's question text carries surrounding whitespace", () => {
		// The tool trims question/option text before emitting the UI request,
		// but the card reads the raw tool-call arguments. The two must still
		// match or the card renders read-only (every option disabled).
		const rawQuestion = {
			...question,
			question: `${question.question} `,
		};

		act(() => {
			root.render(
				<AskUserQuestionCard
					toolCall={{
						name: "ask_user_question",
						arguments: { questions: [rawQuestion] },
					}}
				/>,
			);
		});

		const staging = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
			button.textContent?.includes("Staging"),
		);
		expect(staging).toBeDefined();
		expect(staging!.disabled).toBe(false);

		act(() => {
			staging!.click();
		});
		expect(rpc.sendUiResponse).toHaveBeenCalledWith({
			type: "extension_ui_response",
			id: "req-1",
			answers: { [question.question]: "Staging" },
		});
	});
	it("keeps a multi-select choice when Enter is pressed on the focused option", () => {
		// Windows/Chromium focuses a button on click. Enter then activates the
		// button by default, toggling the choice back off instead of continuing.
		const multi = { ...question, multiSelect: true };
		useSessionStore.getState().setQuestionRequest({ id: "req-1", questions: [multi] });

		act(() => {
			root.render(
				<AskUserQuestionCard
					toolCall={{ name: "ask_user_question", arguments: { questions: [multi] } }}
				/>,
			);
		});

		const staging = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
			button.textContent?.includes("Staging"),
		);
		expect(staging).toBeDefined();

		act(() => {
			staging!.focus();
			staging!.click();
		});
		expect(staging!.getAttribute("aria-pressed")).toBe("true");

		act(() => {
			staging!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
		expect(rpc.sendUiResponse).toHaveBeenCalledWith({
			type: "extension_ui_response",
			id: "req-1",
			answers: { [question.question]: "Staging" },
		});
	});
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
