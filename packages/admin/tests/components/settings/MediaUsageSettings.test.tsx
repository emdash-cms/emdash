import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { userEvent } from "vitest/browser";

import type {
	MediaUsageCollectionError,
	MediaUsageCollectionState,
	MediaUsageCollectionStatus,
	MediaUsageProgress,
	MediaUsageProgressAdvanceResponse,
	MediaUsageStatus,
} from "../../../src/lib/api/media-usage-activation.js";
import { render } from "../../utils/render.tsx";

const activationMocks = vi.hoisted(() => ({
	fetchStatus: vi.fn(),
	fetchProgress: vi.fn(),
	advance: vi.fn(),
	advanceProgress: vi.fn(),
	fetchUsageStatus: vi.fn(),
	reindex: vi.fn(),
	retryCollection: vi.fn(),
	retryDeletion: vi.fn(),
	fetchFailedWork: vi.fn(),
}));
const currentUserMock = vi.hoisted(() => vi.fn());
const manifestMock = vi.hoisted(() => vi.fn());

vi.mock("../../../src/lib/api/media-usage-activation.js", async () => {
	const actual = await vi.importActual<
		typeof import("../../../src/lib/api/media-usage-activation.js")
	>("../../../src/lib/api/media-usage-activation.js");
	return {
		...actual,
		fetchMediaUsageActivationStatus: activationMocks.fetchStatus,
		fetchMediaUsageProgress: activationMocks.fetchProgress,
		advanceMediaUsageActivation: activationMocks.advance,
		advanceMediaUsageProgress: activationMocks.advanceProgress,
		fetchMediaUsageStatus: activationMocks.fetchUsageStatus,
		reindexMediaUsageCollection: activationMocks.reindex,
		retryMediaUsageCollection: activationMocks.retryCollection,
		retryMediaUsageDeletion: activationMocks.retryDeletion,
		fetchFailedMediaUsageWork: activationMocks.fetchFailedWork,
	};
});

vi.mock("../../../src/lib/api/client.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../src/lib/api/client.js")>()),
	fetchManifest: manifestMock,
}));

vi.mock("../../../src/lib/api/current-user.js", () => ({
	useCurrentUser: currentUserMock,
}));

const {
	MEDIA_USAGE_ACTIVATION_QUERY_KEY,
	MEDIA_USAGE_PROGRESS_QUERY_KEY,
	MediaUsageActivationRequestError,
} = await import("../../../src/lib/api/media-usage-activation.js");
const { MediaUsageSettings } =
	await import("../../../src/components/settings/MediaUsageSettings.js");

type ActivationState = "expanded" | "activating" | "active";

const MANIFEST = {
	collections: {
		posts: { label: "Blog posts" },
		pages: { label: "Pages" },
		products: { label: "Products" },
		events: { label: "Events" },
	},
};
const COLLECTION_ENTRIES = [
	["posts", 40],
	["pages", 10],
] as const;
const RESOURCE_LIMIT: MediaUsageCollectionError = {
	code: "MEDIA_USAGE_RESOURCE_LIMIT",
	occurredAt: "2026-08-16T09:05:00.000Z",
	retryAt: null,
};

function status(state: ActivationState, options: { failed?: boolean } = {}) {
	return {
		state,
		collectionCursor: state === "activating" ? "posts" : null,
		attemptCount: state === "expanded" ? 0 : 1,
		drainConfirmedAt: state === "expanded" ? null : "2026-08-16T09:00:00.000Z",
		lastAttemptedAt: state === "expanded" ? null : "2026-08-16T09:00:00.000Z",
		lastErrorCode: options.failed ? ("MEDIA_USAGE_ACTIVATION_FAILED" as const) : null,
		leaseExpiresAt: null,
		activatedAt: state === "active" ? "2026-08-16T09:00:01.000Z" : null,
		updatedAt: "2026-08-16T09:00:01.000Z",
	};
}

function collection(
	slug: string,
	entries: number,
	state: MediaUsageCollectionState,
): MediaUsageCollectionStatus {
	return {
		slug,
		entries,
		indexed: state === "ready" ? entries : Math.floor(entries * 0.4),
		state,
		completedAt: state === "ready" ? "2026-08-16T09:00:01.000Z" : null,
		error: state === "failed" ? RESOURCE_LIMIT : null,
	};
}

/** Per-collection status that agrees with a progress response, as the server's does. */
function usageStatus(progress: MediaUsageProgress | null): MediaUsageStatus {
	const collections = progress
		? COLLECTION_ENTRIES.slice(0, progress.totalCollections).map(([slug, entries], index) =>
				collection(
					slug,
					entries,
					index < progress.readyCollections
						? "ready"
						: progress.status === "needs_attention"
							? "failed"
							: "indexing",
				),
			)
		: [];
	return { collections, deletedCollections: [], lastFailure: null };
}

/** The progress the page last received from either progress request. */
function lastProgress(): MediaUsageProgress | null {
	const received = [
		...receivedProgress(activationMocks.fetchProgress, (progress: MediaUsageProgress) => progress),
		...receivedProgress(
			activationMocks.advanceProgress,
			(response: MediaUsageProgressAdvanceResponse) => response.progress,
		),
	];
	return received.toSorted((a, b) => a.order - b.order).at(-1)?.progress ?? null;
}

function receivedProgress<T>(fn: Mock, progressOf: (value: T) => MediaUsageProgress | null) {
	const { settledResults, invocationCallOrder } = fn.mock;
	return settledResults.flatMap((result, index) =>
		result.type === "fulfilled"
			? [{ order: invocationCallOrder[index] ?? 0, progress: progressOf(result.value as T) }]
			: [],
	);
}

