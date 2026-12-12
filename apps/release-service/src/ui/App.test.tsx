import { I18nProvider } from "@lingui/react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { getApproval, listApproverCredentials } from "./api.js";
import { App } from "./App.js";
import { applyLocale, i18n } from "./i18n.js";
import { PublisherPage } from "./PublisherPage.js";

const PUBLISHER_DID = "did:web:publisher.example.com";
const INTENT_ID = "01JABCDEFGHJKMNPQRSTVWXYZ0";

function success(data: unknown, status = 200): Response {
	return Response.json({ data, requestId: "request-1" }, { status });
}

function renderApp(path: string) {
	history.replaceState(null, "", path);
	return render(
		<I18nProvider i18n={i18n}>
			<App />
		</I18nProvider>,
	);
}

function stubApprovalDecision(firstAnswer: { status: number; code: string; message: string }) {
	class AssertionResponseStub {
		clientDataJSON = new Uint8Array([1]).buffer;
		authenticatorData = new Uint8Array([2]).buffer;
		signature = new Uint8Array([3]).buffer;
		userHandle = null;
	}
	class PublicKeyCredentialStub {
		id = "credential";
		rawId = new Uint8Array([4]).buffer;
		type = "public-key";
		authenticatorAttachment = null;
		response = new AssertionResponseStub();
	}
	vi.stubGlobal("AuthenticatorAssertionResponse", AssertionResponseStub);
	vi.stubGlobal("PublicKeyCredential", PublicKeyCredentialStub);
	const getPasskey = vi.fn(async () => new PublicKeyCredentialStub());
	Object.defineProperty(navigator, "credentials", {
		configurable: true,
		value: { get: getPasskey },
	});
	onTestFinished(() => {
		Reflect.deleteProperty(navigator, "credentials");
	});
	const decisionStored = firstAnswer.code === "WORKFLOW_UNAVAILABLE";
	const decisionBodies: unknown[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const path = new URL(input instanceof Request ? input.url : input.toString(), location.origin)
				.pathname;
			if (path === "/v1/approver/credentials") {
				return success({
					items: [
						{
							id: "credential",
							name: "Work laptop",
							transports: ["internal"],
							createdAt: 1_799_999_000_000,
							lastUsedAt: null,
							revokedAt: null,
						},
					],
				});
			}
			if (path === `/v1/approvals/${INTENT_ID}/options`) {
				return decisionBodies.length > 0 && decisionStored
					? Response.json(
							{ error: { code: "NOT_FOUND", message: "Approval not found" } },
							{ status: 404 },
						)
					: success({ challenge: "AAAA", userVerification: "required" });
			}
			if (path === `/v1/approvals/${INTENT_ID}` && init?.method === "POST") {
				decisionBodies.push(JSON.parse(init.body as string));
				return decisionBodies.length === 1
					? Response.json(
							{ error: { code: firstAnswer.code, message: firstAnswer.message } },
							{ status: firstAnswer.status },
						)
					: success({});
			}
			return success({
				intent: {
					id: INTENT_ID,
					packageSlug: "gallery",
					version: "1.2.3",
					state: "awaiting_approval",
					expiresAt: 1_800_000_000_000,
				},
				evidence: {},
				evidenceDigest: "D".repeat(43),
				review: {
					source: {
						repository: null,
						workflowRef: null,
						commitSha: null,
						runId: null,
						actor: null,
					},
					artifact: { url: "https://example.com/gallery.tgz", checksum: "sha256:artifact" },
					provenance: null,
					accessDiff: { escalation: false, changes: [] },
				},
			});
		}),
	);
	return { getPasskey, decisionBodies };
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.cookie = "__Host-emdash_publisher_csrf=; Max-Age=0; Path=/; Secure";
	applyLocale("en");
});

