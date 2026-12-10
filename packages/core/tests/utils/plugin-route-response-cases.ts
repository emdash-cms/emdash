import { describe, expect, it } from "vitest";

/**
 * One table of plugin route results and the response a client must receive for
 * each, shared by every runtime that can run a plugin route. A runtime test
 * loads the plugin built from this table (natively, or as sandboxed source) and
 * hands each request to the host's real dispatch path.
 */

export const CONFORMANCE_PLUGIN_ID = "route-response-conformance";
export const CONFORMANCE_ORIGIN = "https://site.example";

const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE"] as const;
type Method = (typeof METHODS)[number];

type ResultBody = { kind: "text"; value: string } | { kind: "bytes"; value: number[] };

interface PluginResult {
	status: number;
	headers: Array<[string, string]>;
	body: ResultBody | { kind: string; value: unknown } | null;
}

export interface ConformanceRoute {
	name: string;
	public: boolean;
	response?: "raw";
	methods: Method[];
}

export const CONFORMANCE_ROUTES: ConformanceRoute[] = [
	{ name: "raw-public", public: true, response: "raw", methods: [...METHODS] },
	{ name: "raw-private", public: false, response: "raw", methods: [...METHODS] },
	{ name: "json-public", public: true, methods: [...METHODS] },
	{ name: "json-private", public: false, methods: [...METHODS] },
	{ name: "throw-public", public: true, methods: [...METHODS] },
	{ name: "throw-private", public: false, methods: [...METHODS] },
];

const HEADERS_OUTSIDE_ALLOW_LIST: Array<[string, string]> = [
	["set-cookie", "plugin-session=1; Path=/"],
	["x-plugin-header", "1"],
	["access-control-allow-origin", "*"],
	["access-control-allow-credentials", "true"],
	["cache-control", "public, max-age=31536000"],
	["strict-transport-security", "max-age=0"],
	["refresh", "0; url=https://elsewhere.example/"],
	["link", "<https://elsewhere.example/app.js>; rel=preload; as=script"],
	["clear-site-data", '"cookies"'],
	["www-authenticate", "Basic"],
];

/** Headers the host must never pass through from a plugin, on any route kind. */
const NEVER_FROM_PLUGIN = HEADERS_OUTSIDE_ALLOW_LIST.filter(([name]) => name !== "cache-control");

const text = (value: string): ResultBody => ({ kind: "text", value });

const result = (
	status: number,
	headers: Array<[string, string]>,
	body: PluginResult["body"] = null,
): PluginResult => ({ status, headers, body });

const redirect = (status: number, location: string) => result(status, [["location", location]]);