function setCurrentUser(role: number | null, isLoading = false) {
	currentUserMock.mockReturnValue({
		data: role === null ? null : { id: "user-1", email: "admin@example.com", role },
		isLoading,
	});
}

function createQueryClient() {
	return new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
}

async function renderPage(queryClient = createQueryClient()) {
	const screen = await render(
		<QueryClientProvider client={queryClient}>
			<Toasty>
				<MediaUsageSettings />
			</Toasty>
		</QueryClientProvider>,
	);
	return { queryClient, screen };
}

type Screen = Awaited<ReturnType<typeof renderPage>>["screen"];

async function openConfirmation(screen: Screen) {
	await userEvent.click(screen.getByRole("switch", { name: "Tracking" }));
	await expect
		.element(screen.getByRole("dialog", { name: "Turn on media usage tracking?" }))
		.toBeVisible();
	const dialog = screen.getByRole("dialog", { name: "Turn on media usage tracking?" });
	await acknowledgeDrain(dialog, "Turn on");
}

const DRAIN_ACKNOWLEDGEMENT =
	"I’ve completed these steps and understand tracking can’t be turned off.";

/** Writers must be paused before setup; the confirm button stays disabled until that's ticked. */
async function acknowledgeDrain(dialog: ReturnType<Screen["getByRole"]>, confirmLabel: string) {
	for (const step of [
		"Finish any current edits.",
		"Pause other tools that update content.",
		"Wait for updates already in progress to finish.",
	]) {
		await expect.element(dialog.getByText(step)).toBeVisible();
	}
	const confirm = dialog.getByRole("button", { name: confirmLabel });
	await expect.element(confirm).toBeDisabled();
	await userEvent.click(dialog.getByRole("checkbox", { name: DRAIN_ACKNOWLEDGEMENT }));
	await expect.element(confirm).toBeEnabled();
}

async function submitConfirmation(screen: Screen) {
	const dialog = screen.getByRole("dialog", { name: "Turn on media usage tracking?" });
	const confirm = dialog.getByRole("button", { name: "Turn on" });
	confirm.element().focus();
	await userEvent.keyboard("{Enter}");
}

function retryButton(screen: Screen) {
	return screen.getByRole("button", { name: "Retry", exact: true });
}

function collectionRow(screen: Screen, label: string) {
	return screen.getByRole("row").filter({ hasText: label });
}

async function copyDebugReport(screen: Screen) {
	await userEvent.click(screen.getByRole("button", { name: "More tracking actions" }));
	await userEvent.click(screen.getByRole("menuitem", { name: "Copy debug report" }));
}

