import { setupI18n, type MessageDescriptor, type Messages } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { DEFAULT_LOCALE, getLocaleDir, resolveLocale } from "./config.js";
import { loadServerMessages } from "./loadServerMessages.js";

export interface AdminShellStrings {
	pageTitle: string;
	loading: string;
	loadFailed: string;
	reload: string;
}

const ADMIN_SHELL_MESSAGES = {
	pageTitle: msg({ id: "adminShell.pageTitle", message: "{siteName} Admin" }),
	loading: msg({ id: "adminShell.loading", message: "Loading {siteName}..." }),
	loadFailed: msg({
		id: "adminShell.loadFailed",
		message: "Could not load {siteName}. Reload the page to try again.",
	}),
	reload: msg({ id: "adminShell.reload", message: "Reload" }),
} satisfies Record<keyof AdminShellStrings, MessageDescriptor>;

// Pre-compiled English defaults so fallback interpolation works in production
// builds where Lingui omits the runtime ICU message compiler.
const ADMIN_SHELL_DEFAULTS: Messages = {
	[ADMIN_SHELL_MESSAGES.pageTitle.id]: [["siteName"], " Admin"],
	[ADMIN_SHELL_MESSAGES.loading.id]: ["Loading ", ["siteName"], "..."],
	[ADMIN_SHELL_MESSAGES.loadFailed.id]: [
		"Could not load ",
		["siteName"],
		". Reload the page to try again.",
	],
	[ADMIN_SHELL_MESSAGES.reload.id]: ["Reload"],
};

export function translateAdminShellStrings(
	locale: string,
	messages: Messages,
	siteName?: string,
): AdminShellStrings {
	const brand = siteName?.trim() || "EmDash";
	const catalog: Messages = { ...ADMIN_SHELL_DEFAULTS };
	for (const key of Object.keys(ADMIN_SHELL_DEFAULTS)) {
		const entry = messages[key];
		if (entry !== undefined && entry !== "" && (!Array.isArray(entry) || entry.length > 0)) {
			catalog[key] = entry;
		}
	}
	const i18n = setupI18n({ locale, messages: { [locale]: catalog } });
	return {
		pageTitle: i18n._(ADMIN_SHELL_MESSAGES.pageTitle.id, { siteName: brand }),
		loading: i18n._(ADMIN_SHELL_MESSAGES.loading.id, { siteName: brand }),
		loadFailed: i18n._(ADMIN_SHELL_MESSAGES.loadFailed.id, { siteName: brand }),
		reload: i18n._(ADMIN_SHELL_MESSAGES.reload.id),
	};
}

/**
 * A label with a count in it: its text for each plural category, or for an
 * exact count such as `=0`, with `{count}` where the number goes. `locale`
 * chooses the category, and is English when the label fell back to English.
 */
export interface VisualEditingCountLabel {
	locale: string;
	forms: Record<string, string>;
}

export interface VisualEditingToolbarLabels {
	publish: string;
	publishing: string;
	sessionExpired: string;
	refreshPage: string;
	publishFailed: string;
	editMode: string;
	openInAdmin: string;
	hideToolbar: string;
	draft: string;
	published: string;
	unpublishedChanges: string;
	unsaved: string;
	saving: string;
	saved: string;
	saveFailed: string;
	image: string;
	noImageSelected: string;
	altText: string;
	altTextPlaceholder: string;
	replaceImage: string;
	uploadImage: string;
	removeImage: string;
	mediaLibrary: string;
	back: string;
	loading: string;
	noImagesFound: string;
	mediaLoadFailed: string;
	uploadingFile: string;
	commentOnEntry: string;
	commentOnField: string;
	commentsOnEntryCount: string;
	commentsOnFieldCount: string;
	commentsOnEntry: string;
	commentsOnField: string;
	noOpenComments: string;
	newComment: string;
	comment: string;
	writeReply: string;
	reply: string;
	resolve: string;
	close: string;
	commentDeleted: string;
	deletedUser: string;
	unknownUser: string;
	unnamedUser: string;
	onField: string;
	onBlock: string;
	commentsLoadFailed: string;
	commentActionFailed: string;
	showMoreReplies: VisualEditingCountLabel;
	commentOnSelection: string;
	selectionTooLong: string;
	selectionOneParagraph: string;
	selectionUnsupported: string;
	selectionUnkeyed: string;
}

