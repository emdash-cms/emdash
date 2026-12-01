// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	mountEditorialComments,
	placeCommentsPopover,
	type CommentsPopoverHandle,
	type CommentsPopoverOptions,
	type CommentsThreadView,
} from "../../../src/components/EditorialCommentsPopover.js";
import { EDITORIAL_TOOLBAR_LABELS, GERMAN_TOOLBAR_LABELS } from "../../utils/toolbar-labels.js";

const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const LABELS = { ...GERMAN_TOOLBAR_LABELS, ...EDITORIAL_TOOLBAR_LABELS };
const THREADS_URL = "/_emdash/api/content/posts/post-1/threads";

function thread(
	id: string,
	overrides: Partial<CommentsThreadView> = {},
	body = "Check this",
): CommentsThreadView {
	return {
		id,
		anchor: { type: "field", field: "title" },
		status: "open",
		comments: [
			{
				id: `${id}-c1`,
				author: { id: "user-1", name: "Grace" },
				body,
				createdAt: "2026-11-01T10:00:00.000Z",
				deletedAt: null,
			},
		],
		mentions: [],
		can: { resolve: true },
		...overrides,
	};
}

let handle: CommentsPopoverHandle;
let anchor: HTMLButtonElement;

function dialog(): HTMLElement {
	const element = document.querySelector<HTMLElement>('[role="dialog"]');
	if (!element) throw new Error("No comment dialog");
	return element;
}

