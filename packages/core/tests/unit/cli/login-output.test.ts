import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { runCommand } from "citty";
import { consola } from "consola";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loginCommand } from "../../../src/cli/commands/login.js";

const ESC = "\u001b";

async function serve(handler: Parameters<typeof createServer>[1]): Promise<{
	server: Server;
	origin: string;
}> {
	const server = createServer(handler);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function captureConsola(): string[] {
	const lines: string[] = [];
	for (const type of ["start", "success", "info", "error", "log"] as const) {
		vi.spyOn(consola, type).mockImplementation((...args: unknown[]) => {
			lines.push(args.map(String).join(" "));
		});
	}
	return lines;
}

describe("emdash login output", () => {
	const servers: Server[] = [];

	afterEach(async () => {
		vi.restoreAllMocks();
		await Promise.all(
			servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
		);
	});

	it("shows control characters in the site name as visible text", async () => {
		const site = await serve((_req, res) => {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ instance: { name: `Site${ESC}[2J` }, auth: { methods: {} } }));
		});
		servers.push(site.server);
		const lines = captureConsola();

		await runCommand(loginCommand, { rawArgs: ["--url", site.origin] });

		expect(lines.join("\n")).not.toContain(`${ESC}[2J`);
		expect(lines).toContain("Connected to Site\\x1b[2J");
	});

	it("names the origin a site redirects to", async () => {
		const other = await serve((_req, res) => res.end());
		servers.push(other.server);
		const site = await serve((_req, res) => {
			res.writeHead(302, { Location: `${other.origin}/_emdash/.well-known/auth` });
			res.end();
		});
		servers.push(site.server);
		const lines = captureConsola();
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error(`exit ${code}`);
		});

		await expect(runCommand(loginCommand, { rawArgs: ["--url", site.origin] })).rejects.toThrow(
			"exit 2",
		);
		expect(lines).toContain(
			`${site.origin} redirects to ${other.origin}. Run: emdash login --url ${other.origin}`,
		);
	});
});
