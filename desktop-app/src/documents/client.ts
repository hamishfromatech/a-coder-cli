import { platformChatEnabled, platformChatPrompt } from "../lib/platform-chat.ts";
import * as rpc from "../lib/rpc.ts";
import {
	platformAddDocumentComment,
	platformCanvasPresence,
	platformCanvases,
	platformCreateCanvas,
	platformCreateDocument,
	platformDeleteCanvas,
	platformDeleteDocument,
	platformDeleteDocumentComment,
	platformDocumentPresence,
	platformDocuments,
	platformGetCanvas,
	platformGetDocument,
	platformLeaveCanvasPresence,
	platformLeaveDocumentPresence,
	platformTouchCanvasPresence,
	platformTouchDocumentPresence,
	platformUpdateCanvas,
	platformUpdateDocument,
	platformUpdateDocumentComment,
	type PlatformCanvasDetail,
	type PlatformCanvasSummary,
	type PlatformDocumentComment,
	type PlatformDocumentDetail,
	type PlatformDocumentSummary,
	type PlatformPresence,
} from "../lib/platform-server.ts";

export type DocumentClient = {
	list(workspace?: string): Promise<PlatformDocumentSummary[]>;
	create(input: { readonly workspace: string; readonly name: string; readonly text?: string }): Promise<{
		readonly document: PlatformDocumentSummary;
		readonly revision: number;
		readonly text: string;
	}>;
	get(id: string): Promise<PlatformDocumentDetail>;
	update(
		id: string,
		input: {
			readonly name?: string;
			readonly text?: string;
			readonly edits?: readonly { readonly old: string; readonly new: string }[];
			readonly baseRevision?: number;
		},
	): Promise<{ readonly document: PlatformDocumentSummary; readonly revision: number; readonly text: string }>;
	remove(id: string): Promise<{ readonly deleted: boolean }>;
	addComment(id: string, input: { readonly body: string; readonly author?: string; readonly anchor?: string }): Promise<{
		readonly comment: PlatformDocumentComment;
	}>;
	updateComment(id: string, commentId: string, input: { readonly body?: string; readonly resolved?: boolean }): Promise<{ readonly updated: boolean }>;
	deleteComment(id: string, commentId: string): Promise<{ readonly deleted: boolean }>;
	presence(id: string): Promise<PlatformPresence>;
	touchPresence(
		id: string,
		input: { readonly client: string; readonly name?: string; readonly cursor?: unknown; readonly selection?: unknown },
	): Promise<PlatformPresence>;
	leavePresence(id: string, client: string): Promise<PlatformPresence>;
};

export const defaultDocumentClient: DocumentClient = {
	list: platformDocuments,
	create: platformCreateDocument,
	get: platformGetDocument,
	update: platformUpdateDocument,
	remove: platformDeleteDocument,
	addComment: platformAddDocumentComment,
	updateComment: platformUpdateDocumentComment,
	deleteComment: platformDeleteDocumentComment,
	presence: platformDocumentPresence,
	touchPresence: platformTouchDocumentPresence,
	leavePresence: platformLeaveDocumentPresence,
};

export type CanvasClient = {
	list(workspace?: string): Promise<PlatformCanvasSummary[]>;
	create(input: { readonly workspace: string; readonly name: string; readonly state?: unknown }): Promise<{
		readonly canvas: PlatformCanvasSummary;
		readonly revision: number;
		readonly state: unknown;
	}>;
	get(id: string): Promise<PlatformCanvasDetail>;
	update(
		id: string,
		input: {
			readonly name?: string;
			readonly state?: unknown;
			readonly ops?: readonly unknown[];
			readonly elementOps?: { readonly upsert?: readonly unknown[]; readonly remove?: readonly string[] };
			readonly baseRevision?: number;
		},
	): Promise<{ readonly canvas: PlatformCanvasSummary; readonly revision: number; readonly state: unknown }>;
	remove(id: string): Promise<{ readonly deleted: boolean }>;
	presence(id: string): Promise<PlatformPresence>;
	touchPresence(
		id: string,
		input: { readonly client: string; readonly name?: string; readonly cursor?: unknown; readonly selection?: unknown },
	): Promise<PlatformPresence>;
	leavePresence(id: string, client: string): Promise<PlatformPresence>;
};

export const defaultCanvasClient: CanvasClient = {
	list: platformCanvases,
	create: platformCreateCanvas,
	get: platformGetCanvas,
	update: platformUpdateCanvas,
	remove: platformDeleteCanvas,
	presence: platformCanvasPresence,
	touchPresence: platformTouchCanvasPresence,
	leavePresence: platformLeaveCanvasPresence,
};

export function documentCommentMessage(
	document: { readonly name: string },
	comment: { readonly author: string; readonly body: string; readonly anchor: string },
): string {
	const anchor = comment.anchor.trim();
	return `Comment on "${document.name}"${anchor === "" ? "" : ` (on: ${anchor})`} from ${comment.author}:\n${comment.body}`;
}

/** Sends a document comment to the active session agent through the platform chat or legacy engine. */
export async function sendDocumentComment(
	document: { readonly id: string; readonly name: string },
	comment: { readonly id: string; readonly author: string; readonly body: string; readonly anchor: string },
): Promise<void> {
	const message = documentCommentMessage(document, comment);
	window.dispatchEvent(
		new CustomEvent("a-coder:document-comment", {
			detail: { documentId: document.id, commentId: comment.id, message },
		}),
	);
	if (platformChatEnabled()) await platformChatPrompt(message);
	else await rpc.prompt(message);
}
