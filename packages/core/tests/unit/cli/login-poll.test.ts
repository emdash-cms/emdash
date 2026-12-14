import { afterEach, describe, expect, it, vi } from "vitest";

import { pollForToken } from "../../../src/cli/commands/login.js";

const TOKEN = {
	access_token: "ec_oat_access",
	refresh_token: "ec_ort_refresh",
	token_type: "Bearer",
	expires_in: 3600,
	scope: "content:read",
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

function sequence(...responses: Response[]): { fetchFn: typeof fetch; calls: () => number } {
	let calls = 0;
	const fetchFn = (async () => {
		const response = responses[calls];
		calls++;
		if (!response) throw new Error("unexpected extra poll");
		return response;
	}) as typeof fetch;
	return { fetchFn, calls: () => calls };
}

describe("pollForToken", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps polling while authorization is pending", async () => {
		const { fetchFn, calls } = sequence(
			json(400, { error: "authorization_pending" }),
			json(200, { data: TOKEN }),
		);

		await expect(pollForToken("https://example.com/token", "dc", 0, 60, fetchFn)).resolves.toEqual(
			TOKEN,
		);
		expect(calls()).toBe(2);
	});

	it("waits for Retry-After before polling again when rate limited", async () => {
		vi.useFakeTimers();
		const { fetchFn, calls } = sequence(
			json(
				429,
				{ error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." } },
				{ "Retry-After": "60" },
			),
			json(200, { data: TOKEN }),
		);

		const result = pollForToken("https://example.com/token", "dc", 5, 600, fetchFn);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(calls()).toBe(1);

		await vi.advanceTimersByTimeAsync(64_000);
		expect(calls()).toBe(1);

		await vi.advanceTimersByTimeAsync(1_000);
		await expect(result).resolves.toEqual(TOKEN);
		expect(calls()).toBe(2);
	});

	it("keeps polling after a 429 without a JSON body", async () => {
		const { fetchFn, calls } = sequence(
			new Response("Too Many Requests", { status: 429, headers: { "Content-Type": "text/plain" } }),
			json(200, { data: TOKEN }),
		);

		await expect(pollForToken("https://example.com/token", "dc", 0, 60, fetchFn)).resolves.toEqual(
			TOKEN,
		);
		expect(calls()).toBe(2);
	});

	it("reports the message of an EmDash API error instead of [object Object]", async () => {
		const { fetchFn } = sequence(
			json(400, { error: { code: "INVALID_GRANT", message: "Invalid device code state" } }),
		);

		await expect(pollForToken("https://example.com/token", "dc", 0, 60, fetchFn)).rejects.toThrow(
			"Token exchange failed: Invalid device code state",
		);
	});
});
