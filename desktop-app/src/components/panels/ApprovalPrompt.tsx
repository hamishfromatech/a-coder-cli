/**
 * Inline prompt for non-confirm UI requests (select / input / editor) raised by
 * extensions. Rendered in the composer stack like an approval card — never a
 * modal overlay.
 */

import { Shield, Check, AlertTriangle, MessageSquare, FileText, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { UiRequest } from "../../stores/session-store";
import { Button, IconButton } from "../ui/Button";

export interface ApprovalPromptProps {
	request: UiRequest;
	onResolve: (response: { confirmed?: boolean; value?: string; cancelled?: true }) => void;
}

export function ApprovalPrompt({ request, onResolve }: ApprovalPromptProps) {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [inputValue, setInputValue] = useState(
		request.method === "editor" ? (request.prefill ?? "") : (request.placeholder ?? ""),
	);
	const [selectedOption, setSelectedOption] = useState<string | null>(request.options?.[0] ?? null);

	useEffect(() => {
		setInputValue(request.method === "editor" ? (request.prefill ?? "") : (request.placeholder ?? ""));
		setSelectedOption(request.options?.[0] ?? null);
		if (request.method === "input") inputRef.current?.focus();
	}, [request.id, request.method, request.prefill, request.placeholder, request.options]);

	const title = request.title || "Input requested";
	const isSelect = request.method === "select";
	const isInput = request.method === "input";
	const isEditor = request.method === "editor";

	const handleAllow = () => {
		if (isInput || isEditor) onResolve({ value: inputValue });
		else if (isSelect) onResolve({ value: selectedOption ?? "" });
		else onResolve({ confirmed: true });
	};

	return (
		<div className="chat-column shrink-0 pb-1.5">
			<div
				role="group"
				aria-label={title}
				className="rounded-pi-lg bg-pi-surface-raised/90 px-3.5 py-3 shadow-ring"
			>
				<div className="flex items-start justify-between gap-3">
					<div className="flex min-w-0 items-start gap-2.5">
						<span
							className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center ${
								isEditor ? "text-pi-accent" : "text-pi-warning"
							}`}
						>
							{isEditor ? <FileText className="h-3.5 w-3.5" /> : <Shield className="h-3.5 w-3.5" />}
						</span>
						<div className="min-w-0">
							<div className="pi-eyebrow text-pi-text-faint">
								{isEditor ? "Extension input" : "Extension request"}
							</div>
							<h3 className="mt-1 font-serif text-[21px] font-semibold leading-tight tracking-tight text-pi-text">
								{title}
							</h3>
							{request.message && (
								<p className="mt-1.5 flex items-start gap-1.5 text-xs leading-relaxed text-pi-text-secondary">
									<MessageSquare className="mt-0.5 h-3 w-3 shrink-0 text-pi-text-faint" aria-hidden />
									{request.message}
								</p>
							)}
						</div>
					</div>
					<IconButton
						variant="ghost"
						size="sm"
						icon={X}
						onClick={() => onResolve({ cancelled: true })}
						aria-label="Cancel request"
					/>
				</div>

				{isSelect && request.options && (
					<div className="mt-3 flex flex-col gap-0.5 border-t border-pi-border pt-2">
						{request.options.map((option) => (
							<button
								key={option}
								type="button"
								onClick={() => setSelectedOption(option)}
								className={`flex w-full items-center gap-2 rounded-pi-md px-2 py-1.5 text-left text-xs hover-paint focus-visible:shadow-focus focus-visible:outline-none ${
									selectedOption === option ? "text-pi-text" : "text-pi-text-secondary"
								}`}
							>
								<span
									className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border ${
										selectedOption === option
											? "border-pi-accent bg-pi-accent text-pi-accent-foreground"
											: "border-pi-border"
									}`}
								>
									{selectedOption === option && <Check className="h-2.5 w-2.5" />}
								</span>
								{option}
							</button>
						))}
					</div>
				)}

				{isInput && (
					<div className="mt-3">
						<input
							ref={inputRef}
							type="text"
							value={inputValue}
							onChange={(e) => setInputValue(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									handleAllow();
								}
							}}
							placeholder={request.placeholder ?? ""}
							className="w-full rounded-pi-md bg-pi-bg px-2.5 py-1.5 text-xs text-pi-text shadow-ring transition-smooth outline-none placeholder:text-pi-text-faint focus:shadow-focus"
						/>
					</div>
				)}

				{isEditor && (
					<div className="mt-3">
						<textarea
							value={inputValue}
							onChange={(e) => setInputValue(e.target.value)}
							rows={8}
							className="w-full resize-y rounded-pi-md bg-pi-bg px-2.5 py-2 font-mono text-xs leading-relaxed text-pi-text shadow-ring transition-smooth outline-none placeholder:text-pi-text-faint focus:shadow-focus"
						/>
					</div>
				)}

				<div className="mt-3 flex items-center justify-end gap-1.5">
					<Button
						variant="ghost-danger"
						size="sm"
						icon={AlertTriangle}
						onClick={() => onResolve({ confirmed: false })}
					>
						Deny
					</Button>
					<Button variant="primary" size="sm" icon={Check} onClick={handleAllow}>
						{isEditor || isInput ? "Submit" : "Allow"}
					</Button>
				</div>
			</div>
		</div>
	);
}