const TOOLBAR_MESSAGES = {
	publish: msg({ id: "visualEditing.publish", message: "Publish" }),
	publishing: msg({ id: "visualEditing.publishing", message: "Publishing…" }),
	sessionExpired: msg({
		id: "visualEditing.sessionExpired",
		message: "Editing session expired. Refresh the page to continue.",
	}),
	refreshPage: msg({ id: "visualEditing.refreshPage", message: "Refresh page" }),
	publishFailed: msg({
		id: "visualEditing.publishFailed",
		message: "Publish failed. Check your permissions and try again.",
	}),
	editMode: msg({ id: "visualEditing.editMode", message: "Edit mode" }),
	openInAdmin: msg({ id: "visualEditing.openInAdmin", message: "Open in admin" }),
	hideToolbar: msg({ id: "visualEditing.hideToolbar", message: "Hide toolbar" }),
	draft: msg({ id: "visualEditing.draft", message: "Draft" }),
	published: msg({ id: "visualEditing.published", message: "Published" }),
	unpublishedChanges: msg({
		id: "visualEditing.unpublishedChanges",
		message: "Unpublished changes",
	}),
	unsaved: msg({ id: "visualEditing.unsaved", message: "Unsaved" }),
	saving: msg({ id: "visualEditing.saving", message: "Saving…" }),
	saved: msg({ id: "visualEditing.saved", message: "Saved" }),
	saveFailed: msg({ id: "visualEditing.saveFailed", message: "Save failed" }),
	image: msg({ id: "visualEditing.image", message: "Image" }),
	noImageSelected: msg({ id: "visualEditing.noImageSelected", message: "No image selected" }),
	altText: msg({ id: "visualEditing.altText", message: "Alt text" }),
	altTextPlaceholder: msg({
		id: "visualEditing.altTextPlaceholder",
		message: "Describe the image",
	}),
	replaceImage: msg({ id: "visualEditing.replaceImage", message: "Replace" }),
	uploadImage: msg({ id: "visualEditing.uploadImage", message: "Upload" }),
	removeImage: msg({ id: "visualEditing.removeImage", message: "Remove" }),
	mediaLibrary: msg({ id: "visualEditing.mediaLibrary", message: "Media Library" }),
	back: msg({ id: "visualEditing.back", message: "Back" }),
	loading: msg({ id: "visualEditing.loading", message: "Loading…" }),
	noImagesFound: msg({ id: "visualEditing.noImagesFound", message: "No images found" }),
	mediaLoadFailed: msg({ id: "visualEditing.mediaLoadFailed", message: "Failed to load media" }),
	uploadingFile: msg({ id: "visualEditing.uploadingFile", message: "Uploading {filename}…" }),
	commentOnEntry: msg({ id: "visualEditing.commentOnEntry", message: "Comment on this entry" }),
	commentOnField: msg({ id: "visualEditing.commentOnField", message: "Comment on {field}" }),
	commentsOnEntryCount: msg({
		id: "visualEditing.commentsOnEntryCount",
		message: "Comments on this entry: {count} open",
	}),
	commentsOnFieldCount: msg({
		id: "visualEditing.commentsOnFieldCount",
		message: "Comments on {field}: {count} open",
	}),
	commentsOnEntry: msg({ id: "visualEditing.commentsOnEntry", message: "Comments on this entry" }),
	commentsOnField: msg({ id: "visualEditing.commentsOnField", message: "Comments on {field}" }),
	noOpenComments: msg({ id: "visualEditing.noOpenComments", message: "No open comments" }),
	newComment: msg({ id: "visualEditing.newComment", message: "Write a comment" }),
	comment: msg({ id: "visualEditing.comment", message: "Comment" }),
	writeReply: msg({ id: "visualEditing.writeReply", message: "Write a reply" }),
	reply: msg({ id: "visualEditing.reply", message: "Reply" }),
	resolve: msg({ id: "visualEditing.resolve", message: "Resolve" }),
	close: msg({ id: "visualEditing.close", message: "Close" }),
	commentDeleted: msg({ id: "visualEditing.commentDeleted", message: "Comment deleted" }),
	deletedUser: msg({ id: "visualEditing.deletedUser", message: "Deleted user" }),
	unknownUser: msg({ id: "visualEditing.unknownUser", message: "Unknown user" }),
	unnamedUser: msg({ id: "visualEditing.unnamedUser", message: "Unnamed user" }),
	onField: msg({ id: "visualEditing.onField", message: "On {field}" }),
	onBlock: msg({ id: "visualEditing.onBlock", message: "On a block" }),
	commentsLoadFailed: msg({
		id: "visualEditing.commentsLoadFailedReload",
		message: "Couldn’t load comments. Reload the page to try again.",
	}),
	commentActionFailed: msg({
		id: "visualEditing.commentActionFailed",
		message: "Couldn't save. Try again.",
	}),
	showMoreReplies: msg({
		id: "visualEditing.showMoreReplies",
		message: "{count, plural, one {Show # more reply} other {Show # more replies}}",
	}),
	commentOnSelection: msg({
		id: "visualEditing.commentOnSelection",
		message: "Comment on the selection",
	}),
	selectionTooLong: msg({
		id: "visualEditing.selectionTooLong",
		message: "That selection is too long to comment on",
	}),
	selectionOneParagraph: msg({
		id: "visualEditing.selectionOneParagraph",
		message: "Select text within one paragraph to comment on it",
	}),
	selectionUnsupported: msg({
		id: "visualEditing.selectionUnsupported",
		message: "Text here can’t take a comment. Comment on the whole field instead.",
	}),
	selectionUnkeyed: msg({
		id: "visualEditing.selectionUnkeyed",
		message: "This block can’t take a comment yet. Save the entry, then try again.",
	}),
} satisfies Record<keyof VisualEditingToolbarLabels, MessageDescriptor>;

