/**
 * The visual editing toolbar's comment popover. The toolbar draws the badges
 * itself and loads this module the first time someone opens one, through the
 * island on the `/_emdash/visual-editing/comments` page. It reaches the module
 * through `EditorialCommentsHost.mount`.
 */

import { UserAvatar } from "@emdash-cms/admin/internal/user-avatar";
import {
	FloatingFocusManager,
	FloatingPortal,
	autoUpdate,
	offset,
	shift,
	useDismiss,
	useFloating,
	useInteractions,
	useMergeRefs,
	useRole,
	type Middleware,
} from "@floating-ui/react";
import { ArrowSquareOut, ArrowUp, CheckCircle, X } from "@phosphor-icons/react";
import * as React from "react";
import { createRoot } from "react-dom/client";

import { apiPath } from "../utils/api-path.js";
import { EDITORIAL_HIGHLIGHT } from "./editorial-highlight.js";
import {
	INLINE_EDITOR_UI_STYLES,
	originStyle,
	transformOrigin,
	useInlineUiRoot,
} from "./inline-editor-ui.js";

export interface CommentsPerson {
	id: string;
	name: string | null;
	avatarUrl?: string | null;
}

export interface CommentsCommentView {
	id: string;
	author: CommentsPerson | null;
	body: string;
	createdAt: string;
	deletedAt: string | null;
}

export interface CommentsThreadView {
	id: string;
	anchor: { type: string; field?: string; quote?: string };
	status: "open" | "resolved";
	comments: CommentsCommentView[];
	mentions?: CommentsPerson[];
	can?: { resolve?: boolean };
}

/**
 * A label with a count in it: its text for each plural category of `locale`,
 * or for an exact count such as `=0`, with `{count}` where the number goes.
 */
export interface CommentsCountLabel {
	locale: string;
	forms: Record<string, string>;
}

export interface CommentsLabels {
	openInAdmin: string;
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
	showMoreReplies: CommentsCountLabel;
}

export interface CommentsPopoverOptions {
	/** The badge that opened the popover; focus goes back to it on Escape or Close. */
	anchor: HTMLElement;
	/** The text the popover is about; it sits next to this instead of the badge. */
	position?: { getBoundingClientRect(): DOMRect; contextElement?: Element } | null;
	/**
	 * Set when the popover was opened from the keyboard in an inline editor: focus
	 * moves into the popover and goes back to this element on close.
	 */
	returnFocus?: HTMLElement | null;
	title: string;
	/** The top-level field new threads go on, or `null` for entry threads. */
	field: string | null;
	threads: CommentsThreadView[];
	/** Labels for the fields of threads shown in an entry's popover. */
	fieldLabels?: Record<string, string>;
	loadFailed: boolean;
	labels: CommentsLabels;
	/** `/_emdash/api/content/{collection}/{id}/threads` */
	threadsUrl: string;
	/** `/_emdash/admin/content/{collection}/{id}` */
	adminUrl: string;
	adminTarget: string;
	/** Starts a thread on text in an inline editor: the new comment goes on this anchor. */
	draft?: { anchor: { type: string; field?: string; quote?: string } } | null;
	/** A thread to scroll to and mark, opened from its highlight. Focus stays in the editor unless `returnFocus` is set. */
	focusThreadId?: string | null;
	/** Every thread on the same text as `focusThreadId`; the popover shows only these. */
	threadIds?: string[] | null;
	/** Sends a thread write and resolves to the thread it returns. */
	request: (url: string, method: "POST" | "PATCH", payload: unknown) => Promise<CommentsThreadView>;
	onThreadChange: (thread: CommentsThreadView) => void;
	onClose: () => void;
}

export interface CommentsPopoverHandle {
	open(options: CommentsPopoverOptions): void;
	close(): void;
}

const MENTION_RE = /<@([^<>\s]{1,64})>/g;
const TYPED_TOKEN_START_RE = /<@/g;
const PLACEHOLDER_RE = /\{(\w+)\}/g;

/** A thread with more comments than this shows only its first and its last `SHOWN_LAST`. */
const COLLAPSE_OVER = 4;
const SHOWN_LAST = 2;

const ANCHOR_GAP = 6;
const VIEWPORT_MARGIN = 8;
const MAX_HEIGHT = 480;
/** With less room than this on both sides of its anchor, the popover covers the anchor. */
const MIN_SIDE_ROOM = 240;

export interface CommentsPlacement {
	side: "above" | "below" | "cover";
	maxHeight: number;
}

/** Keeps `current` while that side still has room, so the popover doesn't jump as its content grows. */
export function placeCommentsPopover(
	anchor: { top: number; bottom: number },
	viewportHeight: number,
	contentHeight: number,
	current: CommentsPlacement["side"] | null,
): CommentsPlacement {
	const room = {
		above: anchor.top - ANCHOR_GAP - VIEWPORT_MARGIN,
		below: viewportHeight - anchor.bottom - ANCHOR_GAP - VIEWPORT_MARGIN,
	};
	const wanted = Math.min(contentHeight, MAX_HEIGHT);
	const roomier = room.below >= room.above ? "below" : "above";
	let side: CommentsPlacement["side"];
	if (current && current !== "cover" && room[current] >= Math.min(wanted, MIN_SIDE_ROOM)) {
		side = current;
	} else if (current === "cover" && room[roomier] < MIN_SIDE_ROOM) {
		side = "cover";
	} else if (wanted <= room.below) {
		side = "below";
	} else if (wanted <= room.above) {
		side = "above";
	} else {
		side = room[roomier] >= MIN_SIDE_ROOM ? roomier : "cover";
	}
	const available = side === "cover" ? viewportHeight - 2 * VIEWPORT_MARGIN : room[side];
	return { side, maxHeight: Math.min(MAX_HEIGHT, available) };
}

