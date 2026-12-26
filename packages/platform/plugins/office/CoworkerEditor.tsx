/**
 * Coworker create/edit dialog: name, role, description, soul, face, model
 * override, autonomy.
 */

import { useEffect, useRef, useState } from "react";
import { Button } from "@a-coder/plugin-ui";
import { Input } from "@a-coder/plugin-ui";
import { useDesktopSetting } from "./prefs.ts";
import { officeDeleteCoworker, officeModels, officeSaveCoworker } from "./api.ts";
import { COWORKER_TEMPLATES, type CoworkerTemplate } from "./coworker-templates.ts";
import { FACE_PALETTE, Face, type FaceShapeName } from "./Face.tsx";
import { useOfficeStore } from "./store.ts";
import type { OfficeCoworker } from "./types.ts";

const SHAPES: FaceShapeName[] = ["circle", "hexagon", "squircle", "triangle", "drop", "cloud"];

const MAX_FACE_BYTES = 8 * 1024 * 1024;
const FACE_IMAGE_SIZE = 256;

/** Center-crop to a square and downscale before persisting the data URL. */
async function setFaceImage(file: File): Promise<string> {
	if (!file.type.startsWith("image/")) throw new Error("Choose an image file");
	if (file.size > MAX_FACE_BYTES) throw new Error("Image is larger than 8 MB");
	const bitmap = await createImageBitmap(file);
	try {
		const side = Math.min(bitmap.width, bitmap.height);
		const canvas = document.createElement("canvas");
		canvas.width = FACE_IMAGE_SIZE;
		canvas.height = FACE_IMAGE_SIZE;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Could not prepare the image");
		ctx.drawImage(
			bitmap,
			(bitmap.width - side) / 2,
			(bitmap.height - side) / 2,
			side,
			side,
			0,
			0,
			FACE_IMAGE_SIZE,
			FACE_IMAGE_SIZE,
		);
		return canvas.toDataURL("image/jpeg", 0.86);
	} finally {
		bitmap.close();
	}
}

interface Props {
	editing?: OfficeCoworker | undefined;
	onClose: () => void;
}

