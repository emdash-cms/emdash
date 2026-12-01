/**
 * The visual editing toolbar's comment popover. The toolbar draws the badges
 * itself and loads this module the first time someone opens one, through the
 * island on the `/_emdash/visual-editing/comments` page. It reaches the module
 * through `EditorialCommentsHost.mount`.
 */

import {
	FloatingFocusManager,
	FloatingPortal,
	autoUpdate,
	flip,
	offset,
	shift,
	size,
	useDismiss,
	useFloating,
	useInteractions,
	useMergeRefs,
	useRole,
} from "@floating-ui/react";
import { Check, X } from "@phosphor-icons/react";
import * as React from "react";
import { createRoot } from "react-dom/client";

import { INLINE_EDITOR_UI_STYLES, useInlineUiRoot } from "./inline-editor-ui.js";

export interface CommentsPerson {
	id: string;
	name: string | null;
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
	onQuote: string;
	onBlock: string;
	commentsLoadFailed: string;
	commentActionFailed: string;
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
const WHITESPACE_RE = /\s+/;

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

function personName(person: CommentsPerson, unnamed: string): string {
	return person.name?.trim() || unnamed;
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
			<span key={match.index} className="emdash-comments-mention">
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

function initials(name: string | null | undefined): string {
	const trimmed = name?.trim();
	if (!trimmed) return "?";
	return trimmed
		.split(WHITESPACE_RE)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase() ?? "")
		.join("");
}

function CommentForm({
	label,
	submitLabel,
	failedLabel,
	draftKey,
	textareaRef,
	compact,
	onSubmit,
}: {
	label: string;
	submitLabel: string;
	failedLabel: string;
	draftKey: string;
	textareaRef?: React.Ref<HTMLTextAreaElement>;
	/** One line that grows with the text, with its button shown once there is something to send. */
	compact?: boolean;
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
			<textarea
				ref={textareaRef}
				id={id}
				className="emdash-inline-ui-input emdash-comments-textarea"
				placeholder={label}
				required
				readOnly={busy}
				rows={compact ? 1 : 2}
				dir="auto"
				value={value}
				onChange={(event) => change(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
						event.preventDefault();
						formRef.current?.requestSubmit();
					}
				}}
			/>
			{(!compact || busy || value.trim()) && (
				<div className="emdash-comments-actions">
					<button type="submit" className="emdash-comments-button" data-primary="" disabled={busy}>
						{submitLabel}
					</button>
				</div>
			)}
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
}: {
	thread: CommentsThreadView;
	options: CommentsPopoverOptions;
	textareaRef: (element: HTMLTextAreaElement | null) => void;
	onChange: (thread: CommentsThreadView, focus: string) => void;
	marked: boolean;
	/** Whether the popover has its final position, so scrolling to the thread can't scroll the page. */
	positioned: boolean;
}) {
	const { labels } = options;
	const names = new Map<string, string>();
	for (const person of thread.mentions ?? []) {
		names.set(person.id, personName(person, labels.unnamedUser));
	}
	const threadUrl = `${options.threadsUrl}/${encodeURIComponent(thread.id)}`;
	const [resolving, setResolving] = React.useState(false);
	const [resolveError, setResolveError] = React.useState("");
	const itemRef = React.useRef<HTMLLIElement>(null);
	const otherField = options.field === null ? thread.anchor.field : undefined;

	React.useEffect(() => {
		if (marked && positioned) itemRef.current?.scrollIntoView({ block: "nearest" });
	}, [marked, positioned]);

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

	return (
		<li ref={itemRef} className="emdash-comments-thread" data-marked={marked ? "" : undefined}>
			{otherField && (
				<p className="emdash-comments-heading">
					{fillLabel(labels.onField, { field: options.fieldLabels?.[otherField] ?? otherField })}
				</p>
			)}
			{thread.anchor.type === "block" && (
				<p className="emdash-comments-heading">{labels.onBlock}</p>
			)}
			{thread.anchor.type === "text" && (
				<p className="emdash-comments-quote" dir="auto" title={thread.anchor.quote}>
					{fillLabel(labels.onQuote, { quote: thread.anchor.quote ?? "" })}
				</p>
			)}
			<ol className="emdash-comments-list">
				{thread.comments.map((comment, index) => (
					<li key={comment.id} className="emdash-comments-comment">
						<div className="emdash-comments-meta">
							<span className="emdash-comments-avatar" aria-hidden="true">
								{initials(comment.author?.name)}
							</span>
							<span className="emdash-comments-byline">
								<span className="emdash-comments-author">
									{comment.author
										? personName(comment.author, labels.unnamedUser)
										: labels.deletedUser}
								</span>
								<time dateTime={comment.createdAt}>
									<bdi>{formatTime(comment.createdAt)}</bdi>
								</time>
							</span>
							{index === 0 && thread.can?.resolve && (
								<button
									type="button"
									className="emdash-comments-icon-button"
									aria-label={labels.resolve}
									title={labels.resolve}
									disabled={resolving}
									onClick={resolve}
								>
									<Check aria-hidden="true" />
								</button>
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
				))}
			</ol>
			<a
				className="emdash-comments-button emdash-comments-admin"
				href={`${options.adminUrl}?thread=${encodeURIComponent(thread.id)}`}
				target={options.adminTarget}
			>
				{labels.openInAdmin}
			</a>
			{resolveError && (
				<p className="emdash-inline-ui-field-error" role="alert">
					{resolveError}
				</p>
			)}
			<CommentForm
				label={labels.writeReply}
				submitLabel={labels.reply}
				failedLabel={labels.commentActionFailed}
				draftKey={`${threadUrl} reply`}
				textareaRef={textareaRef}
				compact
				onSubmit={async (body) => {
					onChange(await options.request(`${threadUrl}/comments`, "POST", { body }), thread.id);
				}}
			/>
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
	const draftQuote = draft?.anchor.type === "text" ? (draft.anchor.quote ?? "") : null;
	const newCommentKey = `${options.threadsUrl} new ${options.field ?? ""}${draft ? ` ${JSON.stringify(draft.anchor)}` : ""}`;
	const [focus, setFocus] = React.useState<string | null>(null);
	const dialogRef = React.useRef<HTMLDivElement | null>(null);
	const returnFocusRef = React.useRef<HTMLElement | null>(options.returnFocus ?? anchor);
	const newCommentRef = React.useRef<HTMLTextAreaElement | null>(null);
	const replyRefs = React.useRef(new Map<string, HTMLTextAreaElement>());
	const markedReplyRef = React.useRef<HTMLTextAreaElement | null>(null);
	const titleId = React.useId();

	const { refs, floatingStyles, context, isPositioned } = useFloating({
		open: true,
		onOpenChange: (open) => {
			if (!open) onDismiss();
		},
		elements: { reference: anchor },
		placement: "bottom-end",
		middleware: [
			offset(6),
			flip({ padding: 8 }),
			shift({ padding: 8 }),
			size({
				padding: 8,
				apply: ({ availableHeight, elements }) => {
					elements.floating.style.setProperty(
						"--emdash-comments-room",
						`${Math.max(availableHeight, 160)}px`,
					);
				},
			}),
		],
		whileElementsMounted: autoUpdate,
	});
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
				style={floatingStyles}
				className="emdash-inline-ui-menu emdash-comments"
				tabIndex={-1}
				aria-labelledby={titleId}
				data-emdash-comments=""
				{...getFloatingProps()}
			>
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
					{draftQuote !== null && (
						<p className="emdash-comments-quote" dir="auto">
							{fillLabel(labels.onQuote, { quote: draftQuote })}
						</p>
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
	.emdash-comments {
		display: flex;
		flex-direction: column;
		width: 340px;
		max-width: calc(100vw - 16px);
		max-height: min(480px, 70vh, var(--emdash-comments-room, 70vh));
		padding: 0;
		overflow: hidden;
	}
	.emdash-comments:focus-visible {
		box-shadow: 0 0 0 2px var(--emdash-ui-brand), var(--emdash-ui-shadow);
	}
	.emdash-comments-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-block: 4px;
		padding-inline: 12px 4px;
		border-block-end: 1px solid var(--emdash-ui-hairline);
	}
	.emdash-comments-title {
		margin: 0;
		color: var(--emdash-ui-text);
		font-size: 14px;
		font-weight: 600;
		line-height: 20px;
	}
	.emdash-comments-body {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 12px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.emdash-comments-body > * {
		flex-shrink: 0;
	}
	.emdash-comments-threads {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.emdash-comments-thread {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px;
		border-radius: 12px;
		background: var(--emdash-ui-surface);
		box-shadow: 0 0 0 1px var(--emdash-ui-line);
		font-size: 13px;
		line-height: 18px;
	}
	.emdash-comments-thread[data-marked] {
		box-shadow:
			0 0 0 1px var(--emdash-ui-brand),
			0 4px 6px -1px rgb(0 0 0 / 0.1),
			0 2px 4px -2px rgb(0 0 0 / 0.1);
	}
	.emdash-comments-heading {
		margin: 0;
		overflow: hidden;
		color: var(--emdash-ui-subtle);
		font-size: 12px;
		line-height: 16px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.emdash-comments-quote {
		display: -webkit-box;
		margin: 0;
		padding-inline-start: 8px;
		overflow: hidden;
		border-inline-start: 2px solid var(--emdash-ui-brand);
		color: var(--emdash-ui-subtle);
		font-size: 12px;
		line-height: 16px;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.emdash-comments-list {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.emdash-comments-comment {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.emdash-comments-meta {
		display: flex;
		min-height: 28px;
		align-items: center;
		gap: 8px;
	}
	.emdash-comments-avatar {
		display: flex;
		flex: none;
		width: 24px;
		height: 24px;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
		background: color-mix(in oklab, var(--emdash-ui-brand) 10%, transparent);
		font-size: 10px;
		font-weight: 500;
		line-height: 1;
	}
	.emdash-comments-byline {
		display: flex;
		min-width: 0;
		flex: 1;
		align-items: baseline;
		gap: 6px;
	}
	.emdash-comments-author {
		overflow: hidden;
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.emdash-comments-byline time {
		flex: none;
		color: var(--emdash-ui-subtle);
		font-size: 12px;
		line-height: 16px;
	}
	.emdash-comments-text {
		margin: 0;
		padding-inline-start: 32px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.emdash-comments-text[data-deleted] {
		color: var(--emdash-ui-subtle);
		font-style: italic;
	}
	.emdash-comments-mention {
		color: var(--emdash-ui-brand);
		font-weight: 500;
	}
	.emdash-comments-empty {
		margin: 0;
		color: var(--emdash-ui-subtle);
	}
	.emdash-comments-form {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
	}
	.emdash-inline-ui .emdash-comments-textarea {
		width: 100%;
		height: auto;
		min-height: 0;
		max-height: 240px;
		padding: 8px 12px;
		font: inherit;
		font-size: 14px;
		line-height: 20px;
		field-sizing: content;
		resize: none;
	}
	.emdash-inline-ui .emdash-comments-textarea:focus {
		box-shadow: 0 0 0 1.5px color-mix(in oklch, var(--emdash-ui-focus) 50%, transparent);
	}
	.emdash-comments-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
	}
	.emdash-inline-ui .emdash-comments-button,
	.emdash-inline-ui .emdash-comments-icon-button {
		display: inline-flex;
		height: 26px;
		align-items: center;
		justify-content: center;
		gap: 4px;
		padding: 0 8px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--emdash-ui-text);
		font-size: 12px;
		font-weight: 500;
		line-height: 16px;
		cursor: pointer;
		outline: none;
	}
	.emdash-inline-ui .emdash-comments-icon-button {
		flex: none;
		width: 26px;
		margin-block: -4px;
		margin-inline-end: -6px;
		padding: 0;
	}
	.emdash-comments-icon-button svg {
		width: 16px;
		height: 16px;
	}
	.emdash-inline-ui .emdash-comments-button:hover,
	.emdash-inline-ui .emdash-comments-icon-button:hover {
		background: var(--emdash-ui-tint);
	}
	.emdash-inline-ui .emdash-comments-button[data-primary] {
		background: var(--emdash-ui-brand);
		box-shadow:
			0 0 0 1px color-mix(in oklch, var(--emdash-ui-brand), black 15%),
			0 1px 2px rgb(0 0 0 / 0.05);
		color: #fff;
	}
	.emdash-inline-ui .emdash-comments-button:disabled,
	.emdash-inline-ui .emdash-comments-icon-button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.emdash-inline-ui .emdash-comments-button:focus-visible,
	.emdash-inline-ui .emdash-comments-icon-button:focus-visible {
		box-shadow:
			0 0 0 2px var(--emdash-ui-surface),
			0 0 0 4px var(--emdash-ui-brand);
	}
	.emdash-inline-ui .emdash-comments-admin {
		align-self: flex-start;
	}
	.emdash-comments .emdash-inline-ui-field-error:empty {
		display: none;
	}
`;