function unscrolledHeight(dialog: HTMLElement): number {
	const body = dialog.querySelector<HTMLElement>(".emdash-comments-body");
	if (!body) return dialog.offsetHeight;
	return dialog.offsetHeight - body.clientHeight + body.scrollHeight;
}

/**
 * Applies `placeCommentsPopover`. It reads its last placement from a ref,
 * since floating-ui keeps the first copy of a middleware.
 */
function commentsPlacement(last: React.RefObject<CommentsPlacement | null>): Middleware {
	return {
		name: "commentsPlacement",
		fn: ({ placement, rects, elements }) => {
			const rect = elements.reference.getBoundingClientRect();
			// An on-screen keyboard shrinks only the visual viewport.
			const visible = window.visualViewport;
			const visibleTop = visible?.offsetTop ?? 0;
			const viewportHeight = visible?.height ?? document.documentElement.clientHeight;
			const anchor = { top: rect.top - visibleTop, bottom: rect.bottom - visibleTop };
			const height = unscrolledHeight(elements.floating);
			const next = placeCommentsPopover(anchor, viewportHeight, height, last.current?.side ?? null);
			last.current = next;
			elements.floating.style.setProperty("--emdash-comments-room", `${next.maxHeight}px`);
			const wanted = next.side === "above" ? "top-end" : "bottom-end";
			if (placement !== wanted) return { reset: { placement: wanted } };
			if (next.side !== "cover") return { data: next };
			const bottomLimit = viewportHeight - VIEWPORT_MARGIN - Math.min(height, next.maxHeight);
			const top = Math.max(VIEWPORT_MARGIN, Math.min(anchor.top, bottomLimit));
			return { y: rects.reference.y + top - anchor.top, data: next };
		},
	};
}

/**
 * Kept by thread while the popover is closed: unsent text, and sends still in
 * flight, with the text they sent and whether they were saved.
 */
interface Sending {
	sent: string;
	saved: Promise<boolean>;
}

interface DraftStore {
	text: Map<string, string>;
	sending: Map<string, Sending>;
}

function createDraftStore(): DraftStore {
	return { text: new Map(), sending: new Map() };
}

const DraftsContext = React.createContext<DraftStore>(createDraftStore());

function fillLabel(label: string, values: Record<string, string>): string {
	return label.replace(PLACEHOLDER_RE, (match, name: string) => values[name] ?? match);
}

function fillCountLabel({ locale, forms }: CommentsCountLabel, count: number): string {
	const form =
		forms[`=${count}`] ?? forms[new Intl.PluralRules(locale).select(count)] ?? forms.other ?? "";
	return fillLabel(form, { count: count.toLocaleString(locale) });
}

function threadUrlOf(options: CommentsPopoverOptions, threadId: string): string {
	return `${options.threadsUrl}${String(apiPath`/${threadId}`)}`;
}

function replyDraftKey(options: CommentsPopoverOptions, threadId: string): string {
	return `${threadUrlOf(options, threadId)} reply`;
}

function personName(person: CommentsPerson, unnamed: string): string {
	return person.name?.trim() || unnamed;
}

function Quote({ quote }: { quote: string }) {
	return (
		<p className="emdash-comments-quote" dir="auto" title={quote}>
			<mark className="emdash-comments-quote-text">{quote}</mark>
		</p>
	);
}

function CommentText({
	text,
	names,
	unknown,
}: {
	text: string;
	names: Map<string, string>;
	unknown: string;
}) {
	const parts: React.ReactNode[] = [];
	let last = 0;
	for (const match of text.matchAll(MENTION_RE)) {
		if (match.index > last) parts.push(text.slice(last, match.index));
		parts.push(
			<span key={match.index} className="emdash-comments-mention" dir="auto">
				@{names.get(match[1]!) ?? unknown}
			</span>,
		);
		last = match.index + match[0].length;
	}
	if (last < text.length) parts.push(text.slice(last));
	return <>{parts}</>;
}

function formatTime(value: string): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	const now = new Date();
	const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
	const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	if (seconds < 60) return relative.format(0, "second");
	if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), "minute");
	if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3600), "hour");
	if (seconds < 604_800) return relative.format(-Math.floor(seconds / 86_400), "day");
	return date.toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
	});
}

