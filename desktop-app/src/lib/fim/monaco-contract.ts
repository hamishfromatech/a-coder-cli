/**
 * Compile-time contract between our local model/position interfaces and Monaco's own.
 *
 * `CompletionModel` is a hand-written subset of `editor.ITextModel`, because the provider
 * cannot import the editor module without dragging a browser bundle into tests. That makes
 * a method name one typo away from a runtime `TypeError` inside Monaco — which is exactly
 * what happened: the file asked for `getLineAt()`, and every call threw, silently, because
 * the cast at registration disabled the check that would have caught it.
 *
 * These two declarations are never called. They exist so tsc rejects any drift between the
 * real interface and ours, in a place that fails the build rather than a user's session.
 */

import type { IPosition, editor } from "monaco-editor";

import type { CompletionModel, CompletionPosition } from "./inline-completion-provider.ts";

/** A real Monaco model must satisfy everything the provider calls on it. */
export const monacoModelIsACompletionModel = (_model: editor.ITextModel): CompletionModel => _model;

/** And so must a real position. */
export const monacoPositionIsACompletionPosition = (_position: IPosition): CompletionPosition => _position;
