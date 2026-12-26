import type { ExtensionFactory } from "../core/extensions/types.ts";
import codemodeExtension from "./codemode/index.ts";
import recipeExtension from "./recipe/index.ts";

export interface InlineExtension {
	name: string;
	factory: ExtensionFactory;
	builtin?: boolean;
	replaceable?: boolean;
}

export const builtInExtensions: InlineExtension[] = [
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "recipe", factory: recipeExtension, replaceable: true, builtin: true },
];
