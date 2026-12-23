/**
 * Drives every function exported from the admin API client modules, plus the path helpers
 * outside them, with an identifier containing reserved characters. Wherever the identifier
 * reaches a request or a returned URL it must occupy exactly one path segment (or one query
 * value) that decodes back to it, and no function may fail before making its request unless
 * it is listed as rejecting the probe.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { isApiPath } from "../../../src/api-path.js";
import { localMediaFileUrl } from "../../../src/lib/media-utils.js";
import { editorExtensionUrl } from "../../../src/lib/sandboxed-editor-extensions.js";

const modules = import.meta.glob<Record<string, unknown>>("../../../src/lib/api/*.ts", {
	eager: true,
});

const ID = "seg/ment?q=1#h%25 ü";
const MARKER = "seg";
const CALL_TIMEOUT_MS = 250;
/** A call that has made no request by `CALL_TIMEOUT_MS` may still be validating on a busy runner. */
const IDLE_CALL_TIMEOUT_MS = 3000;
const PENDING = Symbol("pending");

/** Exports that are not client calls: the encoder itself, and the pass-through public fetch. */
const NOT_CLIENT_CALLS = new Set([
	"apiFetch",
	"apiPath",
	"pathSegments",
	"publicApiFetch",
	"withQuery",
]);

/** Functions whose route ends in a catch-all, mapped to the path text that precedes the tail. */
const MULTI_SEGMENT_TAILS = new Map([
	["fetchTransferExportFile", "/files/"],
	["uploadTransferImportFile", "/files/"],
	["localMediaFileUrl", "/media/file/"],
]);

/**
 * Functions that refuse the probe before making any request, with every argument shape tried.
 * These call the external package registry, whose client validates DIDs, handles and limits
 * first, so the identifier never reaches a path.
 */
const REJECTS_PROBE = new Set([
	"getLatestRegistryRelease",
	"getRegistryPackage",
	"getRegistryPackageStatus",
	"listRegistryReleases",
	"resolveRegistryPackage",
	"resolveRegistryPackageStatus",
	"searchRegistryPackages",
]);

/**
 * Exported helpers that build no request and no API URL: query keys, response parsing,
 * policy checks and the like. Only the path check applies to them.
 */
const HELPERS = new Set([
	"calendarEntryKey",
	"calendarQueryOptions",
	"canonicalCapabilitiesForDriftCheck",
	"createImageThumbnail",
	"currentUserQueryOptions",
	"describeCapability",
	"effectiveRegistryLabelerPolicy",
	"entryLockRefusal",
	"extractMediaArtifacts",
	"extractSbom",
	"getDraftStatus",
	"getImageDimensions",
	"getVideoDimensions",
	"hostEnvFromManifest",
	"isConnectionError",
	"isListConflict",
	"isTerminalRequestError",
	"normalizeMediaSearch",
	"onForbiddenResponse",
	"parseApiResponse",
	"pendingLayout",
	"presentSections",
	"refetchCurrentUserOnForbidden",
	"registryQueryPolicyKey",
	"registryVerificationErrorMessage",
	"releaseExemptFromMinimumAge",
	"releasePassesPolicy",
	"sbomDownloadHref",
	"stepSaveQueue",
	"throwResponseError",
	"withLocale",
]);

type ClientFunction = (...args: unknown[]) => unknown;

/** An object whose every property reads as the identifier, for parameters that take one. */
const identifierRecord: unknown = new Proxy(
	{},
	{
		get(_target, key) {
			if (key === Symbol.toPrimitive || key === "toString") return () => ID;
			if (typeof key === "symbol" || key === "then" || key === "toJSON") return undefined;
			return ID;
		},
	},
);

function requestUrl(input: unknown): string {
	return input instanceof Request ? input.url : String(input);
}

function clientFunctions(): [string, ClientFunction][] {
	const functions = new Map<string, ClientFunction>();
	for (const exports of Object.values(modules)) {
		for (const [name, value] of Object.entries(exports)) {
			if (typeof value !== "function") continue;
			if (NOT_CLIENT_CALLS.has(name) || name.startsWith("use") || /^[A-Z]/.test(name)) continue;
			functions.set(name, value as ClientFunction);
		}
	}
	functions.set("localMediaFileUrl", localMediaFileUrl as ClientFunction);
	functions.set("editorExtensionUrl", editorExtensionUrl as ClientFunction);
	return [...functions].toSorted(([a], [b]) => a.localeCompare(b));
}

/**
 * Argument lists to try: every parameter an identifier, every parameter a record, a record
 * followed by identifiers (for an entry object followed by IDs), and the first parameter
 * alone as either (so optional callbacks and options stay undefined).
 */