export function CoworkerEditor({ editing, onClose }: Props) {
	const refresh = useOfficeStore((s) => s.refresh);
	const defaultAutonomy = useDesktopSetting<"supervised" | "auto">("officeDefaultAutonomy", "supervised");
	const [name, setName] = useState(editing?.name ?? "");
	const [title, setTitle] = useState(editing?.title ?? "");
	const [description, setDescription] = useState(editing?.description ?? "");
	const [soul, setSoul] = useState(editing && editing.soul ? "" : "");
	const [keepSoul, setKeepSoul] = useState(Boolean(editing));
	const [color, setColor] = useState<string | undefined>(editing?.face.color);
	const [shape, setShape] = useState<FaceShapeName>(editing?.face.shape ?? "circle");
	const [image, setImage] = useState<string | undefined>(editing?.face.image);
	const fileRef = useRef<HTMLInputElement>(null);
	const [model, setModel] = useState(editing?.model ?? "");
	const [voice, setVoice] = useState(editing?.voice ?? "");
	const [models, setModels] = useState<Array<{ value: string; label: string }>>([]);
	const [autonomy, setAutonomy] = useState<"supervised" | "auto">(editing?.autonomy ?? defaultAutonomy);
	const [busy, setBusy] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (editing && keepSoul) {
			setSoul(editing.soul);
		}
	}, [editing, keepSoul]);

	useEffect(() => {
		void officeModels()
			.then((available) => {
				setModels(
					available.map((model) => ({
						value: `${model.provider}/${model.id}`,
						label: model.name ? `${model.name} (${model.provider})` : `${model.provider}/${model.id}`,
					})),
				);
			})
			.catch(() => {});
	}, []);

	const applyTemplate = (template: CoworkerTemplate) => {
		setName(template.name);
		setTitle(template.title);
		setDescription(template.description);
		setSoul(template.soul);
		setColor(template.face.color);
		setShape((template.face.shape as FaceShapeName | undefined) ?? "circle");
		setImage(undefined);
		setAutonomy(template.autonomy);
	};

	const handle = name
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	const previewShape = shape;

	const submit = async () => {
		if (!name.trim() || busy) return;
		setBusy(true);
		setError(null);
		try {
			await officeSaveCoworker({
				id: editing?.id,
				name: name.trim(),
				title: title.trim() || undefined,
				description: description.trim() || undefined,
				soul: soul.trim() || undefined,
				keepSoul: editing ? keepSoul && !soul.trim() : undefined,
				face: { shape, color, image },
				model: model.trim() || undefined,
				voice: voice.trim() || undefined,
				autonomy,
			});
			await refresh();
			onClose();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
				<header className="flex shrink-0 items-start justify-between gap-3 border-b border-pi-border px-4 pb-3 pt-4">
					<div className="min-w-0">
						<div className="pi-eyebrow text-pi-text-faint">
							{editing ? "Edit coworker" : "New coworker"}
						</div>
						<h2 className="mt-1 font-serif text-[22px] leading-tight tracking-tight text-pi-text">
							{editing ? "Edit coworker" : "Hire a coworker"}
						</h2>
					</div>
					<Button variant="ghost" size="xs" onClick={onClose}>
						Back
					</Button>
				</header>

				<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
					{!editing && (
						<div>
							<div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">
								Start from a template
							</div>
							<div className="flex flex-wrap gap-1">
								{COWORKER_TEMPLATES.map((template) => (
									<button
										key={template.id}
										type="button"
										onClick={() => applyTemplate(template)}
										className="rounded-full border border-pi-border px-2 py-0.5 text-2xs text-pi-text-muted transition-colors hover:border-pi-border-strong hover:text-pi-text"
									>
										{template.label}
									</button>
								))}
							</div>
						</div>
					)}
					<div className="flex items-center gap-3">
						<Face
							handle={handle || "coworker"}
							name={name || "?"}
							face={{ shape: previewShape, color, image }}
							size={44}
						/>
						<div className="flex-1 space-y-2">
							<Input placeholder="Name (e.g. Atlas)" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
							<Input placeholder="Role (e.g. Scout)" value={title} onChange={(e) => setTitle(e.target.value)} />
						</div>
					</div>
					{handle && <div className="text-2xs text-pi-text-faint">Handle: @{handle}</div>}

					<Input
						placeholder="What is this coworker for?"
						value={description}
						onChange={(e) => setDescription(e.target.value)}
					/>

					<div>
						<div className="mb-1 flex items-center justify-between">
							<span className="text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">Face</span>
							<button
								type="button"
								className="text-2xs text-pi-text-muted underline-offset-2 hover:underline"
								onClick={() => {
									setColor(undefined);
									setShape((current) => current);
								}}
							>
								auto from name
							</button>
						</div>
						<div className="flex flex-wrap items-center gap-1.5">
							{FACE_PALETTE.map((paletteColor) => (
								<button
									key={paletteColor}
									type="button"
									aria-label={`Color ${paletteColor}`}
									onClick={() => setColor(paletteColor)}
									className={`h-5 w-5 rounded-full transition-smooth ${color === paletteColor ? "ring-2 ring-pi-accent ring-offset-2 ring-offset-[var(--pi-surface-overlay)]" : ""}`}
									style={{ background: paletteColor }}
								/>
							))}
							<span className="mx-1 h-4 w-px bg-pi-border" />
							<button
								type="button"
								onClick={() => fileRef.current?.click()}
								className="rounded px-1.5 py-0.5 text-2xs text-pi-text-muted transition-smooth hover:bg-pi-surface-raised"
							>
								{image ? "Replace photo" : "Upload photo"}
							</button>
							{image && (
								<button
									type="button"
									onClick={() => setImage(undefined)}
									className="rounded px-1.5 py-0.5 text-2xs text-pi-text-muted transition-smooth hover:bg-pi-surface-raised"
								>
									Remove
								</button>
							)}
							<input
								ref={fileRef}
								type="file"
								accept="image/*"
								className="hidden"
								onChange={(event) => {
									const file = event.target.files?.[0];
									event.target.value = "";
									if (!file) return;
									void setFaceImage(file)
										.then((dataUrl) => setImage(dataUrl))
										.catch((error) =>
											setError(error instanceof Error ? error.message : String(error)),
										);
								}}
							/>
							{SHAPES.map((shapeName) => (
								<button
									key={shapeName}
									type="button"
									onClick={() => setShape(shapeName)}
									className={`rounded px-1.5 py-0.5 text-2xs capitalize transition-smooth ${
										shape === shapeName
											? "bg-pi-accent-soft text-pi-text shadow-ring"
											: "text-pi-text-muted hover:bg-pi-surface-raised"
									}`}
								>
									{shapeName}
								</button>
							))}
						</div>
					</div>

					<div>
						<div className="mb-1 flex items-center justify-between">
							<span className="text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">Soul</span>
							{editing && (
								<label className="flex items-center gap-1 text-2xs text-pi-text-muted">
									<input type="checkbox" checked={keepSoul} onChange={(e) => setKeepSoul(e.target.checked)} />
									keep current soul
								</label>
							)}
						</div>
						<textarea
							value={soul}
							onChange={(e) => setSoul(e.target.value)}
							rows={5}
							placeholder="Leave blank for a composed soul from name + role + mission. Custom text becomes the persona verbatim."
							className="w-full resize-y rounded-md bg-pi-surface-raised px-2.5 py-1.5 text-xs text-pi-text shadow-ring transition-smooth placeholder:text-pi-text-faint focus:shadow-focus focus:outline-none"
						/>
					</div>

					<div className="grid grid-cols-2 gap-2">
						<div>
							<div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">Model</div>
							<select
								value={model}
								onChange={(e) => setModel(e.target.value)}
								className="h-7 w-full rounded-md bg-pi-surface-raised px-2 text-2xs text-pi-text shadow-ring transition-smooth focus:shadow-focus focus:outline-none"
							>
								<option value="">Inherit (model picker)</option>
								{models.map((option) => (
									<option key={option.value} value={option.value}>
										{option.label}
									</option>
								))}
							</select>
						</div>
						<div>
							<div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">Autonomy</div>
							<div className="flex gap-1.5">
								<Button
									variant={autonomy === "supervised" ? "secondary" : "outline"}
									size="sm"
									onClick={() => setAutonomy("supervised")}
								>
									Supervised
								</Button>
								<Button variant={autonomy === "auto" ? "secondary" : "outline"} size="sm" onClick={() => setAutonomy("auto")}>
									Auto
								</Button>
							</div>
						</div>
					</div>

					<div>
						<div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-pi-text-muted">
							Voice (huddle calls)
						</div>
						<Input
							placeholder="TTS voice id — leave blank to inherit Settings → Voice"
							value={voice}
							onChange={(e) => setVoice(e.target.value)}
						/>
					</div>

					{error && <div className="text-2xs text-pi-error">{error}</div>}
				</div>

				<div className="flex shrink-0 justify-between gap-2 border-t border-pi-border px-4 py-3">
					{editing ? (
						confirmDelete ? (
							<Button
								variant="danger"
								size="sm"
								loading={busy}
								onClick={() => {
									setBusy(true);
									void officeDeleteCoworker(editing.id)
										.then(async () => {
											await refresh();
											onClose();
										})
										.catch((e) => setError(e instanceof Error ? e.message : String(e)))
										.finally(() => setBusy(false));
								}}
							>
								Confirm delete
							</Button>
						) : (
							<Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
								Delete coworker
							</Button>
						)
					) : (
						<span />
					)}
					<Button variant="primary" size="sm" loading={busy} disabled={!name.trim()} onClick={() => void submit()}>
						{editing ? "Save" : "Hire"}
					</Button>
				</div>
		</div>
	);
}