describe("MediaUsageSettings", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setCurrentUser(50);
		activationMocks.fetchStatus.mockResolvedValue(status("expanded"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "indexing",
			readyCollections: 1,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: {
				status: "indexing",
				readyCollections: 1,
				totalCollections: 2,
			},
			nextRequestInMs: null,
		});
		activationMocks.fetchUsageStatus.mockImplementation(async () => usageStatus(lastProgress()));
		activationMocks.reindex.mockResolvedValue(undefined);
		activationMocks.retryCollection.mockResolvedValue(undefined);
		activationMocks.retryDeletion.mockResolvedValue(undefined);
		activationMocks.fetchFailedWork.mockResolvedValue({ items: [], truncated: false });
		manifestMock.mockResolvedValue(MANIFEST);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("denies a direct Editor visit before requesting activation status", async () => {
		setCurrentUser(40);

		const { screen } = await renderPage();

		await expect
			.element(screen.getByRole("heading", { name: "Access denied" }))
			.toBeInTheDocument();
		expect(activationMocks.fetchStatus).not.toHaveBeenCalled();
		expect(activationMocks.fetchUsageStatus).not.toHaveBeenCalled();
		expect(manifestMock).not.toHaveBeenCalled();
		expect(screen.getByRole("switch", { name: "Tracking" }).query()).toBeNull();
	});

	it("turns tracking on from the switch with one confirmation", async () => {
		const activating = status("activating");
		activationMocks.advance.mockResolvedValue({
			outcome: "activating",
			processedCollections: 1,
			activation: activating,
		});
		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Tracking is off" })).toBeVisible();
		await expect.element(screen.getByRole("switch", { name: "Tracking" })).not.toBeChecked();
		await openConfirmation(screen);
		const dialog = screen.getByRole("dialog", { name: "Turn on media usage tracking?" });
		const confirm = dialog.getByRole("button", { name: "Turn on" });
		await expect.element(confirm).toBeEnabled();
		expect(activationMocks.advance).not.toHaveBeenCalled();
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.element(screen.getByRole("heading", { name: "Indexing", exact: true }))
			.toBeInTheDocument();
		expect(retryButton(screen).query()).toBeNull();
		expect(screen.getByRole("dialog").query()).toBeNull();
		expect(activationMocks.advance).toHaveBeenCalledOnce();
		expect(activationMocks.advance).toHaveBeenCalledWith({ writersDrained: true });
		expect(activationMocks.fetchStatus).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());
	});

	it("reads durable Ready without advancing when an already-ready page opens", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: {
				status: "ready",
				readyCollections: 2,
				totalCollections: 2,
			},
			nextRequestInMs: null,
		});

		const { queryClient, screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		await expect.element(screen.getByText("50 entries", { exact: true })).toBeVisible();
		expect(activationMocks.fetchProgress).toHaveBeenCalledOnce();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();
		expect(queryClient.getQueryData(MEDIA_USAGE_PROGRESS_QUERY_KEY)).toEqual(
			expect.objectContaining({ status: "ready" }),
		);
	});

	it("keeps cached Ready visible while revisit status reads are in flight", async () => {
		let finishStatus!: (value: ReturnType<typeof status>) => void;
		activationMocks.fetchStatus.mockImplementation(
			() => new Promise((resolve) => (finishStatus = resolve)),
		);
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		const queryClient = createQueryClient();
		queryClient.setQueryData(MEDIA_USAGE_ACTIVATION_QUERY_KEY, status("active"));
		queryClient.setQueryData(MEDIA_USAGE_PROGRESS_QUERY_KEY, {
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});

		const { screen } = await renderPage(queryClient);

		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(screen.getByRole("heading", { name: "Indexing", exact: true }).query()).toBeNull();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();

		finishStatus(status("active"));
		await vi.waitFor(() => expect(activationMocks.fetchProgress).toHaveBeenCalledOnce());
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();
	});

	it("does not claim indexing while the first durable progress read is pending", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		let finishProgress!: (value: {
			status: "ready";
			readyCollections: number;
			totalCollections: number;
		}) => void;
		activationMocks.fetchProgress.mockImplementation(
			() => new Promise((resolve) => (finishProgress = resolve)),
		);

		const { screen } = await renderPage();

		await vi.waitFor(() => expect(activationMocks.fetchProgress).toHaveBeenCalledOnce());
		await expect.element(screen.getByText("Loading media usage tracking settings…")).toBeVisible();
		expect(screen.getByRole("heading", { name: "Indexing", exact: true }).query()).toBeNull();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();

		finishProgress({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
	});

	it("follows an existing continuation even when the page already shows Ready", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: 0,
			})
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: null,
			});

		await renderPage();
		await vi.advanceTimersByTimeAsync(0);

		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2));
	});

	it("blocks duplicate activation and renders the confirmed active state", async () => {
		let resolveAdvance!: (value: unknown) => void;
		activationMocks.advance.mockImplementation(
			() => new Promise((resolve) => (resolveAdvance = resolve)),
		);
		const { screen } = await renderPage();
		await openConfirmation(screen);

		await submitConfirmation(screen);
		const pending = screen.getByRole("button", { name: "Turning on…" });
		await expect.element(pending).toBeDisabled();
		pending.element().click();
		expect(activationMocks.advance).toHaveBeenCalledOnce();
		window.dispatchEvent(new PageTransitionEvent("pagehide"));
		window.dispatchEvent(new PageTransitionEvent("pageshow"));
		expect(activationMocks.fetchStatus).toHaveBeenCalledOnce();

		resolveAdvance({ outcome: "active", processedCollections: 1, activation: status("active") });
		await expect
			.element(screen.getByRole("heading", { name: "Indexing", exact: true }))
			.toBeInTheDocument();
		expect(retryButton(screen).query()).toBeNull();
	});

	it("keeps the confirmation open while activation is pending", async () => {
		activationMocks.advance.mockImplementation(() => new Promise(() => {}));
		const { screen } = await renderPage();
		await openConfirmation(screen);

		await submitConfirmation(screen);
		const dialog = screen.getByRole("dialog", { name: "Turn on media usage tracking?" });
		await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await userEvent.keyboard("{Escape}");

		await expect.element(dialog).toBeVisible();
		expect(activationMocks.advance).toHaveBeenCalledOnce();
	});

	it("returns focus to the tracking switch when the dialog is cancelled", async () => {
		const { screen } = await renderPage();
		const trigger = screen.getByRole("switch", { name: "Tracking" });
		await expect.element(trigger).toBeVisible();
		trigger.element().focus();
		await userEvent.keyboard("{Enter}");
		await expect
			.element(screen.getByRole("dialog", { name: "Turn on media usage tracking?" }))
			.toBeVisible();
		const cancel = screen.getByRole("button", { name: "Cancel" });
		cancel.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
		expect(document.activeElement).toBe(trigger.element());
		await expect.element(trigger).not.toBeChecked();
		await userEvent.keyboard("{Enter}");
		const reopened = screen.getByRole("dialog", { name: "Turn on media usage tracking?" });
		await expect.element(reopened.getByRole("checkbox")).not.toBeChecked();
		await expect.element(reopened.getByRole("button", { name: "Turn on" })).toBeDisabled();
		expect(activationMocks.advance).not.toHaveBeenCalled();
	});

	it("closes the confirmation when the page is hidden", async () => {
		let visibility: DocumentVisibilityState = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		const { screen } = await renderPage();
		await openConfirmation(screen);

		visibility = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
	});

	it("keeps a pending confirmation until the return status proves activation started", async () => {
		let visibility: DocumentVisibilityState = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		activationMocks.advance.mockImplementation(() => new Promise(() => {}));
		activationMocks.fetchStatus
			.mockResolvedValueOnce(status("expanded"))
			.mockResolvedValueOnce(status("activating"));
		const { screen } = await renderPage();
		await openConfirmation(screen);
		await submitConfirmation(screen);

		visibility = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		await new Promise((resolve) => window.setTimeout(resolve, 300));
		expect(
			screen.getByRole("dialog", { name: "Turn on media usage tracking?" }).query(),
		).not.toBeNull();

		visibility = "visible";
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.waitFor(() => expect(activationMocks.fetchStatus).toHaveBeenCalledTimes(2));
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
	});

	it("recovers an ambiguous activation response with one status read", async () => {
		activationMocks.advance.mockRejectedValue(
			new MediaUsageActivationRequestError("advance_failure", 500),
		);
		const { screen } = await renderPage();
		await openConfirmation(screen);
		activationMocks.fetchStatus.mockResolvedValue(status("active"));

		await submitConfirmation(screen);

		await expect
			.element(screen.getByRole("heading", { name: "Indexing", exact: true }))
			.toBeInTheDocument();
		expect(activationMocks.fetchStatus).toHaveBeenCalledTimes(2);
		expect(activationMocks.advance).toHaveBeenCalledOnce();
	});

	it("keeps writers paused when an ambiguous response cannot be confirmed", async () => {
		activationMocks.advance.mockRejectedValue(
			new MediaUsageActivationRequestError("advance_failure", 500),
		);
		const { screen } = await renderPage();
		await openConfirmation(screen);
		activationMocks.fetchStatus.mockRejectedValue(
			new MediaUsageActivationRequestError("read_failure", 500),
		);

		await submitConfirmation(screen);

		await expect
			.element(
				screen.getByText(
					"Activation cannot be confirmed. Keep editing paused and refresh the status.",
				),
			)
			.toBeInTheDocument();
		expect(activationMocks.fetchStatus).toHaveBeenCalledTimes(2);
	});

	it("keeps validation blocking after leaving and returning", async () => {
		activationMocks.advance.mockRejectedValue(
			new MediaUsageActivationRequestError("validation", 400),
		);
		const { screen } = await renderPage();
		await openConfirmation(screen);
		await submitConfirmation(screen);
		await expect
			.element(screen.getByText("Reload after updating EmDash before trying again."))
			.toBeInTheDocument();

		activationMocks.fetchStatus.mockResolvedValue(status("activating"));
		window.dispatchEvent(new PageTransitionEvent("pagehide"));
		window.dispatchEvent(new PageTransitionEvent("pageshow"));

		await expect
			.element(screen.getByText("Reload after updating EmDash before trying again."))
			.toBeInTheDocument();
		expect(activationMocks.advance).toHaveBeenCalledOnce();
	});

	it("does not move focus when an already-active page first loads", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));

		const { screen } = await renderPage();
		const heading = screen.getByRole("heading", { name: "Indexing", exact: true });
		await expect.element(heading).toBeInTheDocument();
		expect(document.activeElement).not.toBe(heading.element());
	});

	it.each([
		["indexing", "Indexing", "44 of 50 entries"],
		["ready", "Up to date", "50 entries"],
		["needs_attention", "Needs attention", "Pages couldn’t finish indexing."],
	] as const)("shows %s progress after activation", async (progressStatus, heading, summary) => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: {
				status: progressStatus,
				readyCollections: progressStatus === "ready" ? 2 : 1,
				totalCollections: 2,
			},
			nextRequestInMs: progressStatus === "needs_attention" ? 0 : null,
		});

		const { screen } = await renderPage();

		await expect
			.element(screen.getByRole("heading", { name: heading, exact: true }))
			.toBeInTheDocument();
		await expect.element(screen.getByText(summary, { exact: true })).toBeVisible();
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
	});

	it("renders progress counts with an incomplete RTL catalog", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: {
				status: "indexing",
				readyCollections: 1,
				totalCollections: 2,
			},
			nextRequestInMs: null,
		});
		i18n.loadAndActivate({ locale: "ar", messages: {} });

		try {
			const { screen } = await renderPage();

			await expect.element(screen.getByText("44 of 50 entries", { exact: true })).toBeVisible();
		} finally {
			i18n.loadAndActivate({ locale: "en", messages: {} });
		}
	});

	it("shows Retry setup only for a stored activation failure", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("activating", { failed: true }));

		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		await expect.element(screen.getByText("Setup couldn’t finish.")).toBeVisible();
		await userEvent.click(retryButton(screen));
		const dialog = screen.getByRole("dialog", { name: "Retry setup?" });
		await expect.element(dialog).toBeVisible();
		await acknowledgeDrain(dialog, "Retry setup");
		expect(activationMocks.advance).not.toHaveBeenCalled();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();
	});

	it("opens Retry setup from the switch after a stored activation failure", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("activating", { failed: true }));

		const { screen } = await renderPage();
		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		await userEvent.click(screen.getByRole("switch", { name: "Tracking" }));

		await expect.element(screen.getByRole("dialog", { name: "Retry setup?" })).toBeVisible();
		expect(screen.getByRole("alertdialog").query()).toBeNull();
		expect(activationMocks.advance).not.toHaveBeenCalled();
	});

	it("restarts progress after retrying a failure discovered by the page loop", async () => {
		activationMocks.fetchStatus
			.mockResolvedValueOnce(status("active"))
			.mockResolvedValue(status("activating", { failed: true }));
		activationMocks.advanceProgress
			.mockRejectedValueOnce(new MediaUsageActivationRequestError("advance_failure", 500))
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: null,
			});
		activationMocks.advance.mockResolvedValue({
			outcome: "activating",
			processedCollections: 1,
			activation: status("activating"),
		});
		const { screen } = await renderPage();
		await expect.element(screen.getByText("Setup couldn’t finish.")).toBeVisible();

		await userEvent.click(retryButton(screen));
		const dialog = screen.getByRole("dialog", { name: "Retry setup?" });
		await acknowledgeDrain(dialog, "Retry setup");
		const confirm = dialog.getByRole("button", { name: "Retry setup" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2);
	});

	it("shows no mutation action while ordinary activation is progressing", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("activating"));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("activating"),
			progress: null,
			nextRequestInMs: 30_000,
		});

		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Setting up" })).toBeVisible();
		await expect.element(screen.getByRole("switch", { name: "Tracking" })).toBeDisabled();
		expect(retryButton(screen).query()).toBeNull();
	});

	it("keeps active setup visible when progress cannot be loaded", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress.mockRejectedValue(
			new MediaUsageActivationRequestError("advance_failure", 500),
		);
		activationMocks.fetchProgress.mockRejectedValue(
			new MediaUsageActivationRequestError("read_failure", 500),
		);

		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		await expect.element(screen.getByText("The last step couldn’t finish.")).toBeVisible();
		await expect.element(retryButton(screen)).toBeInTheDocument();
		await expect.element(screen.getByRole("switch", { name: "Tracking" })).toBeChecked();
	});

	it("reconciles durable progress before offering a transient retry", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "indexing",
			readyCollections: 1,
			totalCollections: 2,
		});
		activationMocks.advanceProgress
			.mockRejectedValueOnce(new MediaUsageActivationRequestError("advance_failure", 500))
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: null,
			});

		const { screen } = await renderPage();

		await expect.element(retryButton(screen)).toBeVisible();
		expect(activationMocks.fetchStatus).toHaveBeenCalledTimes(2);
		expect(activationMocks.fetchProgress).toHaveBeenCalledTimes(2);
		await userEvent.click(retryButton(screen));
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2);
		expect(activationMocks.advance).not.toHaveBeenCalled();
	});

	it("accepts durable Ready after the final progress response is lost", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockRejectedValue(
			new MediaUsageActivationRequestError("advance_failure", 500),
		);

		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(retryButton(screen).query()).toBeNull();
		expect(activationMocks.fetchProgress).toHaveBeenCalledOnce();
	});

	it("follows another owner after a busy response without another mutation", async () => {
		activationMocks.advance.mockRejectedValue(new MediaUsageActivationRequestError("busy", 409));
		activationMocks.fetchStatus
			.mockResolvedValueOnce(status("expanded"))
			.mockResolvedValue(status("activating"));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("activating"),
			progress: null,
			nextRequestInMs: 30_000,
		});
		const { screen } = await renderPage();
		await openConfirmation(screen);
		await submitConfirmation(screen);

		await expect.element(screen.getByRole("heading", { name: "Setting up" })).toBeVisible();
		expect(retryButton(screen).query()).toBeNull();
		expect(activationMocks.fetchStatus).toHaveBeenCalledTimes(2);
		expect(activationMocks.advance).toHaveBeenCalledOnce();
	});

	it("moves focus to the recovered state after a slow busy status read", async () => {
		activationMocks.advance.mockRejectedValue(new MediaUsageActivationRequestError("busy", 409));
		let finishStatus!: (value: ReturnType<typeof status>) => void;
		activationMocks.fetchStatus
			.mockResolvedValueOnce(status("expanded"))
			.mockImplementation(() => new Promise((resolve) => (finishStatus = resolve)));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("activating"),
			progress: null,
			nextRequestInMs: 30_000,
		});
		const { screen } = await renderPage();
		await openConfirmation(screen);
		await submitConfirmation(screen);
		await expect.element(screen.getByRole("button", { name: "Refresh status" })).toBeVisible();

		finishStatus(status("activating"));
		const heading = screen.getByRole("heading", { name: "Setting up" });
		await expect.element(heading).toBeVisible();
		expect(document.activeElement).toBe(heading.element());
	});

	it("follows an immediate continuation without the old polling delay", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "indexing",
					readyCollections: 1,
					totalCollections: 2,
				},
				nextRequestInMs: 0,
			})
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: null,
			});
		const { screen } = await renderPage();

		await vi.advanceTimersByTimeAsync(0);
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2));
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
	});

	it("waits for the server-provided delayed continuation", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "indexing",
					readyCollections: 1,
					totalCollections: 2,
				},
				nextRequestInMs: 30_000,
			})
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: null,
			});
		await renderPage();
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());

		await vi.advanceTimersByTimeAsync(20_000);
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2);
	});

	it("cancels a delayed successor while hidden and resumes after a status read", async () => {
		vi.useFakeTimers();
		let visibility: DocumentVisibilityState = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "indexing",
					readyCollections: 1,
					totalCollections: 2,
				},
				nextRequestInMs: 30_000,
			})
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: {
					status: "ready",
					readyCollections: 2,
					totalCollections: 2,
				},
				nextRequestInMs: null,
			});
		await renderPage();
		await vi.advanceTimersByTimeAsync(0);
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());

		visibility = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(30_000);
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();

		visibility = "visible";
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(0);
		expect(activationMocks.fetchStatus).toHaveBeenCalledTimes(2);
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2));
	});

	it("does not resume from stale activation data when the return status read fails", async () => {
		vi.useFakeTimers();
		let visibility: DocumentVisibilityState = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		activationMocks.fetchStatus
			.mockResolvedValueOnce(status("active"))
			.mockRejectedValue(new MediaUsageActivationRequestError("read_failure", 500));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: { status: "indexing", readyCollections: 1, totalCollections: 2 },
			nextRequestInMs: null,
		});
		const { screen } = await renderPage();
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());

		visibility = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		visibility = "visible";
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(0);

		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
	});

	it("does not overlap progress requests when visibility returns", async () => {
		vi.useFakeTimers();
		let visibility: DocumentVisibilityState = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		let finishProgress!: (value: {
			activation: ReturnType<typeof status>;
			progress: { status: "indexing"; readyCollections: number; totalCollections: number };
			nextRequestInMs: 0;
		}) => void;
		activationMocks.advanceProgress
			.mockImplementationOnce(() => new Promise((resolve) => (finishProgress = resolve)))
			.mockResolvedValueOnce({
				activation: status("active"),
				progress: { status: "ready", readyCollections: 2, totalCollections: 2 },
				nextRequestInMs: null,
			});
		await renderPage();
		await vi.advanceTimersByTimeAsync(0);
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());

		visibility = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		visibility = "visible";
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(0);

		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
		finishProgress({
			activation: status("active"),
			progress: { status: "indexing", readyCollections: 1, totalCollections: 2 },
			nextRequestInMs: 0,
		});
		await vi.advanceTimersByTimeAsync(0);
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledTimes(2));
	});

	it("cancels a delayed successor when the page unmounts", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: { status: "indexing", readyCollections: 1, totalCollections: 2 },
			nextRequestInMs: 30_000,
		});
		const { screen } = await renderPage();
		await vi.advanceTimersByTimeAsync(0);
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());

		await screen.unmount();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
	});

	it("keeps shared progress truthful when an in-flight step finishes after unmount", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		let finishProgress!: (value: {
			activation: ReturnType<typeof status>;
			progress: { status: "ready"; readyCollections: number; totalCollections: number };
			nextRequestInMs: null;
		}) => void;
		activationMocks.advanceProgress.mockImplementation(
			() => new Promise((resolve) => (finishProgress = resolve)),
		);
		const { queryClient, screen } = await renderPage();
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());

		await screen.unmount();
		finishProgress({
			activation: status("active"),
			progress: { status: "ready", readyCollections: 2, totalCollections: 2 },
			nextRequestInMs: null,
		});

		await vi.waitFor(() =>
			expect(queryClient.getQueryData(MEDIA_USAGE_PROGRESS_QUERY_KEY)).toEqual(
				expect.objectContaining({ status: "ready" }),
			),
		);
	});

	it("lists each collection under its manifest label with its indexing state", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "needs_attention",
			readyCollections: 1,
			totalCollections: 4,
		});
		activationMocks.fetchUsageStatus.mockResolvedValue({
			collections: [
				collection("events", 8, "failed"),
				collection("pages", 10, "indexing"),
				collection("posts", 40, "ready"),
				collection("products", 6, "waiting"),
			],
			deletedCollections: [],
			lastFailure: null,
		});

		const { screen } = await renderPage();

		for (const [label, state] of [
			["Blog posts", "Ready"],
			["Pages", "Indexing"],
			["Products", "Waiting"],
			["Events", "Failed"],
		] as const) {
			await expect.element(collectionRow(screen, label)).toHaveTextContent(state);
		}
	});

	it("explains a failed collection and retries it from the error details", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress
			.mockResolvedValueOnce({
				status: "needs_attention",
				readyCollections: 1,
				totalCollections: 2,
			})
			.mockResolvedValue({ status: "indexing", readyCollections: 1, totalCollections: 2 });
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: { status: "ready", readyCollections: 2, totalCollections: 2 },
			nextRequestInMs: null,
		});
		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		await expect.element(screen.getByText("Pages couldn’t finish indexing.")).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "Details", exact: true }));
		const dialog = screen.getByRole("dialog", { name: "Pages couldn’t finish indexing" });
		await expect.element(dialog.getByText("Ran into a server limit")).toBeVisible();
		await expect.element(dialog.getByText("MEDIA_USAGE_RESOURCE_LIMIT")).toBeVisible();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();

		const retryNow = dialog.getByRole("button", { name: "Retry now" });
		retryNow.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(dialog.query()).toBeNull();
		expect(activationMocks.retryCollection).toHaveBeenCalledOnce();
		expect(activationMocks.retryCollection).toHaveBeenCalledWith("pages");
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
		expect(activationMocks.advance).not.toHaveBeenCalled();
	});

	it("re-indexes a collection from its row menu and resumes progress", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress
			.mockResolvedValueOnce({ status: "ready", readyCollections: 2, totalCollections: 2 })
			.mockResolvedValue({ status: "indexing", readyCollections: 1, totalCollections: 2 });
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: { status: "ready", readyCollections: 2, totalCollections: 2 },
			nextRequestInMs: null,
		});
		const { screen } = await renderPage();
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();

		await screen.getByRole("button", { name: "Actions for Blog posts" }).click();
		await screen.getByRole("menuitem", { name: "Re-index" }).click();

		await expect.element(screen.getByText("Re-indexing Blog posts")).toBeVisible();
		expect(activationMocks.reindex).toHaveBeenCalledOnce();
		expect(activationMocks.reindex).toHaveBeenCalledWith("posts");
		await vi.waitFor(() => expect(activationMocks.advanceProgress).toHaveBeenCalledOnce());
	});

	it("retries cleanup when a deleted collection's cleanup failed", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "needs_attention",
			readyCollections: 2,
			totalCollections: 2,
		});
		activationMocks.fetchUsageStatus.mockImplementation(async () => ({
			...usageStatus(lastProgress()),
			deletedCollections: [
				{
					collectionId: "01JDELETEDCOLLECTION",
					slug: "old_news",
					state: "failed",
					error: {
						code: "MEDIA_USAGE_COLLECTION_DELETION_FAILED",
						occurredAt: "2026-08-16T09:05:00.000Z",
						retryAt: null,
					},
				},
			],
		}));
		const { screen } = await renderPage();

		await expect
			.element(screen.getByText("Cleanup after deleting old_news couldn’t finish."))
			.toBeVisible();
		await expect.element(collectionRow(screen, "old_news")).toHaveTextContent("Deleted");
		await screen.getByRole("button", { name: "Actions for old_news" }).click();
		await screen.getByRole("menuitem", { name: "Retry cleanup" }).click();

		await vi.waitFor(() => expect(activationMocks.retryDeletion).toHaveBeenCalledOnce());
		expect(activationMocks.retryDeletion).toHaveBeenCalledWith("01JDELETEDCOLLECTION");
		expect(activationMocks.retryCollection).not.toHaveBeenCalled();
	});

	it("shows a stored step failure with its cause and error ID", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchUsageStatus.mockImplementation(async () => ({
			...usageStatus(lastProgress()),
			lastFailure: {
				code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
				occurredAt: "2026-08-16T09:10:00.000Z",
				errorId: "01JSTEPFAILURE",
				cause: "D1_ERROR",
			},
		}));
		const { screen } = await renderPage();

		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		await expect.element(screen.getByText("The last step couldn’t finish.")).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "Details", exact: true }));

		const dialog = screen.getByRole("dialog", { name: "The last step couldn’t finish" });
		await expect.element(dialog.getByText("The server couldn’t continue")).toBeVisible();
		await expect.element(dialog.getByText("D1_ERROR")).toBeVisible();
		await expect.element(dialog.getByText("01JSTEPFAILURE")).toBeVisible();
	});

	it("runs a step to clear a stored failure even when indexing is done", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: { status: "ready", readyCollections: 2, totalCollections: 2 },
			nextRequestInMs: null,
		});
		activationMocks.fetchUsageStatus.mockImplementation(async () => ({
			...usageStatus(lastProgress()),
			lastFailure: activationMocks.advanceProgress.mock.calls.length
				? null
				: {
						code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
						occurredAt: "2026-08-16T09:10:00.000Z",
						errorId: "01JSTEPFAILURE",
						cause: null,
					},
		}));
		const { screen } = await renderPage();
		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		expect(activationMocks.advanceProgress).not.toHaveBeenCalled();

		await userEvent.click(retryButton(screen));

		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		expect(activationMocks.advanceProgress).toHaveBeenCalledOnce();
	});

	it("shows the error ID of a failed setup", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("activating", { failed: true }));
		activationMocks.fetchUsageStatus.mockResolvedValue({
			collections: [],
			deletedCollections: [],
			lastFailure: {
				code: "MEDIA_USAGE_ACTIVATION_ADVANCE_ERROR",
				occurredAt: "2026-08-16T09:10:00.000Z",
				errorId: "01JSETUPFAILURE",
				cause: null,
			},
		});
		const { screen } = await renderPage();

		await expect.element(screen.getByText("Setup couldn’t finish.")).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "Details", exact: true }));

		const dialog = screen.getByRole("dialog", { name: "Setup couldn’t finish" });
		await expect.element(dialog.getByText("MEDIA_USAGE_ACTIVATION_FAILED")).toBeVisible();
		await expect.element(dialog.getByText("01JSETUPFAILURE")).toBeVisible();
	});

	function failedPagesStatus() {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "needs_attention",
			readyCollections: 1,
			totalCollections: 2,
		});
	}

	const FAILED_ENTRY = {
		collectionSlug: "pages",
		contentId: "01JPAGE",
		state: "failed",
		attemptCount: 5,
		nextAttemptAt: "2026-08-16T09:20:00.000Z",
		lastAttemptedAt: "2026-08-16T09:10:00.000Z",
		lastErrorCode: "MEDIA_USAGE_RESOURCE_LIMIT",
		updatedAt: "2026-08-16T09:10:00.000Z",
	};

	it("copies a debug report with every status and the failed entries", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.spyOn(navigator, "clipboard", "get").mockReturnValue({
			writeText,
		} as unknown as Clipboard);
		manifestMock.mockResolvedValue({ ...MANIFEST, version: "1.9.0", commit: "abc1234" });
		failedPagesStatus();
		activationMocks.fetchUsageStatus.mockImplementation(async () => ({
			...usageStatus(lastProgress()),
			lastFailure: {
				code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
				occurredAt: "2026-08-16T09:10:00.000Z",
				errorId: "01JSTEPFAILURE",
				cause: "D1_ERROR",
			},
		}));
		activationMocks.fetchFailedWork.mockResolvedValue({ items: [FAILED_ENTRY], truncated: true });
		const { screen } = await renderPage();

		await expect.element(screen.getByText("Pages couldn’t finish indexing.")).toBeVisible();
		await copyDebugReport(screen);

		await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
		const report = JSON.parse(writeText.mock.calls[0]![0] as string);
		expect(report).toMatchObject({
			report: "emdash-media-usage",
			emdash: { version: "1.9.0", commit: "abc1234" },
			activation: { state: "active" },
			progress: { status: "needs_attention", readyCollections: 1, totalCollections: 2 },
			lastFailure: {
				code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
				errorId: "01JSTEPFAILURE",
				cause: "D1_ERROR",
			},
			collections: [
				expect.objectContaining({ slug: "posts", state: "ready" }),
				expect.objectContaining({
					slug: "pages",
					state: "failed",
					error: expect.objectContaining({ code: "MEDIA_USAGE_RESOURCE_LIMIT" }),
				}),
			],
			failedEntries: { pages: { items: [FAILED_ENTRY], truncated: true } },
		});
		expect(activationMocks.fetchFailedWork).toHaveBeenCalledOnce();
		expect(activationMocks.fetchFailedWork).toHaveBeenCalledWith("pages", 25);
	});

	it("hands the debug report to the clipboard during the click when the browser allows it", async () => {
		const write = vi.fn().mockResolvedValue(undefined);
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.spyOn(navigator, "clipboard", "get").mockReturnValue({
			write,
			writeText,
		} as unknown as Clipboard);
		failedPagesStatus();
		let finishFailedWork!: (value: unknown) => void;
		activationMocks.fetchFailedWork.mockImplementation(
			() => new Promise((resolve) => (finishFailedWork = resolve)),
		);
		const { screen } = await renderPage();

		await expect.element(screen.getByText("Pages couldn’t finish indexing.")).toBeVisible();
		await copyDebugReport(screen);

		expect(write).toHaveBeenCalledOnce();
		finishFailedWork({ items: [FAILED_ENTRY], truncated: false });
		const [item] = write.mock.calls[0]![0] as ClipboardItem[];
		const text = await (await item!.getType("text/plain")).text();
		expect(JSON.parse(text)).toMatchObject({
			failedEntries: { pages: { items: [FAILED_ENTRY], truncated: false } },
		});
		expect(writeText).not.toHaveBeenCalled();
	});

	it("says the debug report couldn’t be copied when the clipboard is unavailable", async () => {
		vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined as unknown as Clipboard);
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		const { screen } = await renderPage();

		await copyDebugReport(screen);

		await expect.element(screen.getByText("Couldn’t copy")).toBeVisible();
	});

	it("refreshes the status every second while a collection is indexing", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "indexing",
			readyCollections: 1,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockImplementation(() => new Promise(() => {}));
		const { screen } = await renderPage();
		await expect
			.element(screen.getByRole("heading", { name: "Indexing", exact: true }))
			.toBeVisible();
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await vi.advanceTimersByTimeAsync(3_000);

		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBeGreaterThanOrEqual(3);
	});

	it("stops refreshing once everything is up to date", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		const { screen } = await renderPage();
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		await vi.waitFor(() => expect(activationMocks.fetchUsageStatus).toHaveBeenCalled());
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await vi.advanceTimersByTimeAsync(30_000);

		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBe(0);
	});

	it("stops refreshing while a failed collection waits for an admin", async () => {
		vi.useFakeTimers();
		failedPagesStatus();
		const { screen } = await renderPage();
		await expect.element(screen.getByText("Pages couldn’t finish indexing.")).toBeVisible();
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await vi.advanceTimersByTimeAsync(30_000);

		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBe(0);
	});

	it("stops refreshing after a step request fails", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "indexing",
			readyCollections: 1,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockRejectedValue(new Error("Worker exceeded CPU"));
		const { screen } = await renderPage();
		await expect.element(screen.getByRole("heading", { name: "Needs attention" })).toBeVisible();
		await vi.advanceTimersByTimeAsync(2_000);
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await vi.advanceTimersByTimeAsync(30_000);

		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBe(0);
	});

	it("stops refreshing while the server asks the page to wait", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "indexing",
			readyCollections: 1,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockResolvedValue({
			activation: status("active"),
			progress: { status: "indexing", readyCollections: 1, totalCollections: 2 },
			nextRequestInMs: 30_000,
		});
		const { screen } = await renderPage();
		await expect
			.element(screen.getByRole("heading", { name: "Indexing", exact: true }))
			.toBeVisible();
		await vi.advanceTimersByTimeAsync(2_000);
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await vi.advanceTimersByTimeAsync(25_000);

		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBe(0);
	});

	it("backs off while the status can’t be read", async () => {
		vi.useFakeTimers();
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "indexing",
			readyCollections: 1,
			totalCollections: 2,
		});
		activationMocks.advanceProgress.mockImplementation(() => new Promise(() => {}));
		activationMocks.fetchUsageStatus.mockRejectedValue(new Error("status unavailable"));
		await renderPage();
		await vi.waitFor(() => expect(activationMocks.fetchUsageStatus).toHaveBeenCalled());
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await vi.advanceTimersByTimeAsync(9_000);
		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBe(0);

		await vi.advanceTimersByTimeAsync(2_000);
		expect(activationMocks.fetchUsageStatus.mock.calls.length - before).toBe(1);
	});

	it("refreshes the status on demand once it has stopped refreshing", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		const { screen } = await renderPage();
		await expect.element(screen.getByRole("heading", { name: "Up to date" })).toBeVisible();
		await vi.waitFor(() => expect(activationMocks.fetchUsageStatus).toHaveBeenCalled());
		const before = activationMocks.fetchUsageStatus.mock.calls.length;

		await userEvent.click(screen.getByRole("button", { name: "More tracking actions" }));
		await userEvent.click(screen.getByRole("menuitem", { name: "Refresh" }));

		await vi.waitFor(() =>
			expect(activationMocks.fetchUsageStatus.mock.calls.length).toBeGreaterThan(before),
		);
	});

	it("keeps tracking on once it is active", async () => {
		activationMocks.fetchStatus.mockResolvedValue(status("active"));
		activationMocks.fetchProgress.mockResolvedValue({
			status: "ready",
			readyCollections: 2,
			totalCollections: 2,
		});
		const { screen } = await renderPage();

		const tracking = screen.getByRole("switch", { name: "Tracking" });
		await expect.element(tracking).toBeChecked();
		await expect.element(tracking).toBeDisabled();
	});
});
