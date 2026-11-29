import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface GitHttpServer {
	/** The origin, such as `http://127.0.0.1:49152`. A repository `<name>.git` in the root is at `<origin>/<name>.git`. */
	origin: string;
	/** The `Authorization` header of every request, in order; `undefined` for a request without one. */
	authorizations: (string | undefined)[];
	/** The path of every request. */
	paths: string[];
	close(): Promise<void>;
}

/** Answers one request with `git http-backend`, the program Git ships for its smart HTTP protocol. */
export function runHttpBackend(
	root: string,
	request: IncomingMessage,
	response: ServerResponse,
	path: string,
	search: string,
	user?: string,
): void {
	const backend = spawn("git", ["http-backend"], {
		env: {
			PATH: process.env.PATH ?? "",
			GIT_PROJECT_ROOT: root,
			GIT_HTTP_EXPORT_ALL: "1",
			...(user ? { REMOTE_USER: user } : {}),
			REQUEST_METHOD: request.method ?? "GET",
			PATH_INFO: path,
			QUERY_STRING: search.slice(1),
			CONTENT_TYPE: request.headers["content-type"] ?? "",
			HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
			GIT_HTTP_MAX_REQUEST_BUFFER: "100M",
		},
	});
	request.pipe(backend.stdin);
	const chunks: Buffer[] = [];
	backend.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
	backend.on("close", () => {
		const output = Buffer.concat(chunks);
		const split = output.indexOf("\r\n\r\n");
		const head = output.subarray(0, Math.max(split, 0)).toString("latin1");
		let status = 200;
		for (const line of head.split("\r\n")) {
			const colon = line.indexOf(":");
			if (colon === -1) continue;
			const name = line.slice(0, colon);
			const value = line.slice(colon + 1).trim();
			if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
			else response.setHeader(name, value);
		}
		response.writeHead(status);
		response.end(split === -1 ? undefined : output.subarray(split + 4));
	});
}

/**
 * Serves the bare repositories in `root` over Git's smart HTTP protocol, with
 * the `git http-backend` program Git ships. A request has to sign in with
 * `username` and `password`, as on a Git host.
 */
export async function serveGitOverHttp(
	root: string,
	credentials: { username: string; password: string },
): Promise<GitHttpServer> {
	const expected = `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64")}`;
	const authorizations: (string | undefined)[] = [];
	const paths: string[] = [];

	const server: Server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		authorizations.push(request.headers.authorization);
		paths.push(url.pathname);
		if (request.headers.authorization !== expected) {
			response.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' });
			response.end();
			return;
		}
		runHttpBackend(root, request, response, url.pathname, url.search, credentials.username);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address is an AddressInfo
	const { port } = server.address() as AddressInfo;
	return {
		origin: `http://127.0.0.1:${port}`,
		authorizations,
		paths,
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}