function argumentLists(fn: ClientFunction): unknown[][] {
	const arity = Math.max(fn.length, 1);
	const identifiers = Array.from<unknown>({ length: arity }).fill(ID);
	const records = identifiers.map(() => identifierRecord);
	return [
		identifiers,
		records,
		[identifierRecord, ...identifiers.slice(1)],
		[ID],
		[identifierRecord],
	];
}

interface Outcome {
	urls: string[];
	/** Errors thrown with no request made and no URL returned, one per argument list. */
	earlyErrors: string[];
	argumentLists: number;
}

function problems(fn: string, url: string): string[] {
	const parsed = new URL(url, "https://admin.test");
	const found: string[] = [];
	let pathname = parsed.pathname;
	const tailStart = MULTI_SEGMENT_TAILS.get(fn);
	if (tailStart) {
		const index = pathname.lastIndexOf(tailStart);
		const tail = pathname.slice(index + tailStart.length);
		const decodedTail = tail.split("/").map(decodeURIComponent).join("/");
		if (index === -1 || decodedTail !== ID) {
			found.push(`catch-all tail ${JSON.stringify(tail)} does not decode to the identifier`);
		}
		pathname = pathname.slice(0, index);
	}
	for (const segment of pathname.split("/")) {
		const decoded = decodeURIComponent(segment);
		if (decoded.includes(MARKER) && decoded !== ID) {
			found.push(`segment ${JSON.stringify(segment)} holds part of the identifier`);
		}
	}
	for (const [key, value] of parsed.searchParams) {
		if (key.includes(MARKER)) found.push(`query key ${JSON.stringify(key)}`);
		if (value.includes(MARKER) && !value.includes(ID)) {
			found.push(`query value ${JSON.stringify(value)} holds part of the identifier`);
		}
	}
	if (parsed.hash) found.push(`fragment ${JSON.stringify(parsed.hash)}`);
	return found;
}

const FUNCTIONS = clientFunctions();
const outcomes = new Map<string, Outcome>();

describe("admin API client paths", () => {
	beforeAll(async () => {
		const requests: string[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			requests.push(requestUrl(input));
			return Response.json(
				{ success: false, error: { code: "STUB", message: "stub" } },
				{ status: 418 },
			);
		});

		for (const [name, fn] of FUNCTIONS) {
			const outcome: Outcome = { urls: [], earlyErrors: [], argumentLists: 0 };
			for (const args of argumentLists(fn)) {
				outcome.argumentLists++;
				const before = requests.length;
				let returned: unknown;
				let error: unknown;
				const call = Promise.resolve().then(() => fn(...args));
				const settled = (ms: number) =>
					Promise.race([call, new Promise((resolve) => setTimeout(resolve, ms, PENDING))]);
				try {
					// oxlint-disable-next-line no-await-in-loop -- requests are attributed to one call at a time
					returned = await settled(CALL_TIMEOUT_MS);
					if (returned === PENDING && requests.length === before) {
						// oxlint-disable-next-line no-await-in-loop -- requests are attributed to one call at a time
						returned = await settled(IDLE_CALL_TIMEOUT_MS);
					}
				} catch (caught) {
					error = caught;
				}
				const made = requests.slice(before);
				outcome.urls.push(...made);
				const text = typeof returned === "string" || isApiPath(returned) ? String(returned) : "";
				if (text.includes("/_emdash/api/")) outcome.urls.push(text);
				if (error !== undefined && made.length === 0 && !text) {
					outcome.earlyErrors.push(error instanceof Error ? error.message : JSON.stringify(error));
				}
			}
			outcomes.set(name, outcome);
		}
	}, 120_000);

	afterAll(() => {
		vi.restoreAllMocks();
	});

	it.each(FUNCTIONS.map(([name]) => name))("%s", (name) => {
		const outcome = outcomes.get(name)!;
		const failures = outcome.urls.flatMap((url) =>
			problems(name, url).map((problem) => `${url} (${problem})`),
		);
		expect(failures).toEqual([]);
		if (HELPERS.has(name)) return;

		const rejectedEveryShape = outcome.earlyErrors.length === outcome.argumentLists;
		expect(rejectedEveryShape ? outcome.earlyErrors : [], "fails before its request").toEqual(
			REJECTS_PROBE.has(name) ? outcome.earlyErrors : [],
		);
		if (!REJECTS_PROBE.has(name)) {
			expect(outcome.urls.length, "makes a request or returns an API URL").toBeGreaterThan(0);
		}
	});

	it("puts the identifier in a path in most client functions", () => {
		const encodedInPath = [...outcomes].filter(([, { urls }]) =>
			urls.some((url) => new URL(url, "https://admin.test").pathname.includes("seg%2Fment")),
		);
		expect(encodedInPath.length).toBeGreaterThan(100);
	});
});