function resolveToolbarMessage(messages: Messages, descriptor: MessageDescriptor): string {
	const translated = descriptor.id ? messages[descriptor.id] : undefined;
	if (typeof translated === "string") return translated;
	// Simple {name} placeholders are kept for the toolbar script to fill in.
	if (
		Array.isArray(translated) &&
		translated.every((token) => typeof token === "string" || token.length === 1)
	) {
		return translated
			.map((token) => (typeof token === "string" ? token : `{${token[0]}}`))
			.join("");
	}
	return descriptor.message ?? "";
}

const ICU_PLURAL_RE = /^\{\s*\w+\s*,\s*plural\s*,(.*)\}$/s;
const EXACT_COUNT_RE = /^\d+$/;

/** The forms of an ICU plural message whose forms hold only text and `#`. */
function icuCountForms(message: string): Record<string, string> {
	const [, cases = ""] = ICU_PLURAL_RE.exec(message) ?? [];
	const forms: Record<string, string> = {};
	let at = 0;
	while (cases.slice(at).trim()) {
		const open = cases.indexOf("{", at);
		const close = cases.indexOf("}", open);
		const key = cases.slice(at, open).trim();
		const text = cases.slice(open + 1, close);
		if (open === -1 || close === -1 || !key || text.includes("{")) return {};
		forms[key] = text.replaceAll("#", "{count}");
		at = close + 1;
	}
	return forms;
}

/** The forms of a compiled plural message, or `null` if it has anything the toolbar can't fill in. */
function compiledCountForms(message: unknown): Record<string, string> | null {
	if (!Array.isArray(message)) return null;
	const parts: unknown[] = message;
	const at = parts.findIndex((part) => Array.isArray(part) && part[1] === "plural");
	const plural = parts[at];
	if (
		!Array.isArray(plural) ||
		parts.some((part, index) => index !== at && typeof part !== "string")
	) {
		return null;
	}
	const before = parts.slice(0, at).join("");
	const after = parts.slice(at + 1).join("");
	const [count, , cases]: unknown[] = plural;
	if (typeof cases !== "object" || cases === null) return null;
	const forms: Record<string, string> = {};
	for (const [key, tokens] of Object.entries(cases)) {
		// Skips `offset`, the only entry that isn't a form.
		if (!Array.isArray(tokens)) continue;
		let text = before;
		for (const token of tokens) {
			if (typeof token === "string") text += token === "#" ? "{count}" : token;
			else if (Array.isArray(token) && token.length === 1 && typeof token[0] === "string") {
				text += token[0] === count ? "{count}" : `{${token[0]}}`;
			} else return null;
		}
		forms[EXACT_COUNT_RE.test(key) ? `=${key}` : key] = text + after;
	}
	return forms;
}

