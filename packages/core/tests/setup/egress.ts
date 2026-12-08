import { createFetchHostTransport, setDefaultHostTransport } from "../../src/egress/testing.js";

// Tests model the network by replacing globalThis.fetch, so address-checked
// requests go through it too. tests/unit/egress/host-fetch-node.test.ts
// covers the pinned Node.js transport against real sockets. Some suites
// return plain objects from their fetch mock; they become real responses.
setDefaultHostTransport(
	createFetchHostTransport(async (input, init) => {
		const response: unknown = await globalThis.fetch(input, init);
		if (response instanceof Response) return response;
		return toResponse(response);
	}),
);

async function toResponse(value: unknown): Promise<Response> {
	const record = typeof value === "object" && value !== null ? value : {};
	const failed = "ok" in record && record.ok === false;
	const status =
		"status" in record && typeof record.status === "number" ? record.status : failed ? 500 : 200;
	const headers =
		"headers" in record && record.headers instanceof Headers ? record.headers : new Headers();
	let body: BodyInit | null = null;
	if ("arrayBuffer" in record && typeof record.arrayBuffer === "function") {
		body = (await record.arrayBuffer()) as ArrayBuffer;
	} else if ("text" in record && typeof record.text === "function") {
		body = (await record.text()) as string;
	} else if ("json" in record && typeof record.json === "function") {
		body = JSON.stringify(await record.json());
	}
	const nullBody = status === 204 || status === 205 || status === 304;
	return new Response(nullBody ? null : body, { status, headers });
}