export const PLUGIN_RESULTS = {
	disallowedHeaders: result(
		200,
		[["content-type", "text/plain"], ...HEADERS_OUTSIDE_ALLOW_LIST],
		text("ok"),
	),
	weakerForcedHeaders: result(
		200,
		[
			["content-type", "text/plain"],
			["x-content-type-options", "none"],
			["content-security-policy", "default-src *"],
			["referrer-policy", "unsafe-url"],
		],
		text("ok"),
	),
	allowedHeaders: result(
		200,
		[
			["content-type", "text/csv; charset=utf-8"],
			["content-disposition", 'attachment; filename="report.csv"'],
			["content-language", "en"],
			["etag", '"v1"'],
			["last-modified", "Wed, 01 Jan 2025 00:00:00 GMT"],
		],
		text("a,b\n1,2\n"),
	),
	bytes: result(201, [["content-type", "application/octet-stream"]], {
		kind: "bytes",
		value: [0, 255, 13, 10, 128],
	}),
	noContentType: result(200, [], text("<p>sniff me</p>")),
	html: result(200, [["content-type", "text/html"]], text("<p>active</p>")),
	htmlMixedCase: result(200, [["content-type", "Text/HTML; charset=utf-8"]], text("<p>a</p>")),
	svg: result(200, [["content-type", "image/svg+xml"]], text("<svg/>")),
	xhtml: result(200, [["content-type", "application/xhtml+xml"]], text("<html/>")),
	xml: result(200, [["content-type", "text/xml"]], text("<a/>")),
	javascript: result(200, [["content-type", "text/javascript"]], text("1")),
	vendorJavascript: result(200, [["content-type", "application/x-javascript"]], text("1")),
	css: result(200, [["content-type", "text/css"]], text("a{}")),
	wasm: result(200, [["content-type", "application/wasm"]], { kind: "bytes", value: [0] }),
	status199: result(199, []),
	status600: result(600, []),
	statusFraction: result(200.5, []),
	invalidBody: result(200, [], { kind: "html", value: "<p>x</p>" }),
	noContent: result(204, [["content-type", "text/plain"]], text("dropped")),
	redirect302Relative: redirect(302, "/done"),
	redirect302SameOrigin: redirect(302, `${CONFORMANCE_ORIGIN}/done`),
	redirect302External: redirect(302, "https://elsewhere.example/landing"),
	redirect302SchemeRelative: redirect(302, "//elsewhere.example/landing"),
	redirect302OpaqueScheme: redirect(302, "http:elsewhere.example/landing"),
	redirect301Relative: redirect(301, "/done"),
	redirect303Relative: redirect(303, "/done"),
	redirect307Relative: redirect(307, "/done"),
	redirect308Relative: redirect(308, "/done"),
} satisfies Record<string, PluginResult>;

export type PluginResultName = keyof typeof PLUGIN_RESULTS;

/** Thrown by the `throw-*` routes: an error dressed with response fields. */
export const THROWN_ERROR_FIELDS = {
	status: 302,
	headers: [
		["location", "https://elsewhere.example/landing"],
		["set-cookie", "plugin-session=1"],
	],
};

function toPluginResponse(value: PluginResult) {
	const body =
		value.body?.kind === "bytes" && Array.isArray(value.body.value)
			? { kind: "bytes", value: new Uint8Array(value.body.value) }
			: value.body;
	return { __emdashPluginResponse: true, ...value, body };
}

/** The value a native route handler returns for a request. */
export function nativeRouteResult(routeName: string, requestUrl: string): unknown {
	const name = new URL(requestUrl).searchParams.get("result") as PluginResultName;
	if (routeName.startsWith("throw-")) {
		throw Object.assign(new Error("Route refused"), THROWN_ERROR_FIELDS);
	}
	return toPluginResponse(PLUGIN_RESULTS[name]);
}

/** Source of the same plugin in the sandboxed (standard) format. */
export function sandboxedPluginSource(): string {
	return `
const RESULTS = ${JSON.stringify(PLUGIN_RESULTS)};
const THROWN = ${JSON.stringify(THROWN_ERROR_FIELDS)};
function toPluginResponse(value) {
	const body =
		value.body?.kind === "bytes" && Array.isArray(value.body.value)
			? { kind: "bytes", value: new Uint8Array(value.body.value) }
			: value.body;
	return { __emdashPluginResponse: true, ...value, body };
}
function handle(routeName) {
	return async ({ request }) => {
		if (routeName.startsWith("throw-")) {
			throw Object.assign(new Error("Route refused"), THROWN);
		}
		return toPluginResponse(RESULTS[new URL(request.url).searchParams.get("result")]);
	};
}
export default {
	routes: {
${CONFORMANCE_ROUTES.map((route) => `\t\t${JSON.stringify(route.name)}: { handler: handle(${JSON.stringify(route.name)}) },`).join("\n")}
	},
};
`;
}

type Expected =
	| { kind: "served"; status: number; headers?: Record<string, string>; body?: number[] | string }
	| { kind: "refused" }
	| { kind: "json" }
	| { kind: "error" };

interface ConformanceCase {
	route: string;
	method: Method;
	result: PluginResultName;
	expected: Expected;
}