function sameForms(a: Record<string, string>, b: Record<string, string>): boolean {
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function resolveToolbarCountMessage(
	messages: Messages,
	descriptor: MessageDescriptor,
	locale: string,
): VisualEditingCountLabel {
	const source = icuCountForms(descriptor.message ?? "");
	const translated = descriptor.id ? messages[descriptor.id] : undefined;
	const forms =
		typeof translated === "string" ? icuCountForms(translated) : compiledCountForms(translated);
	// An untranslated message compiles to the English source, whose forms follow English plural rules.
	if (forms?.other === undefined || sameForms(forms, source)) {
		return { locale: DEFAULT_LOCALE, forms: source };
	}
	return { locale, forms };
}

export function translateVisualEditingToolbarLabels(
	messages: Messages,
	locale: string = DEFAULT_LOCALE,
): VisualEditingToolbarLabels {
	return {
		publish: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.publish),
		publishing: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.publishing),
		sessionExpired: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.sessionExpired),
		refreshPage: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.refreshPage),
		publishFailed: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.publishFailed),
		editMode: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.editMode),
		openInAdmin: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.openInAdmin),
		hideToolbar: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.hideToolbar),
		draft: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.draft),
		published: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.published),
		unpublishedChanges: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.unpublishedChanges),
		unsaved: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.unsaved),
		saving: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.saving),
		saved: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.saved),
		saveFailed: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.saveFailed),
		image: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.image),
		noImageSelected: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.noImageSelected),
		altText: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.altText),
		altTextPlaceholder: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.altTextPlaceholder),
		replaceImage: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.replaceImage),
		uploadImage: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.uploadImage),
		removeImage: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.removeImage),
		mediaLibrary: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.mediaLibrary),
		back: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.back),
		loading: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.loading),
		noImagesFound: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.noImagesFound),
		mediaLoadFailed: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.mediaLoadFailed),
		uploadingFile: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.uploadingFile),
		commentOnEntry: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentOnEntry),
		commentOnField: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentOnField),
		commentsOnEntryCount: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentsOnEntryCount),
		commentsOnFieldCount: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentsOnFieldCount),
		commentsOnEntry: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentsOnEntry),
		commentsOnField: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentsOnField),
		noOpenComments: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.noOpenComments),
		newComment: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.newComment),
		comment: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.comment),
		writeReply: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.writeReply),
		reply: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.reply),
		resolve: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.resolve),
		close: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.close),
		commentDeleted: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentDeleted),
		deletedUser: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.deletedUser),
		unknownUser: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.unknownUser),
		unnamedUser: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.unnamedUser),
		onField: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.onField),
		onBlock: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.onBlock),
		commentsLoadFailed: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentsLoadFailed),
		commentActionFailed: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentActionFailed),
		showMoreReplies: resolveToolbarCountMessage(messages, TOOLBAR_MESSAGES.showMoreReplies, locale),
		commentOnSelection: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.commentOnSelection),
		selectionTooLong: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.selectionTooLong),
		selectionOneParagraph: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.selectionOneParagraph),
		selectionUnsupported: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.selectionUnsupported),
		selectionUnkeyed: resolveToolbarMessage(messages, TOOLBAR_MESSAGES.selectionUnkeyed),
	};
}

export { loadServerMessages } from "./loadServerMessages.js";

/** Text for the page a share link shows once it has expired or been turned off. */
export interface PreviewLinkPageLabels {
	locale: string;
	dir: "ltr" | "rtl";
	expired: string;
	revoked: string;
	askForNewLink: string;
	openInAdmin: string;
}

const PREVIEW_LINK_PAGE_MESSAGES = {
	expired: msg({ id: "previewLinkPage.expired", message: "This preview link has expired" }),
	revoked: msg({ id: "previewLinkPage.revoked", message: "This preview link was turned off" }),
	askForNewLink: msg({
		id: "previewLinkPage.askForNewLink",
		message: "Ask the person who shared it for a new link.",
	}),
	openInAdmin: msg({ id: "previewLinkPage.openInAdmin", message: "Open in EmDash" }),
} satisfies Record<keyof Omit<PreviewLinkPageLabels, "locale" | "dir">, MessageDescriptor>;

export async function loadPreviewLinkPageLabels(request: Request): Promise<PreviewLinkPageLabels> {
	const locale = resolveLocale(request);
	const messages: Messages = await loadServerMessages(locale);
	return {
		locale,
		dir: getLocaleDir(locale),
		expired: resolveToolbarMessage(messages, PREVIEW_LINK_PAGE_MESSAGES.expired),
		revoked: resolveToolbarMessage(messages, PREVIEW_LINK_PAGE_MESSAGES.revoked),
		askForNewLink: resolveToolbarMessage(messages, PREVIEW_LINK_PAGE_MESSAGES.askForNewLink),
		openInAdmin: resolveToolbarMessage(messages, PREVIEW_LINK_PAGE_MESSAGES.openInAdmin),
	};
}

export async function loadVisualEditingToolbarLabels(
	request: Request,
): Promise<VisualEditingToolbarLabels> {
	const locale = resolveLocale(request);
	const messages: Messages = await loadServerMessages(locale);
	return translateVisualEditingToolbarLabels(messages, locale);
}