function button(name: string, within: ParentNode = dialog()): HTMLButtonElement {
	const found = [...within.querySelectorAll("button")].find(
		(candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
	);
	if (!found) throw new Error(`No button named "${name}"`);
	return found;
}

async function type(textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
		setter.call(textarea, value);
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function openReply(
	item = dialog().querySelector<HTMLElement>(".emdash-comments-thread")!,
): Promise<HTMLTextAreaElement> {
	await act(async () => button("Reply", item).click());
	return item.querySelector("textarea")!;
}

async function open(overrides: Partial<CommentsPopoverOptions> = {}) {
	const options: CommentsPopoverOptions = {
		anchor,
		title: "Comments on Title",
		field: "title",
		threads: [],
		loadFailed: false,
		labels: LABELS,
		threadsUrl: THREADS_URL,
		adminUrl: "/_emdash/admin/content/posts/post-1",
		adminTarget: "emdash-admin-posts/post-1",
		request: vi.fn(),
		onThreadChange: vi.fn(),
		onClose: vi.fn(),
		...overrides,
	};
	await act(async () => handle.open(options));
	// FloatingFocusManager moves focus to the dialog on a later tick.
	await vi.waitFor(() => expect(document.activeElement).toBe(dialog()));
	return options;
}

beforeEach(() => {
	actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
	anchor = document.createElement("button");
	anchor.textContent = "1";
	document.body.append(anchor);
	handle = mountEditorialComments();
});

afterEach(async () => {
	await act(async () => handle.close());
	document.body.innerHTML = "";
	delete actGlobal.IS_REACT_ACT_ENVIRONMENT;
	vi.restoreAllMocks();
});

describe("editorial comments popover", () => {
	it("shows comment bodies as text, with mention tokens as the mentioned users' names", async () => {
		await open({
			threads: [
				thread(
					"t-1",
					{ mentions: [{ id: "user-2", name: "Ada <b>Lovelace</b>" }] },
					'<img src=x onerror="alert(1)"> ask <@user-2> or <@gone>',
				),
			],
		});

		const text = dialog().querySelector(".emdash-comments-text")!;
		expect(text.querySelector("img, b")).toBeNull();
		expect(text.textContent).toBe(
			'<img src=x onerror="alert(1)"> ask @Ada <b>Lovelace</b> or @Unknown user',
		);
		expect(
			Array.from(
				text.querySelectorAll(".emdash-comments-mention"),
				(mention) => mention.textContent,
			),
		).toEqual(["@Ada <b>Lovelace</b>", "@Unknown user"]);
	});

	it("offers Resolve only on threads the user may resolve, and links each thread to the admin", async () => {
		await open({ threads: [thread("t-mine"), thread("t-theirs", { can: { resolve: false } })] });

		const threads = [...dialog().querySelectorAll(".emdash-comments-thread")];
		expect(threads.map((item) => item.querySelector('[aria-label="Resolve"]') !== null)).toEqual([
			true,
			false,
		]);
		expect(threads.map((item) => item.querySelector("a")!.getAttribute("href"))).toEqual([
			"/_emdash/admin/content/posts/post-1?thread=t-mine",
			"/_emdash/admin/content/posts/post-1?thread=t-theirs",
		]);
	});

	it("opens a listed thread's reply box from Reply, keeps its send button in place, and sends nothing while it's blank", async () => {
		const options = await open({ threads: [thread("t-1")] });
		const item = dialog().querySelector<HTMLElement>(".emdash-comments-thread")!;
		expect(item.querySelector("textarea")).toBeNull();

		const textarea = await openReply(item);
		expect(document.activeElement).toBe(textarea);
		const send = button("Reply", item);
		expect(send.disabled).toBe(true);
		await act(async () => send.click());
		await type(textarea, "  ");
		expect(send.disabled).toBe(true);
		await act(async () => send.click());
		expect(options.request).not.toHaveBeenCalled();

		await type(textarea, "On it");
		expect(button("Reply", item)).toBe(send);
		expect(send.disabled).toBe(false);
	});

	it("keeps a thread that opened in full in full when a reply makes it long", async () => {
		const four = thread("t-1");
		for (const n of [2, 3, 4]) {
			four.comments.push({ ...four.comments[0]!, id: `t-1-c${n}`, body: `Reply ${n}` });
		}
		const five = structuredClone(four);
		five.comments.push({ ...four.comments[0]!, id: "t-1-c5", body: "Fifth" });
		await open({ threads: [four], request: vi.fn(async () => five) });

		await type(await openReply(), "Fifth");
		await act(async () => button("Reply").click());

		await vi.waitFor(() => expect(dialog().textContent).toContain("Fifth"));
		expect(dialog().querySelectorAll(".emdash-comments-comment")).toHaveLength(5);
		expect(dialog().querySelector(".emdash-comments-more")).toBeNull();
	});

	it("posts a reply, shows it and keeps focus in that thread's reply box", async () => {
		const replied = thread("t-1");
		replied.comments.push({ ...replied.comments[0]!, id: "t-1-c2", body: "Fixed" });
		const options = await open({
			threads: [thread("t-1")],
			request: vi.fn(async () => replied),
		});

		await type(await openReply(), "Fixed");
		await act(async () => button("Reply").click());

		expect(options.request).toHaveBeenCalledWith(`${THREADS_URL}/t-1/comments`, "POST", {
			body: "Fixed",
		});
		expect(options.onThreadChange).toHaveBeenCalledWith(replied);
		expect(
			Array.from(dialog().querySelectorAll(".emdash-comments-text"), (text) => text.textContent),
		).toEqual(["Check this", "Fixed"]);
		expect(document.activeElement).toBe(dialog().querySelector(".emdash-comments-thread textarea"));
	});

	it("removes a resolved thread and moves focus to the dialog", async () => {
		const options = await open({
			threads: [thread("t-1")],
			request: vi.fn(async () => thread("t-1", { status: "resolved" })),
		});

		await act(async () => button("Resolve").click());

		expect(options.request).toHaveBeenCalledWith(`${THREADS_URL}/t-1`, "PATCH", {
			status: "resolved",
		});
		expect(dialog().textContent).toContain("No open comments");
		expect(document.activeElement).toBe(dialog());
	});

	it("starts a field thread, or an entry thread without a field", async () => {
		for (const field of ["seo", null]) {
			const created = thread("t-new", {
				anchor: field ? { type: "field", field } : { type: "entry" },
			});
			const options = await open({ field, request: vi.fn(async () => created) });

			const textarea = dialog().querySelector<HTMLTextAreaElement>(
				".emdash-comments-body > form textarea",
			)!;
			await type(textarea, "Needs work");
			await act(async () => button("Comment").click());

			expect(options.request).toHaveBeenCalledWith(THREADS_URL, "POST", {
				anchor: field ? { type: "field", field } : { type: "entry" },
				body: "Needs work",
			});
			expect(dialog().querySelectorAll(".emdash-comments-thread")).toHaveLength(1);
			expect(document.activeElement).toBe(
				dialog().querySelector(".emdash-comments-body > form textarea"),
			);
		}
	});

	it("keeps a thread started in this popover in full when it grows long", async () => {
		const created = thread("t-new");
		for (const n of [2, 3, 4, 5]) {
			created.comments.push({ ...created.comments[0]!, id: `t-new-c${n}`, body: `Reply ${n}` });
		}
		await open({ request: vi.fn(async () => created) });

		const textarea = dialog().querySelector<HTMLTextAreaElement>(
			".emdash-comments-body > form textarea",
		)!;
		await type(textarea, "Needs work");
		await act(async () => button("Comment").click());

		expect(dialog().querySelectorAll(".emdash-comments-comment")).toHaveLength(5);
		expect(dialog().querySelector(".emdash-comments-more")).toBeNull();
	});

	it("keeps the text and says so when a comment can't be saved", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		await open({ request: vi.fn(async () => Promise.reject(new Error("500"))) });

		const textarea = dialog().querySelector<HTMLTextAreaElement>("textarea")!;
		await type(textarea, "Needs work");
		await act(async () => button("Comment").click());

		expect(textarea.value).toBe("Needs work");
		expect(dialog().querySelector('[role="alert"]')!.textContent).toBe("Couldn't save. Try again.");
	});

	it("focuses the dialog when it opens, and returns focus to the badge on Escape", async () => {
		const options = await open({ threads: [thread("t-1")] });
		await vi.waitFor(() => expect(document.activeElement).toBe(dialog()));
		expect(dialog().getAttribute("aria-labelledby")).toBe(dialog().querySelector("h2")!.id);

		await act(async () => {
			dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});

		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(options.onClose).toHaveBeenCalledTimes(1);
		expect(document.activeElement).toBe(anchor);
	});

	it("says the comments couldn't load instead of listing none", async () => {
		await open({ loadFailed: true });
		expect(dialog().querySelector('[role="alert"]')!.textContent).toBe(
			"Couldn’t load comments. Reload the page to try again.",
		);
		expect(dialog().textContent).not.toContain("No open comments");
	});

	it("shows a comment saved after the comments couldn't load", async () => {
		const created = thread("t-new", {}, "Needs work");
		await open({ loadFailed: true, request: vi.fn(async () => created) });

		await type(dialog().querySelector<HTMLTextAreaElement>("textarea")!, "Needs work");
		await act(async () => button("Comment").click());

		expect(dialog().querySelectorAll(".emdash-comments-thread")).toHaveLength(1);
		expect(dialog().textContent).toContain("Needs work");
		expect(dialog().querySelector('[role="alert"]')!.textContent).toBe(
			"Couldn’t load comments. Reload the page to try again.",
		);
	});

	it("keeps unsent replies and comments when the popover closes and opens again", async () => {
		await open({ threads: [thread("t-1")] });
		await type(await openReply(), "Half a reply");
		await type(dialog().querySelector(".emdash-comments-body > form textarea")!, "Half a thread");
		await act(async () => button("Close").click());

		await open({ threads: [thread("t-1")] });

		expect(
			dialog().querySelector<HTMLTextAreaElement>(".emdash-comments-thread textarea")!.value,
		).toBe("Half a reply");
		expect(
			dialog().querySelector<HTMLTextAreaElement>(".emdash-comments-body > form textarea")!.value,
		).toBe("Half a thread");
	});

	it("doesn't take edits while a reply is sending, and forgets the reply once it's sent", async () => {
		let finish!: (value: CommentsThreadView) => void;
		await open({
			threads: [thread("t-1")],
			request: vi.fn(() => new Promise<CommentsThreadView>((resolve) => (finish = resolve))),
		});
		const reply = await openReply();
		await type(reply, "Fixed");
		await act(async () => button("Reply").click());

		expect(reply.readOnly).toBe(true);
		await act(async () => finish(thread("t-1")));
		expect(reply.readOnly).toBe(false);
		await act(async () => button("Close").click());
		await open({ threads: [thread("t-1")] });
		expect(dialog().querySelector(".emdash-comments-thread textarea")).toBeNull();
		expect((await openReply()).value).toBe("");
	});

	it("keeps a reply sending while the popover closes and opens again, and doesn't let it clear newer text", async () => {
		let finish!: (value: CommentsThreadView) => void;
		const request = vi.fn(() => new Promise<CommentsThreadView>((resolve) => (finish = resolve)));
		await open({ threads: [thread("t-1")], request });
		const replyBox = () =>
			dialog().querySelector<HTMLTextAreaElement>(".emdash-comments-thread textarea")!;
		await type(await openReply(), "Fixed");
		await act(async () => button("Reply").click());
		await act(async () => button("Close").click());

		await open({ threads: [thread("t-1")], request });
		expect(replyBox().value).toBe("Fixed");
		expect(replyBox().readOnly).toBe(true);
		await act(async () => button("Reply").click());
		expect(request).toHaveBeenCalledTimes(1);

		await act(async () => finish(thread("t-1")));
		expect(replyBox().value).toBe("");
		expect(replyBox().readOnly).toBe(false);
		await type(replyBox(), "One more thing");
		await act(async () => button("Close").click());

		await open({ threads: [thread("t-1")], request });
		expect(replyBox().value).toBe("One more thing");
	});

	it("sends a typed mention token as text, so it can't mention anyone", async () => {
		const options = await open({
			threads: [thread("t-1")],
			request: vi.fn(async () => thread("t-1")),
		});

		await type(await openReply(), "use <@user-2> syntax");
		await act(async () => button("Reply").click());

		expect(options.request).toHaveBeenCalledWith(`${THREADS_URL}/t-1/comments`, "POST", {
			body: "use <\u200B@user-2> syntax",
		});
	});

	it("gives each author the initials the admin gives them", async () => {
		const authors = [
			"Ada Lovelace",
			"\uD83E\uDD8A Fox",
			"\u0646\u0648\u0631 \u0627\u0644\u0647\u062F\u0649 \u0639\u0628\u062F \u0627\u0644\u0631\u062D\u0645\u0646",
			" ",
		];
		await open({
			threads: authors.map((name, index) => {
				const item = thread(`t-${index}`);
				item.comments[0]!.author = { id: `user-${index}`, name };
				return item;
			}),
		});

		expect(
			Array.from(
				dialog().querySelectorAll(".emdash-comments-avatar"),
				(avatar) => avatar.textContent,
			),
		).toEqual(["AL", "F", "\u0646", ""]);
	});

	it("shows a long thread's first comment and last two, and the rest from its button", async () => {
		const long = thread("t-long");
		long.comments = Array.from({ length: 13 }, (_, index) => ({
			...long.comments[0]!,
			id: `c-${index + 1}`,
			body: `Comment ${index + 1}`,
		}));
		const short = thread("t-short");
		short.comments = long.comments.slice(0, 4);
		await open({ threads: [long, short] });
		const [longItem, shortItem] = dialog().querySelectorAll<HTMLElement>(".emdash-comments-thread");
		const texts = (item: HTMLElement) =>
			Array.from(item.querySelectorAll(".emdash-comments-text"), (text) => text.textContent);

		expect(texts(shortItem!)).toHaveLength(4);
		expect(texts(longItem!)).toEqual(["Comment 1", "Comment 12", "Comment 13"]);
		await act(async () => button("Show 10 more replies", longItem).click());

		expect(texts(longItem!)).toEqual(long.comments.map((comment) => comment.body));
		expect(() => button("Show 10 more replies", longItem)).toThrow();
		expect(document.activeElement).toBe(longItem!.querySelectorAll(".emdash-comments-comment")[1]);
	});

	it("names users with a blank name as unnamed, in the author line and in mentions", async () => {
		const blank = thread("t-1", { mentions: [{ id: "user-2", name: "  " }] }, "ask <@user-2>");
		blank.comments[0]!.author = { id: "user-2", name: " " };
		await open({ threads: [blank] });

		expect(dialog().querySelector(".emdash-comments-author")!.textContent).toBe("Unnamed user");
		expect(dialog().querySelector(".emdash-comments-mention")!.textContent).toBe("@Unnamed user");
	});

	it("names the field of each thread in an entry's popover", async () => {
		await open({
			field: null,
			threads: [thread("t-1", { anchor: { type: "field", field: "theme_color" } })],
			fieldLabels: { theme_color: "Theme colour" },
		});

		expect(dialog().querySelector(".emdash-comments-heading")!.textContent).toBe("On Theme colour");
	});

	const TEXT_ANCHOR = {
		type: "text",
		field: "body",
		blockKey: "b1",
		start: 4,
		end: 8,
		quote: "fish",
		prefix: "One ",
		suffix: ".",
	};

	it("names what each text thread is on when opened from a badge, with the full quote in its title", async () => {
		const quote = "One fish, two fish, red fish, blue fish, ".repeat(6).trim();
		await open({
			title: "Comments on Body",
			field: "body",
			threads: [thread("t-field"), thread("t-text", { anchor: { ...TEXT_ANCHOR, quote } })],
		});

		expect(dialog().querySelector("h2")!.textContent).toBe("Comments on Body");
		const [fieldThread, textThread] = dialog().querySelectorAll(".emdash-comments-thread");
		expect(fieldThread!.querySelector(".emdash-comments-quote")).toBeNull();
		const shown = textThread!.querySelector(".emdash-comments-quote")!;
		expect(shown.textContent).toBe(quote);
		expect(shown.getAttribute("title")).toBe(quote);
	});

	it("starts a thread on an inline editor's selection, showing only that thread", async () => {
		const created = thread("t-text", { anchor: TEXT_ANCHOR }, "Which fish?");
		const request = vi.fn(async () => created);
		await act(async () =>
			handle.open({
				anchor,
				title: "Comments on Body",
				field: "body",
				threads: [thread("t-1")],
				loadFailed: false,
				labels: LABELS,
				threadsUrl: THREADS_URL,
				adminUrl: "/_emdash/admin/content/posts/post-1",
				adminTarget: "emdash-admin-posts/post-1",
				draft: { anchor: TEXT_ANCHOR },
				request,
				onThreadChange: vi.fn(),
				onClose: vi.fn(),
			}),
		);
		const textarea = () =>
			dialog().querySelector<HTMLTextAreaElement>(".emdash-comments-body > form textarea")!;
		await vi.waitFor(() => expect(document.activeElement).toBe(textarea()));
		expect(dialog().querySelector(".emdash-comments-thread")).toBeNull();
		expect(dialog().querySelector(".emdash-comments-empty")).toBeNull();
		expect(dialog().querySelector("h2")).toBeNull();
		expect(dialog().querySelector(".emdash-comments-quote")).toBeNull();
		expect(dialog().getAttribute("aria-label")).toBe("Comments on Body");
		expect(button("Close")).toBeTruthy();

		await type(textarea(), "Which fish?");
		await act(async () => button("Comment").click());

		expect(request.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
			{ anchor: TEXT_ANCHOR, body: "Which fish?" },
		]);
		const shown = dialog().querySelectorAll(".emdash-comments-thread");
		expect(shown).toHaveLength(1);
		expect(shown[0]!.textContent).toContain("Which fish?");
		expect(shown[0]!.querySelector(".emdash-comments-quote")).toBeNull();
		expect(dialog().querySelector(".emdash-comments-body > form")).toBeNull();
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(shown[0]!.querySelector("textarea")),
		);
	});

	it("closes a popover opened from a highlight once its thread is resolved", async () => {
		Element.prototype.scrollIntoView = () => {};
		const onClose = vi.fn();
		await act(async () =>
			handle.open({
				anchor,
				title: "Comments on Body",
				field: "body",
				threads: [thread("t-1"), thread("t-2", { anchor: TEXT_ANCHOR })],
				loadFailed: false,
				labels: LABELS,
				threadsUrl: THREADS_URL,
				adminUrl: "/_emdash/admin/content/posts/post-1",
				adminTarget: "emdash-admin-posts/post-1",
				focusThreadId: "t-2",
				request: vi.fn(async () => thread("t-2", { anchor: TEXT_ANCHOR, status: "resolved" })),
				onThreadChange: vi.fn(),
				onClose,
			}),
		);
		await vi.waitFor(() => expect(dialog()).toBeTruthy());

		await act(async () => button("Resolve").click());

		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(onClose).toHaveBeenCalledTimes(1);
		delete (Element.prototype as Partial<Element>).scrollIntoView;
	});

	it("keeps another popover open when a thread resolved in an earlier one finishes saving", async () => {
		Element.prototype.scrollIntoView = () => {};
		const resolved = thread("t-2", { anchor: TEXT_ANCHOR, status: "resolved" });
		let finishResolve: (value: typeof resolved) => void = () => {};
		const onThreadChange = vi.fn();
		const firstOnClose = vi.fn();
		const secondOnClose = vi.fn();
		const options = {
			anchor,
			title: "Comments on Body",
			field: "body",
			threads: [thread("t-1"), thread("t-2", { anchor: TEXT_ANCHOR })],
			loadFailed: false,
			labels: LABELS,
			threadsUrl: THREADS_URL,
			adminUrl: "/_emdash/admin/content/posts/post-1",
			adminTarget: "emdash-admin-posts/post-1",
		};
		await act(async () =>
			handle.open({
				...options,
				focusThreadId: "t-2",
				request: vi.fn(
					() =>
						new Promise<typeof resolved>((resolve) => {
							finishResolve = resolve;
						}),
				),
				onThreadChange,
				onClose: firstOnClose,
			}),
		);
		await vi.waitFor(() => expect(dialog()).toBeTruthy());
		await act(async () => button("Resolve").click());

		await act(async () =>
			handle.open({
				...options,
				focusThreadId: "t-1",
				request: vi.fn(),
				onThreadChange: vi.fn(),
				onClose: secondOnClose,
			}),
		);
		await act(async () => finishResolve(resolved));

		expect(document.querySelector('[role="dialog"]')).not.toBeNull();
		expect(secondOnClose).not.toHaveBeenCalled();
		expect(firstOnClose).toHaveBeenCalledTimes(1);
		expect(onThreadChange).toHaveBeenCalledWith(resolved);
		delete (Element.prototype as Partial<Element>).scrollIntoView;
	});

	it("keeps unsent text for a selection apart from other selections and the field", async () => {
		const request = vi.fn();
		const openOn = async (draftAnchor: typeof TEXT_ANCHOR | null) => {
			await act(async () =>
				handle.open({
					anchor,
					title: "Comments on Body",
					field: "body",
					threads: [],
					loadFailed: false,
					labels: LABELS,
					threadsUrl: THREADS_URL,
					adminUrl: "/_emdash/admin/content/posts/post-1",
					adminTarget: "emdash-admin-posts/post-1",
					draft: draftAnchor ? { anchor: draftAnchor } : null,
					request,
					onThreadChange: vi.fn(),
					onClose: vi.fn(),
				}),
			);
			await vi.waitFor(() => expect(dialog()).toBeTruthy());
		};
		const textarea = () =>
			dialog().querySelector<HTMLTextAreaElement>(".emdash-comments-body > form textarea")!;
		const otherAnchor = { ...TEXT_ANCHOR, start: 0, end: 3, quote: "One", prefix: "" };

		await openOn(TEXT_ANCHOR);
		await type(textarea(), "Which fish?");
		await act(async () => button("Close").click());

		await openOn(otherAnchor);
		expect(textarea().value).toBe("");
		await act(async () => button("Close").click());

		await openOn(null);
		expect(textarea().value).toBe("");
		await act(async () => button("Close").click());

		await openOn(TEXT_ANCHOR);
		expect(textarea().value).toBe("Which fish?");
		expect(request).not.toHaveBeenCalled();
	});

	it("shows every thread on the text it was opened from, and stays open until the last is resolved", async () => {
		Element.prototype.scrollIntoView = () => {};
		const onClose = vi.fn();
		const request = vi.fn(async (url: string) =>
			url.endsWith("/t-2")
				? thread("t-2", { anchor: TEXT_ANCHOR, status: "resolved" })
				: thread("t-3", { anchor: TEXT_ANCHOR, status: "resolved" }),
		);
		await act(async () =>
			handle.open({
				anchor,
				title: "Comments on Body",
				field: "body",
				threads: [
					thread("t-1"),
					thread("t-2", { anchor: TEXT_ANCHOR }),
					thread("t-3", { anchor: TEXT_ANCHOR }),
				],
				loadFailed: false,
				labels: LABELS,
				threadsUrl: THREADS_URL,
				adminUrl: "/_emdash/admin/content/posts/post-1",
				adminTarget: "emdash-admin-posts/post-1",
				focusThreadId: "t-2",
				threadIds: ["t-2", "t-3"],
				request,
				onThreadChange: vi.fn(),
				onClose,
			}),
		);
		await vi.waitFor(() => expect(dialog()).toBeTruthy());
		const shown = () =>
			Array.from(dialog().querySelectorAll(".emdash-comments-thread"), (item) =>
				item.querySelector("a")!.getAttribute("href"),
			);
		expect(shown()).toEqual([
			"/_emdash/admin/content/posts/post-1?thread=t-2",
			"/_emdash/admin/content/posts/post-1?thread=t-3",
		]);

		const first = dialog().querySelector<HTMLElement>(".emdash-comments-thread")!;
		await act(async () => button("Resolve", first).click());
		expect(shown()).toEqual(["/_emdash/admin/content/posts/post-1?thread=t-3"]);
		expect(onClose).not.toHaveBeenCalled();

		await act(async () => button("Resolve").click());
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(onClose).toHaveBeenCalledTimes(1);
		delete (Element.prototype as Partial<Element>).scrollIntoView;
	});

	it("closes once every thread shown is resolved, even when the resolves finish together", async () => {
		Element.prototype.scrollIntoView = () => {};
		const onClose = vi.fn();
		const finish = new Map<string, () => void>();
		const request = vi.fn(
			(url: string) =>
				new Promise<ReturnType<typeof thread>>((resolve) => {
					const id = url.endsWith("/t-2") ? "t-2" : "t-3";
					finish.set(id, () => resolve(thread(id, { anchor: TEXT_ANCHOR, status: "resolved" })));
				}),
		);
		await act(async () =>
			handle.open({
				anchor,
				title: "Comments on Body",
				field: "body",
				threads: [thread("t-2", { anchor: TEXT_ANCHOR }), thread("t-3", { anchor: TEXT_ANCHOR })],
				loadFailed: false,
				labels: LABELS,
				threadsUrl: THREADS_URL,
				adminUrl: "/_emdash/admin/content/posts/post-1",
				adminTarget: "emdash-admin-posts/post-1",
				focusThreadId: "t-2",
				threadIds: ["t-2", "t-3"],
				request,
				onThreadChange: vi.fn(),
				onClose,
			}),
		);
		await vi.waitFor(() => expect(dialog()).toBeTruthy());
		const [first, second] = dialog().querySelectorAll<HTMLElement>(".emdash-comments-thread");
		await act(async () => {
			button("Resolve", first).click();
			button("Resolve", second).click();
		});

		await act(async () => {
			finish.get("t-2")!();
			finish.get("t-3")!();
		});

		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(onClose).toHaveBeenCalledTimes(1);
		delete (Element.prototype as Partial<Element>).scrollIntoView;
	});

	it("shows only the thread opened from its highlight, and leaves focus where it was", async () => {
		const scrolled: Element[] = [];
		Element.prototype.scrollIntoView = function (this: Element) {
			scrolled.push(this);
		};
		const editor = document.createElement("div");
		editor.tabIndex = 0;
		document.body.append(editor);
		editor.focus();
		await act(async () =>
			handle.open({
				anchor,
				title: "Comments on Body",
				field: "body",
				threads: [thread("t-1"), thread("t-2", { anchor: TEXT_ANCHOR })],
				loadFailed: false,
				labels: LABELS,
				threadsUrl: THREADS_URL,
				adminUrl: "/_emdash/admin/content/posts/post-1",
				adminTarget: "emdash-admin-posts/post-1",
				focusThreadId: "t-2",
				request: vi.fn(),
				onThreadChange: vi.fn(),
				onClose: vi.fn(),
			}),
		);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

		const marked = dialog().querySelectorAll(".emdash-comments-thread[data-marked]");
		expect(marked).toHaveLength(1);
		expect(dialog().querySelectorAll(".emdash-comments-thread")).toHaveLength(1);
		expect(dialog().querySelector(".emdash-comments-body > form")).toBeNull();
		expect(marked[0]!.querySelector("a")!.getAttribute("href")).toBe(
			"/_emdash/admin/content/posts/post-1?thread=t-2",
		);
		expect(dialog().querySelector("h2")).toBeNull();
		expect(marked[0]!.querySelector(".emdash-comments-quote")).toBeNull();
		expect(marked[0]!.querySelector("textarea")).not.toBeNull();
		// The close button stays put while the threads scroll.
		const close = button("Close");
		expect(close.parentElement).toBe(dialog());
		expect(dialog().querySelector(".emdash-comments-body")!.contains(close)).toBe(false);
		expect(scrolled).toEqual([marked[0]]);
		expect(document.activeElement).toBe(editor);
		delete (Element.prototype as Partial<Element>).scrollIntoView;
	});

	it("moves focus to the marked thread's reply when opened from the keyboard, and gives it back to the editor on Escape", async () => {
		Element.prototype.scrollIntoView = () => {};
		const editor = document.createElement("div");
		editor.tabIndex = 0;
		document.body.append(editor);
		editor.focus();
		await act(async () =>
			handle.open({
				anchor,
				title: "Comments on Body",
				field: "body",
				threads: [thread("t-1"), thread("t-2", { anchor: TEXT_ANCHOR })],
				loadFailed: false,
				labels: LABELS,
				threadsUrl: THREADS_URL,
				adminUrl: "/_emdash/admin/content/posts/post-1",
				adminTarget: "emdash-admin-posts/post-1",
				focusThreadId: "t-2",
				returnFocus: editor,
				request: vi.fn(),
				onThreadChange: vi.fn(),
				onClose: vi.fn(),
			}),
		);

		const markedReply = () =>
			dialog().querySelector<HTMLTextAreaElement>(".emdash-comments-thread[data-marked] textarea");
		await vi.waitFor(() => expect(document.activeElement).toBe(markedReply()));

		await act(async () => {
			markedReply()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(document.activeElement).toBe(editor);
		delete (Element.prototype as Partial<Element>).scrollIntoView;
	});
});

describe("comment popover placement", () => {
	const line = (top: number) => ({ top, bottom: top + 20 });

	it("goes on the side its content fits, and covers its text only when neither side has 240px", () => {
		expect(placeCommentsPopover(line(100), 800, 300, null)).toEqual({
			side: "below",
			maxHeight: 480,
		});
		expect(placeCommentsPopover(line(600), 800, 300, null)).toEqual({
			side: "above",
			maxHeight: 480,
		});
		expect(placeCommentsPopover(line(250), 600, 400, null)).toEqual({
			side: "below",
			maxHeight: 316,
		});
		// A 640×400 viewport, as at 200% zoom.
		expect(placeCommentsPopover(line(190), 400, 300, null)).toEqual({
			side: "cover",
			maxHeight: 384,
		});
		expect(placeCommentsPopover(line(190), 400, 150, null)).toEqual({
			side: "below",
			maxHeight: 176,
		});
	});

	it("stays on its side while its content grows, as long as that side has room", () => {
		const text = line(476);
		expect(placeCommentsPopover(text, 810, 200, null).side).toBe("below");
		expect(placeCommentsPopover(text, 810, 470, "below")).toEqual({
			side: "below",
			maxHeight: 300,
		});
		expect(placeCommentsPopover(text, 810, 470, null).side).toBe("above");
	});

	it("fits the visual viewport, which an on-screen keyboard shrinks", async () => {
		const root = document.documentElement;
		Object.defineProperty(root, "clientHeight", { configurable: true, value: 800 });
		const rect = { top: 100, bottom: 120, left: 0, right: 20, width: 20, height: 20, x: 0, y: 100 };
		anchor.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect });
		const keyboardOpen = Object.assign(new EventTarget(), {
			offsetLeft: 0,
			offsetTop: 0,
			width: 1024,
			height: 300,
			scale: 1,
		});
		Object.defineProperty(window, "visualViewport", { configurable: true, value: keyboardOpen });
		try {
			await open();
			// 300px visible, less the anchor's 120px bottom, the 6px gap and the 8px margin.
			await vi.waitFor(() =>
				expect(dialog().style.getPropertyValue("--emdash-comments-room")).toBe("166px"),
			);
		} finally {
			Reflect.deleteProperty(window, "visualViewport");
			Reflect.deleteProperty(root, "clientHeight");
		}
	});
});

describe("comment author names", () => {
	it("keeps a long name's full text in its title, since it stops at two lines", async () => {
		const name = "Aleksandra Wiśniewska-Kowalczyk de la Fontaine-Sørensen Montgomery";
		const long = thread("t-1");
		long.comments[0]!.author = { id: "user-2", name };
		await open({ threads: [long] });
		expect(dialog().querySelector(".emdash-comments-author")?.getAttribute("title")).toBe(name);
	});
});