describe("release-service web surfaces", () => {
	it("shows the service error message and code from the publisher client", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json(
					{
						error: {
							code: "PROFILE_FETCH_FAILED",
							message: "Package profile could not be verified",
						},
						requestId: "request-1",
					},
					{ status: 503 },
				),
			),
		);
		render(
			<I18nProvider i18n={i18n}>
				<PublisherPage />
			</I18nProvider>,
		);
		expect(
			await screen.findByText("Package profile could not be verified (PROFILE_FETCH_FAILED)"),
		).toBeTruthy();
		expect(screen.queryByText("The release service request failed.")).toBeNull();
	});

	it("shows one account login without role navigation", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json(
					{
						error: { code: "PUBLISHER_SESSION_INVALID", message: "Publisher session is not valid" },
						requestId: "request-1",
					},
					{ status: 401 },
				),
			),
		);
		renderApp("/publisher");

		expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
		expect(
			screen.getByText("Use your Atmosphere account to view and manage your plugin releases."),
		).toBeTruthy();
		expect(screen.getByLabelText("Account handle")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Sign in with Atmosphere" })).toBeTruthy();
		expect(screen.queryByRole("navigation")).toBeNull();
	});

	it("renders publisher authority, workloads, and intent state", async () => {
		let auditRequests = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const path = new URL(
					input instanceof Request ? input.url : input.toString(),
					location.origin,
				).pathname;
				if (path === "/v1/publisher") {
					return success({
						publisher: {
							did: PUBLISHER_DID,
							handle: "publisher.example.com",
							delegation: {
								releaseNsid: "com.emdashcms.experimental.package.release",
								scope:
									"atproto repo:com.emdashcms.experimental.package.release?action=create blob:application/gzip blob:image/*",
								issuer: "https://authorization.example.com",
								pdsUrl: "https://pds.example.com",
								expiresAt: null,
								refreshBefore: null,
								status: "active",
								stateVersion: 1,
							},
						},
					});
				}
				if (path === "/v1/publisher/workflow-connections") return success({ items: [] });
				if (path === "/v1/publisher/workloads") {
					return success({
						items: [
							{
								packageSlug: "gallery",
								repository: "example/gallery",
								repositoryId: "123",
								repositoryOwnerId: "456",
								workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
								allowedRefs: ["refs/heads/main"],
								allowedEnvironments: [],
								repositoryConnection: true,
								active: true,
								stateVersion: 1,
								authorizedBy: PUBLISHER_DID,
								createdAt: 1_799_999_000_000,
								updatedAt: 1_799_999_000_000,
							},
						],
					});
				}
				if (path === "/v1/publisher/audit") {
					auditRequests += 1;
					return success({
						items: [
							{
								sequence: auditRequests === 1 ? 3 : 4,
								eventType: auditRequests === 1 ? "workload-policy-stored" : "delegation-revoked",
								actorRealm: "publisher",
								actorIdentity: PUBLISHER_DID,
								actorHandle: "publisher.example.com",
								subject: "gallery",
								reasonCode: null,
								createdAt: 1_799_999_250_000,
							},
						],
						...(auditRequests === 1 ? { nextCursor: "3" } : {}),
					});
				}
				if (path === "/v1/publisher/workloads/gallery/approvers") {
					return success({
						packageSlug: "gallery",
						profileCid: "bafyprofile",
						items: [
							{
								did: "did:plc:approver",
								handle: "approver.example.com",
								status: "enrolled",
							},
						],
					});
				}
				if (path === "/v1/approver/credentials") {
					return success({
						items: [
							{
								id: "credential",
								name: "Work laptop",
								transports: ["internal"],
								createdAt: 1_799_999_000_000,
								lastUsedAt: null,
								revokedAt: null,
							},
						],
					});
				}
				return success({
					items: [
						{
							id: INTENT_ID,
							publisherDid: PUBLISHER_DID,
							packageSlug: "gallery",
							version: "1.2.3",
							state: "awaiting_approval",
							stateGeneration: 4,
							reasonCode: "APPROVAL_REQUIRED",
							workflowId: INTENT_ID,
							expiresAt: 1_800_000_000_000,
							createdAt: 1_799_999_000_000,
							updatedAt: 1_799_999_500_000,
							result: null,
							approvalUrl: `${location.origin}/approvals/${INTENT_ID}?publisher=${encodeURIComponent(PUBLISHER_DID)}`,
						},
						{
							id: "01JABCDEFGHJKMNPQRSTVWXYZ1",
							publisherDid: PUBLISHER_DID,
							packageSlug: "linguadash",
							version: "0.2.1",
							state: "failed",
							stateGeneration: 8,
							reasonCode: "PDS_RETRY_EXHAUSTED",
							reasonMessage:
								"Your PDS rejected the release record. Start a fresh workflow dispatch.",
							workflowId: "01JABCDEFGHJKMNPQRSTVWXYZ1",
							expiresAt: 1_800_000_000_000,
							createdAt: 1_799_999_000_000,
							updatedAt: 1_799_999_500_000,
							result: null,
							approvalUrl: null,
						},
					],
				});
			}),
		);
		renderApp("/publisher");

		await screen.findByText("Signed in as @publisher.example.com");
		expect(screen.queryByText(PUBLISHER_DID)).toBeNull();
		expect(screen.getAllByText("gallery").length).toBeGreaterThan(0);
		expect(screen.getByText("Awaiting approval")).toBeTruthy();
		expect(
			screen.getByText("Your PDS rejected the release record. Start a fresh workflow dispatch."),
		).toBeTruthy();
		expect(screen.getByText("APPROVAL_REQUIRED")).toBeTruthy();
		expect(screen.getByRole("link", { name: "Review release" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Account activity" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Repository workflow" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Connected repositories" })).toBeTruthy();
		expect(screen.getByText("pnpm exec emdash-plugin release setup")).toBeTruthy();
		expect(
			screen.getByText(
				"Review and commit .github/workflows/emdash-release.yml. EmDash can follow packages released by Changesets, package tags, or manual GitHub Actions runs.",
			),
		).toBeTruthy();
		expect(screen.getAllByText("@publisher.example.com")).toHaveLength(1);
		expect(screen.getByRole("heading", { name: "Release approval passkeys" })).toBeTruthy();
		expect(screen.getByText("Work laptop")).toBeTruthy();
		expect(screen.getByText("GitHub workflow connected")).toBeTruthy();
		expect(screen.queryByText("Technical details")).toBeNull();
		fireEvent.click(
			screen.getByRole("button", { name: "View details for GitHub workflow connected" }),
		);
		expect(await screen.findByText("Activity details")).toBeTruthy();
		expect(screen.getByText(PUBLISHER_DID)).toBeTruthy();
		expect(screen.getByText("workload-policy-stored")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Show older activity" }));
		expect(await screen.findByText("Automated publishing turned off")).toBeTruthy();
		expect(screen.getByText("GitHub workflow connected")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "gallery" }));
		expect(await screen.findByRole("heading", { name: "Approval readiness" })).toBeTruthy();
		expect(screen.getByText("@approver.example.com")).toBeTruthy();
	});

	it("keeps workflow setup unavailable until publishing is authorized", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const path = new URL(
					input instanceof Request ? input.url : input.toString(),
					location.origin,
				).pathname;
				if (path === "/v1/publisher") {
					return success({
						publisher: {
							did: PUBLISHER_DID,
							handle: "publisher.example.com",
							delegation: null,
						},
					});
				}
				return success({ items: [] });
			}),
		);
		renderApp("/publisher");

		expect(await screen.findByText("Signed in as @publisher.example.com")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Authorize publishing" })).toBeTruthy();
		expect(
			screen.getByText("Authorize publishing before connecting a GitHub workflow."),
		).toBeTruthy();
		expect(screen.queryByLabelText("Plugin ID")).toBeNull();
		expect(screen.queryByRole("button", { name: "Start connection" })).toBeNull();
		expect(screen.queryByText(PUBLISHER_DID)).toBeNull();
	});

	it("approves a connection requested by the permanent release workflow", async () => {
		document.cookie = `__Host-emdash_publisher_csrf=${"C".repeat(43)}; Path=/; Secure`;
		const requests: Request[] = [];
		let confirmed = false;
		const connectionRequest = {
			id: "01JABCDEFGHJKMNPQRSTVWXYZ1",
			packageSlug: "gallery",
			state: "pending",
			claim: {
				repository: "example/gallery",
				repositoryId: "123",
				repositoryOwner: "example",
				repositoryOwnerId: "456",
				repositoryVisibility: "private",
				workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
				ref: "refs/tags/v1.2.3",
				environment: "production",
			},
			refScope: null,
			expiresAt: 1_900_000_000_000,
			createdAt: 1_800_000_000_000,
			confirmedAt: null,
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = new URL(
					input instanceof Request ? input.url : input.toString(),
					location.origin,
				);
				const request = new Request(url, init);
				requests.push(request);
				const path = url.pathname;
				if (path === "/v1/publisher") {
					return success({
						publisher: {
							did: PUBLISHER_DID,
							handle: "publisher.example.com",
							delegation: {
								releaseNsid: "com.emdashcms.experimental.package.release",
								scope:
									"atproto repo:com.emdashcms.experimental.package.release?action=create blob:application/gzip blob:image/*",
								issuer: "https://authorization.example.com",
								pdsUrl: "https://pds.example.com",
								expiresAt: null,
								refreshBefore: null,
								status: "active",
								stateVersion: 1,
							},
						},
					});
				}
				if (path === "/v1/publisher/workflow-connections" && request.method === "GET") {
					return success({ items: confirmed ? [] : [connectionRequest] });
				}
				if (path === "/v1/publisher/workloads") return success({ items: [] });
				if (path === "/v1/publisher/intents") return success({ items: [] });
				if (path === "/v1/publisher/audit") return success({ items: [] });
				if (path === "/v1/approver/credentials") return success({ items: [] });
				if (path.endsWith("/confirm")) {
					confirmed = true;
					return success({
						request: {
							...connectionRequest,
							state: "confirmed",
							refScope: "version_tags",
							confirmedAt: 1_800_000_002_000,
						},
						policy: {
							packageSlug: "gallery",
							repository: "example/gallery",
							repositoryId: "123",
							repositoryOwnerId: "456",
							workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
							allowedRefs: ["refs/tags/*"],
							allowedEnvironments: ["production"],
							repositoryConnection: true,
							active: true,
							stateVersion: 1,
							authorizedBy: PUBLISHER_DID,
							createdAt: 1_800_000_002_000,
							updatedAt: 1_800_000_002_000,
						},
						replayed: false,
					});
				}
				throw new Error(`Unexpected request: ${request.method} ${path}`);
			}),
		);
		renderApp("/publisher");

		await screen.findByRole("heading", { name: "2. Connect your GitHub repository" });
		expect(
			screen.getByText(/the initiating gallery profile already names this repository/i),
		).toBeTruthy();
		expect(await screen.findByText("Connect GitHub repository")).toBeTruthy();
		expect(screen.getByText("example/gallery")).toBeTruthy();
		expect(screen.getByText(".github/workflows/release.yml")).toBeTruthy();
		expect(screen.getByText("v1.2.3")).toBeTruthy();
		expect(screen.getByText("All package version tags")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Connect repository" }));
		await screen.findByRole("button", { name: "Check for workflow requests" });
		const confirmationRequest = requests.find((request) => request.url.endsWith("/confirm"));
		expect(confirmationRequest).toBeDefined();
		expect(await confirmationRequest?.json()).toEqual({ refScope: "version_tags" });
	});

	it("does not ask for a workflow invitation and lets the publisher reject a pending request", async () => {
		document.cookie = `__Host-emdash_publisher_csrf=${"C".repeat(43)}; Path=/; Secure`;
		const requests: Request[] = [];
		let rejected = false;
		const connectionRequest = {
			id: "01JABCDEFGHJKMNPQRSTVWXYZ1",
			packageSlug: "gallery",
			state: "pending",
			claim: {
				repository: "example/gallery",
				repositoryId: "123",
				repositoryOwner: "example",
				repositoryOwnerId: "456",
				repositoryVisibility: "private",
				workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
				ref: "refs/tags/v1.2.3",
				environment: null,
			},
			refScope: null,
			expiresAt: 1_900_000_000_000,
			createdAt: 1_800_000_000_000,
			confirmedAt: null,
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input instanceof Request ? input.url : input.toString(), init);
				requests.push(request);
				const path = new URL(request.url).pathname;
				if (path === "/v1/publisher") {
					return success({
						publisher: {
							did: PUBLISHER_DID,
							handle: "publisher.example.com",
							delegation: {
								releaseNsid: "com.emdashcms.experimental.package.release",
								scope:
									"atproto repo:com.emdashcms.experimental.package.release?action=create blob:application/gzip blob:image/*",
								issuer: "https://authorization.example.com",
								pdsUrl: "https://pds.example.com",
								expiresAt: null,
								refreshBefore: null,
								status: "active",
								stateVersion: 1,
							},
						},
					});
				}
				if (path === `/v1/publisher/workflow-connections/${connectionRequest.id}`) {
					rejected = true;
					return success({ rejected: true });
				}
				if (path === "/v1/publisher/workflow-connections") {
					return success({ items: rejected ? [] : [connectionRequest] });
				}
				if (
					path === "/v1/publisher/workloads" ||
					path === "/v1/publisher/intents" ||
					path === "/v1/publisher/audit" ||
					path === "/v1/approver/credentials"
				) {
					return success({ items: [] });
				}
				throw new Error(`Unexpected request: ${request.method} ${path}`);
			}),
		);
		renderApp("/publisher");

		await screen.findByRole("heading", { name: "Connect GitHub repository" });
		expect(screen.queryByLabelText("Plugin ID")).toBeNull();
		expect(screen.queryByText(/EMDASH_CONNECTION_INVITATION/)).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Reject request" }));
		await screen.findByRole("button", { name: "Check for workflow requests" });
		expect(
			requests.some(
				(request) =>
					request.method === "DELETE" &&
					new URL(request.url).pathname ===
						`/v1/publisher/workflow-connections/${connectionRequest.id}`,
			),
		).toBe(true);
	});

	it("disables every package of a repository across workload pages", async () => {
		document.cookie = `__Host-emdash_publisher_csrf=${"C".repeat(43)}; Path=/; Secure`;
		const disabled: string[] = [];
		const workload = (packageSlug: string) => ({
			packageSlug,
			repository: "example/gallery",
			repositoryId: "123",
			repositoryOwnerId: "456",
			workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
			allowedRefs: ["refs/heads/main"],
			allowedEnvironments: [],
			repositoryConnection: true,
			active: !disabled.includes(packageSlug),
			stateVersion: disabled.includes(packageSlug) ? 2 : 1,
			authorizedBy: PUBLISHER_DID,
			createdAt: 1_799_999_000_000,
			updatedAt: 1_799_999_000_000,
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input instanceof Request ? input.url : input.toString(), init);
				const url = new URL(request.url);
				if (url.pathname === "/v1/publisher") {
					return success({
						publisher: {
							did: PUBLISHER_DID,
							handle: "publisher.example.com",
							delegation: {
								releaseNsid: "com.emdashcms.experimental.package.release",
								scope:
									"atproto repo:com.emdashcms.experimental.package.release?action=create blob:application/gzip blob:image/*",
								issuer: "https://authorization.example.com",
								pdsUrl: "https://pds.example.com",
								expiresAt: null,
								refreshBefore: null,
								status: "active",
								stateVersion: 1,
							},
						},
					});
				}
				if (url.pathname === "/v1/publisher/workloads") {
					return url.searchParams.get("cursor") === "page-2"
						? success({ items: [workload("lightbox")] })
						: success({ items: [workload("gallery")], nextCursor: "page-2" });
				}
				if (request.method === "DELETE" && url.pathname.startsWith("/v1/publisher/workloads/")) {
					const packageSlug = url.pathname.split("/").at(-1) ?? "";
					disabled.push(packageSlug);
					return success({ policy: workload(packageSlug), replayed: false });
				}
				if (
					url.pathname === "/v1/publisher/workflow-connections" ||
					url.pathname === "/v1/publisher/intents" ||
					url.pathname === "/v1/publisher/audit" ||
					url.pathname === "/v1/approver/credentials"
				) {
					return success({ items: [] });
				}
				throw new Error(`Unexpected request: ${request.method} ${url.pathname}`);
			}),
		);
		renderApp("/publisher");

		fireEvent.click(await screen.findByRole("button", { name: "Disable repository" }));
		await screen.findByText("Disabled");
		expect(disabled.toSorted()).toEqual(["gallery", "lightbox"]);
	});

	it("focuses and polls a requested workflow until it is no longer pending", async () => {
		vi.useFakeTimers();
		const connectionId = "01JABCDEFGHJKMNPQRSTVWXYZ1";
		const connectionRequest = {
			id: connectionId,
			packageSlug: "gallery",
			state: "pending",
			claim: {
				repository: "example/gallery",
				repositoryId: "123",
				repositoryOwner: "example",
				repositoryOwnerId: "456",
				repositoryVisibility: "private",
				workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
				ref: "refs/tags/v1.2.3",
				environment: null,
			},
			refScope: null,
			expiresAt: 1_900_000_000_000,
			createdAt: 1_800_000_000_000,
			confirmedAt: null,
		};
		let publisherRequests = 0;
		let connectionRequests = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const path = new URL(
					input instanceof Request ? input.url : input.toString(),
					location.origin,
				).pathname;
				if (path === "/v1/publisher") {
					publisherRequests += 1;
					return success({
						publisher: {
							did: PUBLISHER_DID,
							handle: "publisher.example.com",
							delegation: {
								releaseNsid: "com.emdashcms.experimental.package.release",
								scope:
									"atproto repo:com.emdashcms.experimental.package.release?action=create blob:application/gzip blob:image/*",
								issuer: "https://authorization.example.com",
								pdsUrl: "https://pds.example.com",
								expiresAt: null,
								refreshBefore: null,
								status: "active",
								stateVersion: 1,
							},
						},
					});
				}
				if (path === "/v1/publisher/workflow-connections") {
					connectionRequests += 1;
					return success({ items: connectionRequests === 1 ? [connectionRequest] : [] });
				}
				if (
					path === "/v1/publisher/workloads" ||
					path === "/v1/publisher/intents" ||
					path === "/v1/publisher/audit" ||
					path === "/v1/approver/credentials"
				) {
					return success({ items: [] });
				}
				throw new Error(`Unexpected request: ${path}`);
			}),
		);
		const scrollIntoView = vi.fn();
		const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
		HTMLElement.prototype.scrollIntoView = scrollIntoView;

		try {
			const view = renderApp(`/publisher?connection=${connectionId}`);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(0);
			});

			const requestRegion = screen.getByRole("region", {
				name: "Connect GitHub repository",
			});
			expect(requestRegion.getAttribute("aria-current")).toBe("true");
			expect(document.activeElement).toBe(requestRegion);
			expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
			expect(publisherRequests).toBe(1);
			expect(connectionRequests).toBe(1);

			await act(async () => {
				await vi.advanceTimersByTimeAsync(30_000);
			});
			expect(publisherRequests).toBe(2);
			expect(connectionRequests).toBe(2);

			await act(async () => {
				await vi.advanceTimersByTimeAsync(30_000);
			});
			expect(publisherRequests).toBe(2);
			expect(connectionRequests).toBe(2);

			view.unmount();
			publisherRequests = 0;
			connectionRequests = 0;
			const pendingView = renderApp(`/publisher?connection=${connectionId}`);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(0);
			});
			expect(publisherRequests).toBe(1);
			expect(connectionRequests).toBe(1);
			pendingView.unmount();
			await act(async () => {
				await vi.advanceTimersByTimeAsync(30_000);
			});
			expect(publisherRequests).toBe(1);
			expect(connectionRequests).toBe(1);
		} finally {
			HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
		}
	});

	it("shows immutable workload and provenance evidence before approval", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const path = new URL(
					input instanceof Request ? input.url : input.toString(),
					location.origin,
				).pathname;
				if (path === "/v1/approver/credentials") {
					return success({
						items: [
							{
								id: "credential",
								name: "Work laptop",
								transports: ["internal"],
								createdAt: 1_799_999_000_000,
								lastUsedAt: null,
								revokedAt: null,
							},
						],
					});
				}
				return success({
					intent: {
						id: INTENT_ID,
						packageSlug: "gallery",
						version: "1.2.3",
						state: "awaiting_approval",
						expiresAt: 1_800_000_000_000,
					},
					evidence: { profileCid: "bafyprofile" },
					evidenceDigest: "D".repeat(43),
					review: {
						source: {
							repository: "example/gallery",
							workflowRef: "example/gallery/.github/workflows/release.yml@refs/heads/main",
							commitSha: "a".repeat(40),
							runId: "100",
							actor: "release-bot",
						},
						artifact: { url: "https://example.com/gallery.tgz", checksum: "sha256:artifact" },
						provenance: {
							url: "https://example.com/provenance.json",
							checksum: "sha256:provenance",
							predicateType: "https://slsa.dev/provenance/v1",
							sourceRepository: "https://github.com/example/gallery",
							builderId:
								"https://github.com/example/gallery/.github/workflows/release.yml@refs/heads/main",
						},
						accessDiff: {
							escalation: true,
							changes: [
								{
									kind: "operation-added",
									category: "network",
									operation: "request",
									path: ["network", "request"],
									escalation: true,
								},
							],
						},
					},
				});
			}),
		);
		await expect(listApproverCredentials()).resolves.toHaveLength(1);
		await expect(getApproval(PUBLISHER_DID, INTENT_ID)).resolves.toMatchObject({
			review: { source: { repository: "example/gallery" } },
		});
		renderApp(`/approvals/${INTENT_ID}?publisher=${encodeURIComponent(PUBLISHER_DID)}`);

		expect(await screen.findByRole("heading", { name: "Review plugin release" })).toBeTruthy();
		expect(screen.getByText("example/gallery")).toBeTruthy();
		expect(screen.getByText(".github/workflows/release.yml")).toBeTruthy();
		expect(screen.getByText("Adds permission to connect to external websites")).toBeTruthy();
		for (const technicalValue of [PUBLISHER_DID, "sha256:artifact", "sha256:provenance"]) {
			expect(screen.getByText(technicalValue).closest("details")).not.toBeNull();
		}
		const approve = screen.getByRole("button", { name: "Approve release" });
		expect(approve).toBeInstanceOf(HTMLButtonElement);
		expect(approve.hasAttribute("disabled")).toBe(false);
	});

	it.each([
		["approval", "Approve release", "Approval recorded. The release workflow can continue."],
		["rejection", "Reject release", "Rejection recorded. The release will not be published."],
	])(
		"resends a recorded %s that the release workflow did not receive",
		async (_, button, recorded) => {
			const { getPasskey, decisionBodies } = stubApprovalDecision({
				status: 503,
				code: "WORKFLOW_UNAVAILABLE",
				message: "Decision recorded, but the release workflow did not receive it.",
			});
			renderApp(`/approvals/${INTENT_ID}?publisher=${encodeURIComponent(PUBLISHER_DID)}`);

			fireEvent.click(await screen.findByRole("button", { name: button }));
			expect(await screen.findByText(/the release workflow did not receive it/)).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: button }));

			expect(await screen.findByText(recorded)).toBeTruthy();
			expect(getPasskey).toHaveBeenCalledOnce();
			expect(decisionBodies).toHaveLength(2);
			expect(decisionBodies[1]).toEqual(decisionBodies[0]);
		},
	);

	it("asks for the passkey again after a decision the service could not verify", async () => {
		const { getPasskey, decisionBodies } = stubApprovalDecision({
			status: 400,
			code: "APPROVAL_INVALID",
			message: "Passkey approval could not be verified",
		});
		renderApp(`/approvals/${INTENT_ID}?publisher=${encodeURIComponent(PUBLISHER_DID)}`);

		fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
		expect(await screen.findByText(/could not be verified/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Approve release" }));

		expect(
			await screen.findByText("Approval recorded. The release workflow can continue."),
		).toBeTruthy();
		expect(getPasskey).toHaveBeenCalledTimes(2);
		expect(decisionBodies).toHaveLength(2);
	});

	it("manages approver passkeys without requiring an active release", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				success({
					items: [
						{
							id: "credential",
							name: "Work laptop",
							transports: ["internal"],
							createdAt: 1_799_999_000_000,
							lastUsedAt: null,
							revokedAt: null,
						},
					],
				}),
			),
		);
		renderApp("/approver");

		expect(await screen.findByRole("heading", { name: "Release approval passkeys" })).toBeTruthy();
		expect(screen.getByText("Work laptop")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeTruthy();
	});

	it("renders the Access operator control surface", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const path = new URL(
					input instanceof Request ? input.url : input.toString(),
					location.origin,
				).pathname;
				if (path === "/admin/api/encryption/keys") {
					return success({
						configured: { activeVersion: 1, versions: [1] },
						keys: [
							{
								version: 1,
								status: "active",
								activatedAt: 0,
								retiredAt: null,
								changedBy: "system:bootstrap",
								updatedAt: 0,
							},
						],
						verification: null,
					});
				}
				return success({
					state: {
						mode: "active",
						epoch: 1,
						reasonCode: null,
						changedBy: "system:bootstrap",
						changedAt: 0,
					},
				});
			}),
		);
		renderApp("/admin");

		expect(await screen.findByRole("heading", { name: "Service control" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Pause admission" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Operations directory" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "List publishers" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Service audit" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Load audit" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Publisher archive" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Start archive workflow" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Restore publisher shard" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Prepare restore" })).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Page number"), { target: { value: "-1" } });
		expect(
			(screen.getByRole("button", { name: "Write archive page" }) as HTMLButtonElement).disabled,
		).toBe(true);
		fireEvent.change(screen.getByLabelText("Restore page"), { target: { value: "-1" } });
		expect(
			(screen.getByRole("button", { name: "Apply restore page" }) as HTMLButtonElement).disabled,
		).toBe(true);
		expect(screen.getByRole("heading", { name: "Encryption maintenance" })).toBeTruthy();
		expect(screen.getByText("Configured active key: 1. Available versions: 1.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Activate configured key" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Publisher lookup" })).toBeTruthy();
	});

	it("applies right-to-left document direction for Arabic", async () => {
		applyLocale("ar");
		expect(document.documentElement.dir).toBe("rtl");
		expect(document.documentElement.lang).toBe("ar");
	});
});
