import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleOAuthClientCreate } from "../../../src/api/handlers/oauth-clients.js";
import { GET as getApproveGuard } from "../../../src/astro/routes/api/oauth/authorize-guard.js";
import {
	GET as getAuthorizationConsent,
	POST as postAuthorizationConsent,
} from "../../../src/astro/routes/api/oauth/authorize.js";
import { VALID_SCOPES } from "../../../src/auth/api-tokens.js";
import type { Database } from "../../../src/database/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const REDIRECT_URI = "http://127.0.0.1:8080/callback";

describe("OAuth authorization consent", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();

		await db
			.insertInto("users")
			.values({
				id: "user-1",
				email: "test@example.com",
				name: "Test User",
				role: 50,
				email_verified: 1,
			})
			.execute();

		await handleOAuthClientCreate(db, {
			id: "test-client",
			name: "Test Client",
			redirectUris: [REDIRECT_URI],
		});
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("renders every requested scope as a checked choice with accurate grant copy", async () => {
		const { response } = await renderConsent([
			"content:read",
			"content:write",
			"schema:write",
			"mcp:tools:calendar",
		]);

		expect(response.status).toBe(200);
		const html = await response.text();
		expect(html).toContain('<input type="checkbox" name="scope" value="content:read" checked>');
		expect(html).toContain('<input type="checkbox" name="scope" value="schema:write" checked>');
		expect(html).toContain(
			'<input type="checkbox" name="scope" value="mcp:tools:calendar" checked>',
		);
		expect(html).toContain("Create, edit, and delete content; manage menus and taxonomies");
		expect(html).not.toContain('<input type="hidden" name="scope"');
		const form = html.slice(html.indexOf("<form"), html.indexOf("</form>"));
		expect(form).toContain('<input type="checkbox" name="scope" value="content:read"');
	});

	it("forbids framing the consent form, including by the site's own pages", async () => {
		const { response } = await renderConsent(["admin"]);

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
		expect(response.headers.get("X-Frame-Options")).toBe("DENY");
	});

	it("leaves Approve unusable and Deny usable when the page's script does not run", async () => {
		const { response } = await renderConsent(["admin"]);
		const html = await response.text();

		expect(html).toMatch(/<button[^>]*value="approve"[^>]*\sdisabled[\s>]/);
		expect(html).not.toMatch(/<button[^>]*value="deny"[^>]*\sdisabled[\s>]/);
	});

	it("tells the user Approve needs the page's script, until the script runs", async () => {
		const { response } = await renderConsent(["admin"]);

		expect(await response.text()).toContain(
			'<p id="approve-help" class="help">Approve is available once this page\'s script runs.</p>',
		);
	});

	it("loads its script from the site, which a site-wide script-src 'self' also allows", async () => {
		const { response } = await renderConsent(["admin"]);
		const html = await response.text();

		expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
		expect(html).not.toMatch(/<script>/);
		const src = html.match(/<script src="([^"]+)"><\/script>/)?.[1];
		const guardUrl = new URL(src!, "http://localhost:4321/_emdash/oauth/authorize");
		expect(guardUrl.pathname).toBe("/_emdash/oauth/authorize-guard");

		const guard = await getApproveGuard({} as Parameters<typeof getApproveGuard>[0]);
		const script = await guard.text();
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
		expect(guardUrl.searchParams.get("v")).toBe(Buffer.from(digest).toString("hex"));
		expect(guard.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
		expect(guard.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(guard.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
	});

	describe("Approve guard", () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		// The guard is run here against the few DOM members it uses. `shown` is
		// whether the page is in front of the user.
		async function loadConsentPage(shown: boolean) {
			const { response } = await renderConsent(["admin"]);
			const html = await response.text();
			const guard = await getApproveGuard({} as Parameters<typeof getApproveGuard>[0]);
			const script = await guard.text();

			const attributes = new Map<string, string>();
			const approve = Object.assign(new EventTarget(), {
				disabled: /<button[^>]*value="approve"[^>]*\sdisabled[\s>]/.test(html),
				setAttribute: (name: string, value: string) => void attributes.set(name, value),
				removeAttribute: (name: string) => void attributes.delete(name),
			});
			const help = { removed: false, remove: () => void (help.removed = true) };
			const page = { visible: shown, focused: shown };
			const elements: Record<string, unknown> = {
				"button.approve": approve,
				"#approve-help": help,
			};
			const document = Object.assign(new EventTarget(), {
				querySelector: (selector: string) => elements[selector] ?? null,
				hasFocus: () => page.focused,
			});
			Object.defineProperty(document, "visibilityState", {
				get: () => (page.visible ? "visible" : "hidden"),
			});
			const window = new EventTarget();

			vi.useFakeTimers();
			// eslint-disable-next-line no-implied-eval -- runs the page's own script against the stand-ins above
			new Function("document", "window", script)(document, window);

			return {
				/** Whether a click on Approve submits the form. */
				approveSubmits: () =>
					!approve.disabled && approve.dispatchEvent(new Event("click", { cancelable: true })),
				looksDisabled: () => approve.disabled || attributes.get("aria-disabled") === "true",
				helpShown: () => !help.removed,
				press: (type = "pointerdown") => document.dispatchEvent(new Event(type)),
				uncover: () => {
					page.visible = true;
					document.dispatchEvent(new Event("visibilitychange"));
					page.focused = true;
					window.dispatchEvent(new Event("focus"));
				},
				cover: () => {
					page.focused = false;
					window.dispatchEvent(new Event("blur"));
				},
			};
		}

		it("ignores Approve until the page has been in front of the user for a second", async () => {
			const page = await loadConsentPage(true);
			expect(page.looksDisabled()).toBe(true);
			expect(page.helpShown()).toBe(false);

			vi.advanceTimersByTime(900);
			expect(page.approveSubmits()).toBe(false);

			vi.advanceTimersByTime(100);
			expect(page.looksDisabled()).toBe(false);
			expect(page.approveSubmits()).toBe(true);
		});

		it("does not count time spent behind another tab or window", async () => {
			const page = await loadConsentPage(false);
			vi.advanceTimersByTime(60_000);
			expect(page.approveSubmits()).toBe(false);

			// The second press of a double-click whose first press uncovered the page.
			page.uncover();
			vi.advanceTimersByTime(150);
			page.press();
			expect(page.approveSubmits()).toBe(false);

			vi.advanceTimersByTime(1000);
			expect(page.approveSubmits()).toBe(true);

			page.cover();
			expect(page.looksDisabled()).toBe(true);
			expect(page.approveSubmits()).toBe(false);
		});

		it("starts the wait again on every press, so repeated clicking never approves", async () => {
			const page = await loadConsentPage(true);
			for (let press = 0; press < 20; press++) {
				vi.advanceTimersByTime(900);
				page.press(press % 2 ? "keydown" : "pointerdown");
				expect(page.approveSubmits()).toBe(false);
			}

			vi.advanceTimersByTime(1000);
			expect(page.approveSubmits()).toBe(true);
		});
	});

	it("labels every built-in scope instead of showing its raw identifier", async () => {
		const { response } = await renderConsent([...VALID_SCOPES]);
		const html = await response.text();

		for (const scope of VALID_SCOPES) {
			expect(html).toContain(`value="${scope}" checked>`);
			expect(html).not.toContain(`<span>${scope}</span>`);
		}
	});

	it("grants transfer scopes only when the user consents to them", async () => {
		const consent = await renderConsent(["admin", "transfer:export", "transfer:execute"]);
		const response = await submitConsent(consent, ["admin", "transfer:export"]);

		expect(response.status).toBe(302);
		const authorizationCode = await db
			.selectFrom("_emdash_authorization_codes")
			.select("scopes")
			.executeTakeFirstOrThrow();
		expect(JSON.parse(authorizationCode.scopes)).toEqual(["admin", "transfer:export"]);
	});

	it("grants only selected scopes from the original request", async () => {
		const consent = await renderConsent(["content:read", "schema:write"]);
		const response = await submitConsent(consent, ["admin", "content:read"]);

		expect(response.status).toBe(302);
		expect(new URL(response.headers.get("Location")!).searchParams.get("code")).toBeTruthy();

		const authorizationCode = await db
			.selectFrom("_emdash_authorization_codes")
			.select("scopes")
			.executeTakeFirstOrThrow();
		expect(JSON.parse(authorizationCode.scopes)).toEqual(["content:read"]);
	});

	it("renders duplicate requests once so clearing a scope removes it", async () => {
		const consent = await renderConsent(["admin", "admin", "content:read"]);
		const html = await consent.response.clone().text();
		expect(html.match(/name="scope" value="admin"/g)).toHaveLength(1);

		const response = await submitConsent(consent, ["content:read"]);
		expect(response.status).toBe(302);

		const authorizationCode = await db
			.selectFrom("_emdash_authorization_codes")
			.select("scopes")
			.executeTakeFirstOrThrow();
		expect(JSON.parse(authorizationCode.scopes)).toEqual(["content:read"]);
	});

	it("preserves client and role scope clamps after selection", async () => {
		await db
			.updateTable("_emdash_oauth_clients")
			.set({ scopes: JSON.stringify(["content:read", "schema:write"]) })
			.where("id", "=", "test-client")
			.execute();

		const consent = await renderConsent(["content:read", "media:read", "schema:write"]);
		const response = await submitConsent(
			consent,
			["content:read", "media:read", "schema:write"],
			20,
		);

		expect(response.status).toBe(302);
		const authorizationCode = await db
			.selectFrom("_emdash_authorization_codes")
			.select("scopes")
			.executeTakeFirstOrThrow();
		expect(JSON.parse(authorizationCode.scopes)).toEqual(["content:read"]);
	});

	it("rejects approval when no requested scope is selected", async () => {
		const consent = await renderConsent(["content:read", "schema:write"]);
		const response = await submitConsent(consent, []);

		expect(response.status).toBe(302);
		const redirect = new URL(response.headers.get("Location")!);
		expect(redirect.searchParams.get("error")).toBe("invalid_scope");
		expect(redirect.searchParams.get("error_description")).toBe(
			"No selected permission can be granted",
		);

		const authorizationCodes = await db
			.selectFrom("_emdash_authorization_codes")
			.select("code_hash")
			.execute();
		expect(authorizationCodes).toHaveLength(0);
	});

	it("keeps the consent form sending its Origin under a no-referrer site policy", async () => {
		const { response } = await renderConsent(["content:read"]);

		expect(await response.text()).toContain('<meta name="referrer" content="same-origin">');
	});

	it("rejects an approval posted from a same-site origin", async () => {
		const consent = await renderConsent(["admin"]);
		const response = await submitConsent(consent, ["admin"], 50, {
			origin: "http://blog.localhost:4321",
		});

		expect(response.status).toBe(403);
		await expectNoAuthorizationCodes();
	});

	it("rejects a forged approval whose cookie matches its csrf_token field", async () => {
		// A sibling subdomain can plant an emdash_oauth_csrf cookie and post a
		// matching field without the consent page ever being rendered.
		const forged = {
			url: consentUrl(["admin"]),
			session: createSession(),
			csrfToken: "chosen-by-attacker",
		};
		const response = await submitConsent(forged, ["admin"], 50, {
			cookie: "emdash_oauth_csrf=chosen-by-attacker",
		});

		expect(response.status).toBe(403);
		await expectNoAuthorizationCodes();
	});

	it("rejects a csrf_token issued to another session", async () => {
		const attackerConsent = await renderConsent(["admin"]);
		const victimConsent = await renderConsent(["admin"]);
		const response = await submitConsent(
			{ ...victimConsent, csrfToken: attackerConsent.csrfToken },
			["admin"],
		);

		expect(response.status).toBe(403);
		await expectNoAuthorizationCodes();
	});

	it("keeps an earlier consent page valid after the session renders another", async () => {
		const first = await renderConsent(["content:read"]);
		await renderConsent(["media:read"], first.session);
		const response = await submitConsent(first, ["content:read"]);

		expect(response.status).toBe(302);
		expect(new URL(response.headers.get("Location")!).searchParams.get("code")).toBeTruthy();
	});

	it("rejects a consent form shown to another user of the same session", async () => {
		await insertUser("user-2");
		const shownToFirstUser = await renderConsent(["admin"]);
		const response = await submitConsent(shownToFirstUser, ["admin"], 50, { userId: "user-2" });

		expect(response.status).toBe(403);
		await expectNoAuthorizationCodes();
	});

	it("gives a new user of the session a fresh consent form", async () => {
		await insertUser("user-2");
		const first = await renderConsent(["admin"]);
		const second = await renderConsent(["admin"], first.session, "user-2");
		expect(second.csrfToken).not.toBe(first.csrfToken);

		const response = await submitConsent(second, ["admin"], 50, { userId: "user-2" });
		expect(response.status).toBe(302);
		expect(new URL(response.headers.get("Location")!).searchParams.get("code")).toBeTruthy();
		expect((await submitConsent(first, ["admin"])).status).toBe(403);
	});

	it.each([
		["missing", null],
		["null", "null"],
		["another port", "http://localhost:9999"],
		["another scheme", "https://localhost:4321"],
	])("rejects an approval whose Origin is %s", async (_case, origin) => {
		const consent = await renderConsent(["content:read"]);
		const response = await submitConsent(consent, ["content:read"], 50, { origin });

		expect(response.status).toBe(403);
		await expectNoAuthorizationCodes();
	});

	it("accepts an approval from the configured public origin", async () => {
		const consent = await renderConsent(["content:read"]);
		const response = await submitConsent(consent, ["content:read"], 50, {
			origin: "https://cms.example.com",
			siteUrl: "https://cms.example.com",
		});

		expect(response.status).toBe(302);
		expect(new URL(response.headers.get("Location")!).searchParams.get("code")).toBeTruthy();
	});

	async function insertUser(id: string): Promise<void> {
		await db
			.insertInto("users")
			.values({ id, email: `${id}@example.com`, name: id, role: 50, email_verified: 1 })
			.execute();
	}

	async function expectNoAuthorizationCodes(): Promise<void> {
		const authorizationCodes = await db
			.selectFrom("_emdash_authorization_codes")
			.select("code_hash")
			.execute();
		expect(authorizationCodes).toHaveLength(0);
	}

	type Session = Parameters<typeof getAuthorizationConsent>[0]["session"];

	/** An in-memory stand-in for one browser's Astro session. */
	function createSession(): Session {
		const data = new Map<string, unknown>();
		const session = {
			get: async (key: string) => data.get(key),
			set: (key: string, value: unknown) => void data.set(key, value),
		};
		return session as unknown as Session;
	}

	it("returns mutable no-store redirect responses for login, approval, denial, and error", async () => {
		// Unauthenticated GET -> login redirect
		const unauthUrl = consentUrl(["content:read"]);
		const loginRedirect = await getAuthorizationConsent({
			url: unauthUrl,
			request: new Request(unauthUrl),
			session: createSession(),
			locals: { emdash: { db, config: {} }, user: undefined },
		} as Parameters<typeof getAuthorizationConsent>[0]);

		expect(loginRedirect.status).toBe(302);
		expect(loginRedirect.headers.get("Cache-Control")).toBe("no-store");
		expect(() => loginRedirect.headers.set("X-Middleware-Header", "ok")).not.toThrow();

		// Authenticated POST approve -> callback redirect with code
		const approvedConsent = await renderConsent(["content:read"]);
		const approveRedirect = await submitConsent(approvedConsent, ["content:read"]);

		expect(approveRedirect.status).toBe(302);
		expect(approveRedirect.headers.get("Cache-Control")).toBe("no-store");
		expect(approveRedirect.headers.get("Location")).toContain("code=");
		expect(() => approveRedirect.headers.set("X-Middleware-Header", "ok")).not.toThrow();

		// Authenticated POST deny -> callback redirect with access_denied
		const deniedConsent = await renderConsent(["content:read"]);
		const denyRedirect = await submitConsent(deniedConsent, ["content:read"], 50, {
			action: "deny",
		});

		expect(denyRedirect.status).toBe(302);
		expect(denyRedirect.headers.get("Cache-Control")).toBe("no-store");
		expect(denyRedirect.headers.get("Location")).toContain("error=access_denied");
		expect(() => denyRedirect.headers.set("X-Middleware-Header", "ok")).not.toThrow();

		// Authenticated POST approve with no scopes selected -> callback redirect with invalid_scope
		const errorConsent = await renderConsent(["content:read"]);
		const errorRedirect = await submitConsent(errorConsent, []);

		expect(errorRedirect.status).toBe(302);
		expect(errorRedirect.headers.get("Cache-Control")).toBe("no-store");
		expect(errorRedirect.headers.get("Location")).toContain("error=invalid_scope");
		expect(() => errorRedirect.headers.set("X-Middleware-Header", "ok")).not.toThrow();
	});

	function consentUrl(scopes: string[]): URL {
		const url = new URL("http://localhost:4321/_emdash/oauth/authorize");
		url.searchParams.set("response_type", "code");
		url.searchParams.set("client_id", "test-client");
		url.searchParams.set("redirect_uri", REDIRECT_URI);
		url.searchParams.set("scope", scopes.join(" "));
		url.searchParams.set("state", "state-1");
		url.searchParams.set("code_challenge", "challenge");
		url.searchParams.set("code_challenge_method", "S256");
		return url;
	}

	async function renderConsent(
		scopes: string[],
		session = createSession(),
		userId = "user-1",
	): Promise<{
		response: Response;
		url: URL;
		csrfToken: string;
		session: Session;
	}> {
		const url = consentUrl(scopes);

		const response = await getAuthorizationConsent({
			url,
			request: new Request(url),
			session,
			locals: {
				emdash: { db, config: {} },
				user: {
					id: userId,
					email: "test@example.com",
					name: "Test User",
					role: 50,
				},
			},
		} as Parameters<typeof getAuthorizationConsent>[0]);

		const html = response.clone();
		const csrfToken = (await html.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1];
		if (!csrfToken) throw new Error("Consent response omitted CSRF state");

		return { response, url, csrfToken, session };
	}

	async function submitConsent(
		consent: Pick<Awaited<ReturnType<typeof renderConsent>>, "url" | "csrfToken" | "session">,
		selectedScopes: string[],
		role = 50,
		// `origin: null` sends no Origin header.
		{
			origin = consent.url.origin,
			siteUrl,
			cookie,
			userId = "user-1",
			action = "approve",
		}: {
			origin?: string | null;
			siteUrl?: string;
			cookie?: string;
			userId?: string;
			action?: "approve" | "deny";
		} = {},
	): Promise<Response> {
		const body = new URLSearchParams({
			csrf_token: consent.csrfToken,
			response_type: "code",
			client_id: "test-client",
			redirect_uri: REDIRECT_URI,
			state: "state-1",
			code_challenge: "challenge",
			code_challenge_method: "S256",
			action,
		});
		for (const scope of selectedScopes) body.append("scope", scope);

		const headers: Record<string, string> = {};
		if (origin !== null) headers.Origin = origin;
		if (cookie) headers.Cookie = cookie;
		const request = new Request(consent.url, { method: "POST", headers, body });

		return postAuthorizationConsent({
			request,
			session: consent.session,
			locals: {
				emdash: { db, config: { siteUrl } },
				user: {
					id: userId,
					email: "test@example.com",
					name: "Test User",
					role,
				},
			},
		} as Parameters<typeof postAuthorizationConsent>[0]);
	}
});
