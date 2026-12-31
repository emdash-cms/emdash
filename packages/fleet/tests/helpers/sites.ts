import {
	createServer,
	type IncomingHttpHeaders,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
	method: string;
	path: string;
	headers: IncomingHttpHeaders;
	body: string;
}

export type SiteHandler = (request: RecordedRequest, response: ServerResponse) => void;

export interface TestServer {
	url: string;
	requests: RecordedRequest[];
	close(): Promise<void>;
}

const running = new Set<Server>();

function stop(server: Server): Promise<void> {
	running.delete(server);
	return new Promise((resolve) => {
		server.close(() => resolve());
		server.closeAllConnections();
	});
}

/** Starts an HTTP server on a free local port and records every request it gets. */
export async function serve(handler: SiteHandler): Promise<TestServer> {
	const requests: RecordedRequest[] = [];
	const server = createServer((incoming, response) => {
		const chunks: Buffer[] = [];
		incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
		incoming.on("end", () => {
			const request: RecordedRequest = {
				method: incoming.method ?? "",
				path: incoming.url ?? "",
				headers: incoming.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			};
			requests.push(request);
			handler(request, response);
		});
	});
	running.add(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address is an AddressInfo
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, requests, close: () => stop(server) };
}

export async function stopServers(): Promise<void> {
	await Promise.all(Array.from(running, stop));
}

function json(response: ServerResponse, status: number, body: unknown): void {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify(body));
}

export interface EmDashSiteOptions {
	version?: string;
	deploymentId?: string;
	/** The token the site accepts on admin routes. */
	token?: string;
	/** The refresh token the site exchanges for `token`. */
	refreshToken?: string;
	latest?: string | null;
	/** Answers the newest-version route with this status, whatever the token. */
	updateStatus?: number;
}

/** Answers the routes of an EmDash site that `emdash-fleet` reads. */
export function emdashSite(options: EmDashSiteOptions): SiteHandler {
	const version = options.version ?? "1.5.0";
	const latest = options.latest === undefined ? version : options.latest;
	return (request, response) => {
		const route = `${request.method} ${request.path}`;
		if (route === "GET /_emdash/api/health") {
			return json(response, 200, {
				success: true,
				data: {
					product: "emdash",
					version,
					registry: true,
					...(options.deploymentId ? { deploymentId: options.deploymentId } : {}),
				},
			});
		}
		if (route === "GET /_emdash/api/admin/core-update") {
			const refused =
				options.updateStatus ??
				(request.headers.authorization === `Bearer ${options.token}` ? undefined : 401);
			if (refused) {
				return json(response, refused, {
					success: false,
					error: { code: "REFUSED", message: "Refused" },
				});
			}
			return json(response, 200, {
				success: true,
				data: {
					current: version,
					latest,
					updateAvailable: latest !== null && latest !== version,
					checkedAt: "2026-11-28T09:00:00.000Z",
				},
			});
		}
		if (route === "POST /_emdash/api/oauth/token/refresh") {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test's own request body
			const body = JSON.parse(request.body) as { grant_type?: string; refresh_token?: string };
			if (body.grant_type !== "refresh_token" || body.refresh_token !== options.refreshToken) {
				return json(response, 400, {
					success: false,
					error: { code: "INVALID_GRANT", message: "Invalid refresh token" },
				});
			}
			return json(response, 200, {
				success: true,
				data: { access_token: options.token, token_type: "Bearer", expires_in: 3600 },
			});
		}
		return json(response, 404, { success: false, error: { code: "NOT_FOUND", message: "-" } });
	};
}