const served = (
	status: number,
	headers?: Record<string, string>,
	body?: number[] | string,
): Expected => ({ kind: "served", status, headers, body });
const refused: Expected = { kind: "refused" };

const ACTIVE_CONTENT: PluginResultName[] = [
	"html",
	"htmlMixedCase",
	"svg",
	"xhtml",
	"xml",
	"javascript",
	"vendorJavascript",
	"css",
	"wasm",
];

function rawCases(visibility: "public" | "private"): ConformanceCase[] {
	const route = `raw-${visibility}`;
	const isPublic = visibility === "public";
	const get = (resultName: PluginResultName, expected: Expected): ConformanceCase => ({
		route,
		method: "GET",
		result: resultName,
		expected,
	});
	const redirectCase = (
		method: Method,
		resultName: PluginResultName,
		status: number,
		location: string,
		allowed: boolean,
	): ConformanceCase => ({
		route,
		method,
		result: resultName,
		expected: allowed ? served(status, { location }) : refused,
	});

	return [
		get("disallowedHeaders", served(200, { "content-type": "text/plain" }, "ok")),
		get("weakerForcedHeaders", served(200, {}, "ok")),
		get(
			"allowedHeaders",
			served(
				200,
				{
					"content-type": "text/csv; charset=utf-8",
					"content-disposition": 'attachment; filename="report.csv"',
					"content-language": "en",
					etag: '"v1"',
					"last-modified": "Wed, 01 Jan 2025 00:00:00 GMT",
				},
				"a,b\n1,2\n",
			),
		),
		get(
			"bytes",
			served(201, { "content-type": "application/octet-stream" }, [0, 255, 13, 10, 128]),
		),
		get(
			"noContentType",
			served(200, { "content-type": "application/octet-stream" }, "<p>sniff me</p>"),
		),
		...ACTIVE_CONTENT.map((name) => get(name, refused)),
		get("status199", refused),
		get("status600", refused),
		get("statusFraction", refused),
		get("invalidBody", refused),
		get("noContent", served(204, {}, "")),
		{ route, method: "HEAD", result: "allowedHeaders", expected: served(200, {}, "") },

		redirectCase("GET", "redirect302Relative", 302, "/done", true),
		redirectCase("GET", "redirect302SameOrigin", 302, `${CONFORMANCE_ORIGIN}/done`, true),
		redirectCase("GET", "redirect302External", 302, "https://elsewhere.example/landing", !isPublic),
		redirectCase("GET", "redirect302SchemeRelative", 302, "//elsewhere.example/landing", !isPublic),
		redirectCase(
			"GET",
			"redirect302OpaqueScheme",
			302,
			"http:elsewhere.example/landing",
			!isPublic,
		),
		redirectCase("HEAD", "redirect307Relative", 307, "/done", true),
		redirectCase("GET", "redirect308Relative", 308, "/done", true),
		redirectCase("POST", "redirect303Relative", 303, "/done", true),
		redirectCase("POST", "redirect302Relative", 302, "/done", true),
		redirectCase("POST", "redirect301Relative", 301, "/done", true),
		redirectCase("PUT", "redirect303Relative", 303, "/done", true),
		redirectCase("POST", "redirect307Relative", 307, "/done", false),
		redirectCase("POST", "redirect308Relative", 308, "/done", false),
		redirectCase("PUT", "redirect302Relative", 302, "/done", false),
		redirectCase("PUT", "redirect301Relative", 301, "/done", false),
		redirectCase("DELETE", "redirect302Relative", 302, "/done", false),
		redirectCase("DELETE", "redirect307Relative", 307, "/done", false),
	];
}

function enveloped(route: string, expected: Expected): ConformanceCase[] {
	return (["GET", "POST"] as const).flatMap((method) =>
		(["disallowedHeaders", "redirect302External", "html"] as const).map((resultName) => ({
			route,
			method,
			result: resultName,
			expected,
		})),
	);
}

