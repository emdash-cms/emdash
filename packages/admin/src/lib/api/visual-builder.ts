/**
 * Visual builder API client: the draft a canvas edits, and the two writes.
 * Saving a draft and publishing are separate requests.
 */

import type { LayoutDocument } from "@emdash-cms/visual-builder/document";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse } from "./client.js";

export type LayoutTarget =
	| { kind: "header" | "footer" }
	| { kind: "page"; collection: string; id: string };

export interface LayoutDraft {
	/** `null` when nothing has been saved for the target yet. */
	document: LayoutDocument | null;
	/** Page targets: the entry's `_rev` token, sent back with the next write. */
	rev?: string;
}

export interface LayoutWriteResult {
	id: string;
	rev?: string;
}

export interface LayoutRevision {
	id: string;
	createdAt: string;
	/** The author's display name, or `null` when none was recorded. */
	author: string | null;
}

export interface FontList {
	/** The fonts the canvas offers. */
	fonts: string[];
	/** The list before an Admin saves one: the site's loaded fonts, then sans-serif and serif. */
	defaults: string[];
	/** Whether an Admin saved a list. */
	custom: boolean;
}

export const FONT_LIST_KEY = ["visual-builder", "fonts"] as const;

export async function fetchFontList(): Promise<FontList> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/visual-builder/fonts`);
	return parseApiResponse<FontList>(response, i18n._(msg`Failed to load the font list`));
}

/** Replace the font list. An empty list puts the defaults back. */
export async function saveFontList(fonts: readonly string[]): Promise<FontList> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/visual-builder/fonts`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ fonts }),
	});
	return parseApiResponse<FontList>(response, i18n._(msg`Failed to save the font list`));
}

export async function fetchLayoutDraft(target: LayoutTarget, locale: string): Promise<LayoutDraft> {
	const response = await apiFetch(
		withQuery(apiPath`${API_BASE_PATH}/visual-builder/layout`, targetQuery(target, locale)),
	);
	return parseApiResponse<LayoutDraft>(response, i18n._(msg`Failed to load the layout`));
}

export async function saveLayoutDraft(
	target: LayoutTarget,
	locale: string,
	document: LayoutDocument,
	rev?: string,
): Promise<LayoutWriteResult> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/visual-builder/layout`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ target, locale, document, rev }),
	});
	return parseApiResponse<LayoutWriteResult>(response, i18n._(msg`Failed to save the draft`));
}

function targetQuery(target: LayoutTarget, locale: string) {
	return target.kind === "page"
		? { kind: target.kind, collection: target.collection, id: target.id, locale }
		: { kind: target.kind, locale };
}

/** The revisions of a target, newest first. */
export async function fetchLayoutHistory(
	target: LayoutTarget,
	locale: string,
): Promise<LayoutRevision[]> {
	const response = await apiFetch(
		withQuery(apiPath`${API_BASE_PATH}/visual-builder/history`, targetQuery(target, locale)),
	);
	const body = await parseApiResponse<{ revisions: LayoutRevision[] }>(
		response,
		i18n._(msg`Failed to load the history`),
	);
	return body.revisions;
}

/** Make an earlier revision the draft. Nothing is published. */
export async function restoreLayoutRevision(
	target: LayoutTarget,
	locale: string,
	revisionId: string,
): Promise<LayoutWriteResult> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/visual-builder/restore`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ target, locale, revisionId }),
	});
	return parseApiResponse<LayoutWriteResult>(response, i18n._(msg`Failed to restore the revision`));
}

export async function publishLayout(
	target: LayoutTarget,
	locale: string,
	rev?: string,
): Promise<LayoutWriteResult> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/visual-builder/publish`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ target, locale, rev }),
	});
	return parseApiResponse<LayoutWriteResult>(response, i18n._(msg`Failed to publish`));
}