function formatFullTime(value: string): string | undefined {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return undefined;
	return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function CommentForm({
	label,
	submitLabel,
	failedLabel,
	draftKey,
	textareaRef,
	onSubmit,
}: {
	label: string;
	submitLabel: string;
	failedLabel: string;
	draftKey: string;
	textareaRef?: React.Ref<HTMLTextAreaElement>;
	onSubmit: (body: string) => Promise<void>;
}) {
	const id = React.useId();
	const drafts = React.useContext(DraftsContext);
	const [value, setValue] = React.useState(() => drafts.text.get(draftKey) ?? "");
	const [error, setError] = React.useState("");
	const formRef = React.useRef<HTMLFormElement>(null);

	function change(next: string) {
		setValue(next);
		if (next) drafts.text.set(draftKey, next);
		else drafts.text.delete(draftKey);
	}

	// A send outlives the popover that started it, so a reopened form waits for
	// it instead of allowing it to be sent again.
	const [sending, setSending] = React.useState(() => drafts.sending.get(draftKey) ?? null);
	const busy = sending !== null;
	React.useEffect(() => {
		if (!sending) return;
		let mounted = true;
		const settle = async () => {
			const saved = await sending.saved;
			if (!mounted) return;
			setSending(null);
			if (saved) setValue((current) => (current === sending.sent ? "" : current));
			else setError(failedLabel);
		};
		void settle();
		return () => {
			mounted = false;
		};
	}, [sending, failedLabel]);

	function submit(event: React.FormEvent) {
		event.preventDefault();
		const text = value.trim();
		if (!text || busy) return;
		const sent = value;
		const saved = onSubmit(text.replace(TYPED_TOKEN_START_RE, "<\u200B@")).then(
			() => true,
			(err: unknown) => {
				console.error("[emdash] Comment request failed:", err);
				return false;
			},
		);
		const next = { sent, saved };
		drafts.sending.set(draftKey, next);
		const forget = async () => {
			const ok = await saved;
			drafts.sending.delete(draftKey);
			if (ok && drafts.text.get(draftKey) === sent) drafts.text.delete(draftKey);
		};
		void forget();
		setError("");
		setSending(next);
	}

	return (
		<form ref={formRef} className="emdash-comments-form" onSubmit={submit}>
			<label htmlFor={id} className="emdash-inline-ui-sr-only">
				{label}
			</label>
			<div className="emdash-comments-composer" data-busy={busy ? "" : undefined}>
				<textarea
					ref={textareaRef}
					id={id}
					className="emdash-comments-textarea"
					placeholder={label}
					readOnly={busy}
					rows={1}
					// `auto` makes an empty field left-to-right, which would put the placeholder on the far side of a right-to-left page.
					dir={value ? "auto" : undefined}
					value={value}
					onChange={(event) => change(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
							event.preventDefault();
							formRef.current?.requestSubmit();
						}
					}}
				/>
				<button
					type="submit"
					className="emdash-comments-send"
					aria-label={submitLabel}
					title={submitLabel}
					data-ready={value.trim() ? "" : undefined}
					disabled={busy || !value.trim()}
				>
					{busy ? (
						<span className="emdash-comments-spinner" aria-hidden="true" />
					) : (
						<ArrowUp weight="bold" aria-hidden="true" />
					)}
				</button>
			</div>
			<p className="emdash-inline-ui-field-error" role="alert">
				{error}
			</p>
		</form>
	);
}

