import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render } from "../utils/render.tsx";

const mockApiFetch = vi.fn();

vi.mock("../../src/lib/webauthn-environment", async () => {
	const actual = await vi.importActual("../../src/lib/webauthn-environment");
	return {
		...actual,
		isPasskeyEnvironmentUsable: () => true,
		isWebAuthnSecureContext: () => true,
	};
});

vi.mock("../../src/lib/api/client", async () => {
	const actual = await vi.importActual("../../src/lib/api/client");
	return {
		...actual,
		publicApiFetch: (...args: unknown[]) => mockApiFetch(...args),
	};
});

const { PasskeyLogin } = await import("../../src/components/auth/PasskeyLogin.js");

function authenticationOptionsResponse(options: Record<string, unknown> = {}) {
	return new Response(
		JSON.stringify({
			data: {
				options: {
					challenge: "AQ",
					rpId: "example.com",
					...options,
				},
			},
		}),
		{ status: 200 },
	);
}

function fakeAuthenticationCredential() {
	return {
		id: "credential-id",
		rawId: new Uint8Array([1, 2]).buffer,
		type: "public-key",
		authenticatorAttachment: "cross-platform",
		response: {
			clientDataJSON: new Uint8Array([3]).buffer,
			authenticatorData: new Uint8Array([4]).buffer,
			signature: new Uint8Array([5]).buffer,
			userHandle: null,
		},
	} as unknown as PublicKeyCredential;
}

function verificationResponse() {
	return new Response(JSON.stringify({ data: { success: true } }), { status: 200 });
}

describe("PasskeyLogin", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		["omitted", undefined],
		["an empty list", []],
	])(
		"passes allowCredentials through at the WebAuthn boundary (%s)",
		async (_label, allowCredentials) => {
			mockApiFetch
				.mockResolvedValueOnce(
					authenticationOptionsResponse(allowCredentials === undefined ? {} : { allowCredentials }),
				)
				.mockResolvedValueOnce(verificationResponse());
			const get = vi
				.spyOn(navigator.credentials, "get")
				.mockResolvedValue(fakeAuthenticationCredential());
			const onSuccess = vi.fn();
			const screen = await render(
				<PasskeyLogin optionsEndpoint="/options" verifyEndpoint="/verify" onSuccess={onSuccess} />,
			);

			await screen.getByRole("button", { name: "Sign in with Passkey" }).click();
			await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
			const publicKey = get.mock.calls[0]![0]!.publicKey!;
			if (allowCredentials === undefined) {
				expect(Object.hasOwn(publicKey, "allowCredentials")).toBe(false);
			} else {
				expect(publicKey.allowCredentials).toEqual([]);
			}
			await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
		},
	);

	it("decodes credential IDs while preserving transports and verifies the assertion", async () => {
		mockApiFetch
			.mockResolvedValueOnce(
				authenticationOptionsResponse({
					allowCredentials: [{ type: "public-key", id: "AQI", transports: ["hybrid", "usb"] }],
				}),
			)
			.mockResolvedValueOnce(verificationResponse());
		const get = vi
			.spyOn(navigator.credentials, "get")
			.mockResolvedValue(fakeAuthenticationCredential());
		const onSuccess = vi.fn();
		const screen = await render(
			<PasskeyLogin optionsEndpoint="/options" verifyEndpoint="/verify" onSuccess={onSuccess} />,
		);

		await screen.getByRole("button", { name: "Sign in with Passkey" }).click();
		await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
		const publicKey = get.mock.calls[0]![0]!.publicKey!;
		const credential = publicKey.allowCredentials?.[0];
		expect(credential?.id).toEqual(new Uint8Array([1, 2]).buffer);
		expect(credential?.transports).toEqual(["hybrid", "usb"]);
		await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
	});
});
