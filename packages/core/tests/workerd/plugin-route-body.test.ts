import { describe, expect, it } from "vitest";

import { parseRouteInput, UNDECLARED_PLUGIN_ROUTE_BODY_BYTES } from "../../src/plugins/routes.js";
import { probeStream } from "../utils/request-body-cases.js";

describe("plugin route request bodies in workerd", () => {
	it("preserves the original body after parsing JSON", async () => {
		const original = '{ "amount": 1.00 }\n';
		const request = new Request("http://localhost/", {
			method: "POST",
			body: original,
		});

		expect(await parseRouteInput(request)).toEqual({ amount: 1 });
		expect(await request.clone().text()).toBe(original);
	});

	it("cancels the original body when Content-Length exceeds the budget", async () => {
		const body = new Uint8Array(64 * 1024);
		const probe = probeStream(body, { chunkSize: 1024 });
		const request = new Request("http://localhost/", {
			method: "POST",
			headers: {
				"Content-Length": String(UNDECLARED_PLUGIN_ROUTE_BODY_BYTES + 1),
			},
			body: probe.stream,
			duplex: "half",
		} as RequestInit);

		await expect(parseRouteInput(request)).rejects.toMatchObject({
			name: "PluginRouteRequestError",
			status: 413,
		});
		expect(probe.cancelled()).toBe(true);
		expect(probe.pulled()).toBeLessThan(body.byteLength);
	});
});