function Thread({
	thread,
	options,
	textareaRef,
	onChange,
	marked,
	positioned,
	beside,
	expanded,
	onExpand,
	replying,
	onReply,
}: {
	thread: CommentsThreadView;
	options: CommentsPopoverOptions;
	textareaRef: (element: HTMLTextAreaElement | null) => void;
	onChange: (thread: CommentsThreadView, focus: string) => void;
	marked: boolean;
	/** Whether the popover has its final position, so scrolling to the thread can't scroll the page. */
	positioned: boolean;
	/** Whether the popover sits beside the thread's text, whose highlight already shows the quote. */
	beside: boolean;
	expanded: boolean;
	onExpand: () => void;
	/** Whether a thread in a list shows its reply box. Beside its text, it always does. */
	replying: boolean;
	onReply: () => void;
}) {
	const { labels } = options;
	const names = new Map<string, string>();
	for (const person of thread.mentions ?? []) {
		names.set(person.id, personName(person, labels.unnamedUser));
	}
	const threadUrl = threadUrlOf(options, thread.id);
	const [resolving, setResolving] = React.useState(false);
	const [resolveError, setResolveError] = React.useState("");
	const itemRef = React.useRef<HTMLLIElement>(null);
	const firstHiddenRef = React.useRef<HTMLLIElement>(null);
	const focusFirstHidden = React.useRef(false);
	const otherField = options.field === null ? thread.anchor.field : undefined;
	const { comments } = thread;
	const collapsible = comments.length > COLLAPSE_OVER;
	const hiddenCount = collapsible && !expanded ? comments.length - 1 - SHOWN_LAST : 0;

	React.useEffect(() => {
		if (marked && positioned) itemRef.current?.scrollIntoView({ block: "nearest" });
	}, [marked, positioned]);

	// The button that showed them is gone, so focus goes to the first comment it showed.
	React.useEffect(() => {
		if (!expanded || !focusFirstHidden.current) return;
		focusFirstHidden.current = false;
		firstHiddenRef.current?.focus();
	}, [expanded]);

	async function resolve() {
		setResolving(true);
		setResolveError("");
		try {
			onChange(await options.request(threadUrl, "PATCH", { status: "resolved" }), "dialog");
		} catch (err) {
			console.error("[emdash] Resolve failed:", err);
			setResolving(false);
			setResolveError(labels.commentActionFailed);
		}
	}

	function renderComment(comment: CommentsCommentView, index: number) {
		const name = comment.author
			? personName(comment.author, labels.unnamedUser)
			: labels.deletedUser;
		return (
			<li
				key={comment.id}
				ref={collapsible && index === 1 ? firstHiddenRef : undefined}
				tabIndex={collapsible && index === 1 ? -1 : undefined}
				className="emdash-comments-comment"
			>
				<span className="emdash-comments-avatar" aria-hidden="true">
					{comment.author && <UserAvatar user={comment.author} size={24} />}
				</span>
				<div className="emdash-comments-meta">
					<span className="emdash-comments-byline">
						<span className="emdash-comments-author" dir="auto" title={name}>
							{name}
						</span>
						<time dateTime={comment.createdAt} title={formatFullTime(comment.createdAt)}>
							<bdi>{formatTime(comment.createdAt)}</bdi>
						</time>
					</span>
					{index === 0 && (
						<span className="emdash-comments-thread-actions">
							<a
								className="emdash-comments-icon-button emdash-comments-admin"
								href={`${options.adminUrl}?thread=${encodeURIComponent(thread.id)}`}
								target={options.adminTarget}
								aria-label={labels.openInAdmin}
								title={labels.openInAdmin}
							>
								<ArrowSquareOut aria-hidden="true" />
							</a>
							{thread.can?.resolve && (
								<button
									type="button"
									className="emdash-comments-icon-button"
									aria-label={labels.resolve}
									title={labels.resolve}
									disabled={resolving}
									onClick={resolve}
								>
									<CheckCircle aria-hidden="true" />
								</button>
							)}
						</span>
					)}
				</div>
				{comment.deletedAt ? (
					<p className="emdash-comments-text" data-deleted="">
						{labels.commentDeleted}
					</p>
				) : (
					<p className="emdash-comments-text" dir="auto">
						<CommentText text={comment.body} names={names} unknown={labels.unknownUser} />
					</p>
				)}
			</li>
		);
	}

	return (
		<li ref={itemRef} className="emdash-comments-thread" data-marked={marked ? "" : undefined}>
			{otherField && (
				<p className="emdash-comments-heading">
					{fillLabel(labels.onField, { field: options.fieldLabels?.[otherField] ?? otherField })}
				</p>
			)}
			{thread.anchor.type === "block" && !beside && (
				<p className="emdash-comments-heading">{labels.onBlock}</p>
			)}
			{thread.anchor.type === "text" && !beside && <Quote quote={thread.anchor.quote ?? ""} />}
			<ol className="emdash-comments-list">
				{hiddenCount > 0 ? (
					<>
						{renderComment(comments[0]!, 0)}
						<li className="emdash-comments-more">
							<button
								type="button"
								className="emdash-comments-text-button"
								onClick={() => {
									focusFirstHidden.current = true;
									onExpand();
								}}
							>
								{fillCountLabel(labels.showMoreReplies, hiddenCount)}
							</button>
						</li>
						{comments
							.slice(-SHOWN_LAST)
							.map((comment, index) =>
								renderComment(comment, comments.length - SHOWN_LAST + index),
							)}
					</>
				) : (
					comments.map((comment, index) => renderComment(comment, index))
				)}
			</ol>
			{resolveError && (
				<p className="emdash-inline-ui-field-error" role="alert">
					{resolveError}
				</p>
			)}
			{beside || replying ? (
				<CommentForm
					label={labels.writeReply}
					submitLabel={labels.reply}
					failedLabel={labels.commentActionFailed}
					draftKey={replyDraftKey(options, thread.id)}
					textareaRef={textareaRef}
					onSubmit={async (body) => {
						onChange(await options.request(`${threadUrl}/comments`, "POST", { body }), thread.id);
					}}
				/>
			) : (
				<button
					type="button"
					className="emdash-comments-text-button emdash-comments-reply"
					onClick={onReply}
				>
					{labels.reply}
				</button>
			)}
		</li>
	);
}