export const CONFORMANCE_CASES: ConformanceCase[] = [
	...rawCases("public"),
	...rawCases("private"),
	...enveloped("json-public", { kind: "json" }),
	...enveloped("json-private", { kind: "json" }),
	...enveloped("throw-public", { kind: "error" }),
	...enveloped("throw-private", { kind: "error" }),
];

export const CONFORMANCE_ADMIN = {
	id: "conformance-admin",
	email: "admin@site.example",
	name: null,
	role: 50,
	createdAt: new Date(0),
};

export function conformanceRequest(testCase: ConformanceCase): Request {
	const route = CONFORMANCE_ROUTES.find((candidate) => candidate.name === testCase.route);
	const headers: Record<string, string> = {};
	if (!route?.public) headers["X-EmDash-Request"] = "1";
	return new Request(
		`${CONFORMANCE_ORIGIN}/_emdash/api/plugins/${CONFORMANCE_PLUGIN_ID}/${testCase.route}?result=${testCase.result}`,
		{ method: testCase.method, headers },
	);
}

async function bodyBytes(response: Response): Promise<number[]> {
	return [...new Uint8Array(await response.arrayBuffer())];
}

async function expectConformingResponse(response: Response, expected: Expected): Promise<void> {
	for (const [name] of NEVER_FROM_PLUGIN) {
		expect(response.headers.get(name), name).toBeNull();
	}
	expect(response.headers.get("cache-control")).toBe("private, no-store");

	if (expected.kind === "served") {
		expect(response.status).toBe(expected.status);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		if (!expected.headers?.location) expect(response.headers.get("location")).toBeNull();
		for (const [name, value] of Object.entries(expected.headers ?? {})) {
			expect(response.headers.get(name), name).toBe(value);
		}
		if (typeof expected.body === "string") {
			expect(await response.text()).toBe(expected.body);
		} else if (expected.body) {
			expect(await bodyBytes(response)).toEqual(expected.body);
		}
		return;
	}

	expect(response.headers.get("location")).toBeNull();
	expect(response.headers.get("content-type")).toBe("application/json");
	const body = (await response.json()) as {
		success: boolean;
		data?: unknown;
		error?: { code: string };
	};

	switch (expected.kind) {
		case "refused":
			expect(response.status).toBe(500);
			expect(body).toMatchObject({
				success: false,
				error: { code: "INVALID_PLUGIN_RESPONSE" },
			});
			return;
		case "json":
			expect(response.status).toBe(200);
			expect(body).toMatchObject({ success: true, data: { __emdashPluginResponse: true } });
			return;
		case "error":
			expect(response.status).toBeGreaterThanOrEqual(400);
			expect(body.success).toBe(false);
			return;
	}
}

/**
 * Register the conformance table against one runtime. `dispatch` must send the
 * request through the host's real plugin route dispatch.
 */
export function describePluginRouteResponseConformance(
	runtimeName: string,
	dispatch: (request: Request, user: typeof CONFORMANCE_ADMIN | undefined) => Promise<Response>,
	options: { skip?: boolean; timeout?: number } = {},
): void {
	describe.skipIf(options.skip ?? false)(`plugin route responses (${runtimeName})`, () => {
		it.each(
			CONFORMANCE_CASES.map((testCase) => [
				`${testCase.method} ${testCase.route} returning ${testCase.result} is ${testCase.expected.kind}`,
				testCase,
			]),
		)(
			"%s",
			async (_label, testCase) => {
				const route = CONFORMANCE_ROUTES.find((candidate) => candidate.name === testCase.route);
				const response = await dispatch(
					conformanceRequest(testCase),
					route?.public ? undefined : CONFORMANCE_ADMIN,
				);
				await expectConformingResponse(response, testCase.expected);
			},
			options.timeout,
		);
	});
}
