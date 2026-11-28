import { z } from "zod";

export const HEALTH_PATH = "/_emdash/api/health";

const MAX_RESPONSE_BYTES = 64 * 1024;

export const versionSchema = z.string().min(1).max(64);

export const healthSchema = z.object({
	data: z.object({
		product: z.literal("emdash"),
		version: versionSchema,
		deploymentId: z.string().min(1).max(128).optional().catch(undefined),
	}),
});

export type Answer = { status: number; body: unknown } | { failure: string };

async function readJson(response: Response): Promise<unknown> {
	if (!response.body) return undefined;
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	for await (const chunk of response.body) {
		bytes += chunk.byteLength;
		if (bytes > MAX_RESPONSE_BYTES) return undefined;
		text += decoder.decode(chunk, { stream: true });
	}
	try {
		return JSON.parse(text + decoder.decode());
	} catch {
		return undefined;
	}
}

function failureReason(error: unknown, timeoutMs: number): string {
	if (!(error instanceof Error)) return String(error);
	if (error.name === "TimeoutError") return `no answer within ${timeoutMs / 1000} seconds`;
	const cause = error.cause;
	if (cause instanceof Error) {
		return "code" in cause && typeof cause.code === "string" ? cause.code : cause.message;
	}
	return error.message;
}

// A response is never followed to another URL: a redirect is an answer like any other.
export async function send(
	url: URL,
	init: RequestInit,
	timeoutMs: number,
	fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<Answer> {
	try {
		const response = await fetch(url, {
			...init,
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
		});
		return { status: response.status, body: await readJson(response) };
	} catch (error) {
		return { failure: failureReason(error, timeoutMs) };
	}
}