function CommentsPopover({
	options,
	onDismiss,
}: {
	options: CommentsPopoverOptions;
	onDismiss: () => void;
}) {
	const { anchor, labels } = options;
	const [threads, setThreads] = React.useState(options.threads);
	// Cleared once its thread is saved.
	const [draft, setDraft] = React.useState(options.draft ?? null);
	// Opened from text in an inline editor, the popover shows only that text's threads.
	const scoped = Boolean(options.focusThreadId || options.draft);
	const [shownIds, setShownIds] = React.useState<string[]>(() => {
		if (!options.focusThreadId) return [];
		const ids = new Set(options.threadIds ?? []);
		ids.add(options.focusThreadId);
		return [...ids];
	});
	const shownThreads = scoped ? threads.filter((thread) => shownIds.includes(thread.id)) : threads;
	// Kept apart from state because resolves can finish together, before the popover renders again.
	const [openShown] = React.useState(() => new Set(shownThreads.map((thread) => thread.id)));
	// Beside its text, whose highlight shows what the comments are on, the popover has no title row.
	const beside = scoped && (shownThreads.length > 0 || draft !== null);
	const newCommentKey = `${options.threadsUrl} new ${options.field ?? ""}${draft ? ` ${JSON.stringify(draft.anchor)}` : ""}`;
	const [focus, setFocus] = React.useState<string | null>(null);
	const drafts = React.useContext(DraftsContext);
	// A thread that opened in full stays in full, so sending a reply doesn't fold away what was just read.
	const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(
		() =>
			new Set(
				options.threads
					.filter((thread) => thread.comments.length <= COLLAPSE_OVER)
					.map((thread) => thread.id),
			),
	);
	const [replying, setReplying] = React.useState<ReadonlySet<string>>(() => {
		const keys = new Set([...drafts.text.keys(), ...drafts.sending.keys()]);
		const ids = options.threads.map((thread) => thread.id);
		return new Set(ids.filter((id) => keys.has(replyDraftKey(options, id))));
	});
	const dialogRef = React.useRef<HTMLDivElement | null>(null);
	const returnFocusRef = React.useRef<HTMLElement | null>(options.returnFocus ?? anchor);
	const newCommentRef = React.useRef<HTMLTextAreaElement | null>(null);
	const replyRefs = React.useRef(new Map<string, HTMLTextAreaElement>());
	const markedReplyRef = React.useRef<HTMLTextAreaElement | null>(null);
	const placementRef = React.useRef<CommentsPlacement | null>(null);
	const titleId = React.useId();

	const { refs, floatingStyles, context, isPositioned, middlewareData } = useFloating({
		open: true,
		onOpenChange: (open) => {
			if (!open) onDismiss();
		},
		elements: { reference: anchor },
		placement: "bottom-end",
		middleware: [
			offset(ANCHOR_GAP),
			commentsPlacement(placementRef),
			shift({ padding: VIEWPORT_MARGIN }),
			transformOrigin(),
		],
		whileElementsMounted: autoUpdate,
	});
	const placed: CommentsPlacement | undefined = middlewareData.commentsPlacement;
	const side = placed?.side ?? "below";
	React.useLayoutEffect(() => {
		if (options.position) refs.setPositionReference(options.position);
	}, [options.position, refs]);
	const dismiss = useDismiss(context, {
		// The badge toggles the popover itself.
		outsidePress: (event) => !(event.target instanceof Node && anchor.contains(event.target)),
	});
	const role = useRole(context, { role: "dialog" });
	const { getFloatingProps } = useInteractions([dismiss, role]);
	const setDialog = useMergeRefs([refs.setFloating, dialogRef]);

	React.useEffect(() => {
		if (focus === null) return;
		const target =
			focus === "new" ? newCommentRef.current : (replyRefs.current.get(focus) ?? dialogRef.current);
		target?.focus();
		setFocus(null);
	}, [focus]);

	function change(thread: CommentsThreadView, nextFocus: string) {
		setThreads((current) => {
			const index = current.findIndex((existing) => existing.id === thread.id);
			if (thread.status !== "open") return current.filter((existing) => existing.id !== thread.id);
			if (index === -1) return [...current, thread];
			return current.map((existing) => (existing.id === thread.id ? thread : existing));
		});
		if (!threads.some((existing) => existing.id === thread.id)) {
			setExpanded((ids) => new Set(ids).add(thread.id));
		}
		options.onThreadChange(thread);
		if (thread.status !== "open") {
			openShown.delete(thread.id);
			// Resolving the last thread shown leaves nothing to show.
			if (scoped && openShown.size === 0) {
				onDismiss();
				return;
			}
		}
		setFocus(nextFocus);
	}

	// A thread opened by clicking its highlight leaves focus in the editor.
	const leaveFocus = Boolean(options.focusThreadId) && !options.returnFocus;

	return (
		<FloatingFocusManager
			context={context}
			// Focusing the popover before it has its position would scroll the page to where it starts out.
			disabled={!isPositioned}
			modal={false}
			initialFocus={
				options.draft
					? newCommentRef
					: options.focusThreadId
						? leaveFocus
							? -1
							: markedReplyRef
						: dialogRef
			}
			returnFocus={leaveFocus ? false : returnFocusRef}
		>
			<div
				ref={setDialog}
				style={{ ...floatingStyles, ...originStyle(middlewareData.transformOrigin) }}
				className="emdash-inline-ui-menu emdash-comments"
				tabIndex={-1}
				aria-labelledby={beside ? undefined : titleId}
				aria-label={beside ? options.title : undefined}
				data-emdash-comments=""
				data-beside={beside ? "" : undefined}
				data-side={side}
				{...getFloatingProps()}
			>
				{beside ? (
					// Outside the body, so it stays put while the body scrolls.
					<button
						type="button"
						className="emdash-comments-icon-button emdash-comments-close"
						aria-label={labels.close}
						title={labels.close}
						onClick={onDismiss}
					>
						<X aria-hidden="true" />
					</button>
				) : (
					<div className="emdash-comments-header">
						<h2 id={titleId} className="emdash-comments-title">
							{options.title}
						</h2>
						<button
							type="button"
							className="emdash-inline-ui-button"
							aria-label={labels.close}
							title={labels.close}
							onClick={onDismiss}
						>
							<X aria-hidden="true" />
						</button>
					</div>
				)}
				<div className="emdash-comments-body">
					{options.loadFailed && (
						<p className="emdash-inline-ui-field-error" role="alert">
							{labels.commentsLoadFailed}
						</p>
					)}
					{shownThreads.length ? (
						<ul className="emdash-comments-threads">
							{shownThreads.map((thread) => (
								<Thread
									key={thread.id}
									thread={thread}
									options={options}
									onChange={change}
									marked={thread.id === options.focusThreadId}
									positioned={isPositioned}
									beside={beside}
									expanded={expanded.has(thread.id)}
									onExpand={() => setExpanded((ids) => new Set(ids).add(thread.id))}
									replying={replying.has(thread.id)}
									onReply={() => {
										setReplying((ids) => new Set(ids).add(thread.id));
										setFocus(thread.id);
									}}
									textareaRef={(element) => {
										if (thread.id === options.focusThreadId) markedReplyRef.current = element;
										if (element) replyRefs.current.set(thread.id, element);
										else replyRefs.current.delete(thread.id);
									}}
								/>
							))}
						</ul>
					) : options.loadFailed || scoped ? null : (
						<p className="emdash-comments-empty">{labels.noOpenComments}</p>
					)}
					{(!scoped || draft) && (
						<CommentForm
							// A comment on a selection keeps its own unsent text, apart from the field's.
							key={newCommentKey}
							label={labels.newComment}
							submitLabel={labels.comment}
							failedLabel={labels.commentActionFailed}
							draftKey={newCommentKey}
							textareaRef={newCommentRef}
							onSubmit={async (body) => {
								const anchorValue =
									draft?.anchor ??
									(options.field ? { type: "field", field: options.field } : { type: "entry" });
								const created = await options.request(options.threadsUrl, "POST", {
									anchor: anchorValue,
									body,
								});
								if (scoped) {
									openShown.add(created.id);
									setShownIds((ids) => [...ids, created.id]);
								}
								change(created, scoped ? created.id : "new");
								setDraft(null);
							}}
						/>
					)}
				</div>
			</div>
		</FloatingFocusManager>
	);
}

function CommentsLayer({
	current,
	drafts,
	onDismiss,
}: {
	current: { options: CommentsPopoverOptions; key: number } | null;
	drafts: DraftStore;
	onDismiss: (key: number) => void;
}) {
	const root = useInlineUiRoot();
	if (!root) return null;
	return (
		<FloatingPortal root={root}>
			<style>{COMMENTS_STYLES}</style>
			{current && (
				<DraftsContext.Provider value={drafts}>
					<CommentsPopover
						key={current.key}
						options={current.options}
						onDismiss={() => onDismiss(current.key)}
					/>
				</DraftsContext.Provider>
			)}
		</FloatingPortal>
	);
}

/** Mounts the popover's root at the end of `document.body`; it shows one popover at a time. */
export function mountEditorialComments(): CommentsPopoverHandle {
	const container = document.createElement("div");
	container.style.display = "contents";
	document.body.append(container);
	const root = createRoot(container);
	const drafts = createDraftStore();
	let current: { options: CommentsPopoverOptions; key: number } | null = null;
	let nextKey = 0;

	function render() {
		root.render(<CommentsLayer current={current} drafts={drafts} onDismiss={dismiss} />);
	}
	// A popover can ask to close after another has replaced it, when a slow
	// request settles; only the popover still shown may close.
	function dismiss(key: number) {
		const closing = current;
		if (!closing || closing.key !== key) return;
		current = null;
		render();
		closing.options.onClose();
	}

	return {
		open(options) {
			const replaced = current;
			current = { options, key: ++nextKey };
			render();
			replaced?.options.onClose();
		},
		close() {
			if (current) dismiss(current.key);
		},
	};
}

/**
 * The island Astro builds this module from. It renders nothing; the toolbar
 * imports the module and calls `mount`.
 */
export const EditorialCommentsHost = Object.assign(
	function EditorialCommentsHost() {
		return null;
	},
	{ mount: mountEditorialComments },
);

const COMMENTS_STYLES = `
	${INLINE_EDITOR_UI_STYLES}
	@keyframes emdash-comments-in {
		from {
			opacity: 0;
			scale: 0.97;
			translate: 0 var(--emdash-comments-rise);
		}
	}
	@keyframes emdash-comments-fade-in {
		from {
			opacity: 0;
		}
	}
	@keyframes emdash-comments-spin {
		to {
			rotate: 1turn;
		}
	}
	.emdash-comments {
		--emdash-comments-edge: 16px;
		--emdash-comments-rise: -4px;
		--emdash-comments-ring: light-dark(var(--emdash-ui-brand), var(--emdash-ui-link));
		--emdash-comments-placeholder: var(--emdash-ui-subtle);
		display: flex;
		flex-direction: column;
		width: 340px;
		max-width: calc(100vw - 16px);
		max-height: var(--emdash-comments-room, 480px);
		padding: 0;
		overflow: hidden;
		/* Forced colours drop the shadow ring, and draw this border instead. */
		border: 1px solid transparent;
		animation: emdash-comments-in 160ms cubic-bezier(0.23, 1, 0.32, 1);
	}
	.emdash-comments[data-side="above"] {
		--emdash-comments-rise: 4px;
	}
	.emdash-comments[data-side="cover"] {
		--emdash-comments-rise: 0px;
	}
	.emdash-comments:focus-visible {
		outline: 2px solid var(--emdash-comments-ring);
		outline-offset: -1px;
	}
	.emdash-comments-header {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-block: 6px;
		padding-inline: var(--emdash-comments-edge) 8px;
		border-block-end: 1px solid var(--emdash-ui-hairline);
	}
	.emdash-comments-title {
		min-width: 0;
		margin: 0;
		color: var(--emdash-ui-text);
		font-size: 14px;
		font-weight: 600;
		line-height: 20px;
		overflow-wrap: anywhere;
	}
	.emdash-comments-body {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 12px var(--emdash-comments-edge) var(--emdash-comments-edge);
		overflow-y: auto;
		overscroll-behavior: contain;
		/* Keeps a growing reply box's last line, send button and edge in view. */
		scroll-padding-block-end: 24px;
	}
	.emdash-comments-body > * {
		flex-shrink: 0;
	}
	.emdash-comments-threads {
		display: flex;
		flex-direction: column;
		margin: 0 calc(-1 * var(--emdash-comments-edge));
		padding: 0;
		list-style: none;
	}
	.emdash-comments-threads:first-child {
		margin-block-start: -12px;
	}
	.emdash-comments-threads:last-child {
		margin-block-end: calc(-1 * var(--emdash-comments-edge));
	}
	.emdash-comments-threads:not(:last-child) {
		border-block-end: 1px solid var(--emdash-ui-hairline);
	}
	.emdash-comments-thread {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 12px var(--emdash-comments-edge) var(--emdash-comments-edge);
	}
	.emdash-comments-thread + .emdash-comments-thread {
		border-block-start: 1px solid var(--emdash-ui-hairline);
	}
	.emdash-comments[data-beside] .emdash-comments-body {
		padding-block-start: var(--emdash-comments-edge);
	}
	.emdash-comments[data-beside] .emdash-comments-threads:first-child {
		margin-block-start: calc(-1 * var(--emdash-comments-edge));
	}
	/* The first row is 2px taller than its avatar at each edge. */
	.emdash-comments[data-beside] .emdash-comments-thread:first-child {
		padding-block-start: calc(var(--emdash-comments-edge) - 2px);
	}
	/* Every thread's first row, and a new comment's composer, keep the close button's column. */
	.emdash-comments[data-beside] .emdash-comments-thread-actions,
	.emdash-comments[data-beside] .emdash-comments-body > .emdash-comments-form .emdash-comments-composer {
		margin-inline-end: 29px;
	}
	.emdash-comments[data-beside] .emdash-comments-body > .emdash-inline-ui-field-error {
		padding-inline-end: 29px;
	}
	.emdash-comments-thread > :is(.emdash-comments-heading, .emdash-comments-quote) {
		margin-block-end: -4px;
	}
	.emdash-comments-thread > .emdash-comments-heading:has(+ .emdash-comments-quote) {
		margin-block-end: -12px;
	}
	.emdash-comments-heading {
		display: -webkit-box;
		margin: 0;
		overflow: hidden;
		color: var(--emdash-ui-subtle);
		font-size: 12px;
		line-height: 16px;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	/* As wide as its text, so a quote in another direction still starts on the popover's start edge. */
	.emdash-comments-quote {
		display: -webkit-box;
		width: fit-content;
		max-width: 100%;
		align-self: flex-start;
		margin: 0;
		overflow: hidden;
		color: var(--emdash-ui-text);
		font-size: 12px;
		line-height: 16px;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.emdash-comments-quote-text {
		padding-inline: 1px;
		border-radius: ${EDITORIAL_HIGHLIGHT.radius};
		background: ${EDITORIAL_HIGHLIGHT.wash};
		color: inherit;
		text-decoration-line: underline;
		text-decoration-thickness: 1px;
		text-underline-offset: 3px;
		-webkit-box-decoration-break: clone;
		box-decoration-break: clone;
	}
	.emdash-comments-list {
		display: flex;
		flex-direction: column;
		gap: 16px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.emdash-comments-comment {
		display: grid;
		grid-template-columns: 24px minmax(0, 1fr);
		align-items: start;
		gap: 2px 8px;
	}
	.emdash-comments-comment:focus-visible {
		border-radius: 4px;
		outline: 2px solid var(--emdash-comments-ring);
		outline-offset: 4px;
	}
	.emdash-comments-avatar {
		display: flex;
		width: 24px;
		height: 24px;
		margin-block-start: 2px;
		border-radius: 50%;
	}
	/* A deleted user has no avatar. */
	.emdash-comments-avatar:empty {
		background: var(--emdash-ui-tint);
	}
	.emdash-comments-meta {
		display: flex;
		min-width: 0;
		min-height: 28px;
		align-items: flex-start;
		gap: 8px;
	}
	.emdash-comments-byline {
		display: flex;
		min-width: 0;
		flex: 1;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 6px;
		padding-block: 4px;
	}
	.emdash-comments-author {
		display: -webkit-box;
		max-width: 100%;
		overflow: hidden;
		font-weight: 500;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.emdash-comments-byline time {
		flex: none;
		color: var(--emdash-ui-subtle);
		font-size: 12px;
		line-height: 16px;
	}
	.emdash-comments-thread-actions {
		display: flex;
		flex: none;
		align-items: center;
		gap: 2px;
		margin-block: 1px;
		margin-inline-end: -5px;
	}
	.emdash-comments-text {
		grid-column: 2;
		margin: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.emdash-comments-text[data-deleted] {
		color: var(--emdash-ui-subtle);
		font-style: italic;
	}
	/* Moves to the next line whole rather than splitting at a hyphen or space. */
	.emdash-comments-mention {
		display: inline-block;
		max-width: 100%;
		color: var(--emdash-ui-link);
		font-weight: 500;
	}
	.emdash-comments-empty {
		margin: 0;
		color: var(--emdash-ui-subtle);
	}
	/* The label starts on the comments' text edge. */
	.emdash-comments-more {
		margin-block: -6px;
		padding-inline-start: 23px;
	}
	.emdash-comments-reply {
		margin-block-start: -12px;
		margin-inline-start: 23px;
	}
	.emdash-comments-form {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
	}
	.emdash-comments-composer {
		display: flex;
		min-width: 0;
		align-items: flex-end;
		gap: 4px;
		padding: 3px;
		padding-inline-start: 11px;
		border: 1px solid var(--emdash-ui-line);
		border-radius: 10px;
		background: var(--emdash-ui-surface);
		cursor: text;
	}
	.emdash-comments-composer:has(.emdash-comments-textarea:focus-visible) {
		box-shadow: 0 0 0 1.5px color-mix(in oklch, var(--emdash-ui-focus) 50%, transparent);
		outline: 2px solid transparent;
		outline-offset: -1px;
	}
	.emdash-inline-ui .emdash-comments-composer .emdash-comments-textarea {
		min-width: 0;
		flex: 1;
		max-height: 160px;
		padding: 4px 0;
		border: 0;
		background: transparent;
		color: var(--emdash-ui-text);
		font: inherit;
		font-size: 14px;
		line-height: 20px;
		field-sizing: content;
		resize: none;
		outline: none;
	}
	.emdash-comments-composer[data-busy] .emdash-comments-textarea {
		color: var(--emdash-ui-subtle);
	}
	.emdash-comments .emdash-comments-textarea::placeholder {
		color: var(--emdash-comments-placeholder);
		opacity: 1;
	}
	.emdash-inline-ui .emdash-comments-send,
	.emdash-inline-ui .emdash-comments-icon-button {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		padding: 0;
		border: 1px solid transparent;
		border-radius: 6px;
		background: transparent;
		color: var(--emdash-ui-subtle);
		cursor: pointer;
		outline: none;
		-webkit-tap-highlight-color: transparent;
	}
	.emdash-inline-ui .emdash-comments-send {
		width: 28px;
		height: 28px;
	}
	.emdash-inline-ui .emdash-comments-icon-button {
		width: 26px;
		height: 26px;
	}
	.emdash-comments-send svg,
	.emdash-comments-icon-button svg {
		width: 16px;
		height: 16px;
	}
	.emdash-comments-admin:dir(rtl) svg {
		scale: -1 1;
	}
	.emdash-inline-ui .emdash-comments-send:not(:disabled):hover,
	.emdash-inline-ui .emdash-comments-icon-button:hover {
		background: var(--emdash-ui-tint);
		color: var(--emdash-ui-text);
	}
	.emdash-inline-ui .emdash-comments-send[data-ready] {
		background: var(--emdash-ui-brand);
		color: #fff;
	}
	.emdash-inline-ui .emdash-comments-send:disabled {
		cursor: default;
	}
	.emdash-inline-ui .emdash-comments-icon-button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	/* Centred on the first thread's first row, or on a new comment's composer. */
	.emdash-inline-ui .emdash-comments-close {
		position: absolute;
		z-index: 1;
		inset-block-start: 15px;
		inset-inline-end: 11px;
		background: var(--emdash-ui-surface);
	}
	.emdash-comments[data-beside]:not(:has(.emdash-comments-thread)) > .emdash-comments-close {
		inset-block-start: 21px;
	}
	.emdash-inline-ui .emdash-comments-text-button {
		display: inline-flex;
		height: 28px;
		align-self: flex-start;
		align-items: center;
		padding-inline: 8px;
		border: 1px solid transparent;
		border-radius: 6px;
		background: transparent;
		color: var(--emdash-ui-subtle);
		font-weight: 500;
		cursor: pointer;
		outline: none;
		-webkit-tap-highlight-color: transparent;
	}
	.emdash-inline-ui .emdash-comments-text-button:hover {
		background: var(--emdash-ui-tint);
		color: var(--emdash-ui-text);
	}
	.emdash-comments-spinner {
		width: 14px;
		height: 14px;
		border: 2px solid currentColor;
		border-block-start-color: transparent;
		border-radius: 50%;
		animation: emdash-comments-spin 700ms linear infinite;
	}
	.emdash-comments .emdash-inline-ui-button:focus-visible {
		box-shadow: none;
	}
	.emdash-comments
		:is(
			.emdash-inline-ui-button,
			.emdash-comments-icon-button,
			.emdash-comments-send,
			.emdash-comments-text-button
		):focus-visible {
		outline: 2px solid var(--emdash-comments-ring);
		outline-offset: 1px;
	}
	.emdash-comments .emdash-inline-ui-field-error {
		max-width: none;
		padding: 0;
	}
	.emdash-comments .emdash-inline-ui-field-error:empty {
		display: none;
	}
	@media (pointer: coarse) {
		/* iOS zooms the page into a field with smaller text. */
		.emdash-inline-ui .emdash-comments-composer .emdash-comments-textarea {
			padding-block: 6px;
			font-size: 16px;
			line-height: 24px;
		}
		.emdash-inline-ui .emdash-comments-send {
			width: 36px;
			height: 36px;
		}
		.emdash-inline-ui .emdash-comments-icon-button {
			width: 32px;
			height: 32px;
		}
		.emdash-inline-ui .emdash-comments-text-button {
			height: 32px;
		}
		.emdash-comments-body {
			scroll-padding-block-end: 26px;
		}
		.emdash-comments-thread-actions {
			margin-block: -2px;
			margin-inline-end: -8px;
		}
		.emdash-inline-ui .emdash-comments-close {
			inset-block-start: 12px;
			inset-inline-end: 8px;
		}
		.emdash-comments[data-beside]:not(:has(.emdash-comments-thread)) > .emdash-comments-close {
			inset-block-start: 22px;
		}
		.emdash-comments[data-beside] .emdash-comments-thread-actions,
		.emdash-comments[data-beside]
			.emdash-comments-body
			> .emdash-comments-form
			.emdash-comments-composer {
			margin-inline-end: 32px;
		}
		.emdash-comments[data-beside] .emdash-comments-body > .emdash-inline-ui-field-error {
			padding-inline-end: 32px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.emdash-comments {
			animation: emdash-comments-fade-in 120ms ease-out;
		}
	}
`;
