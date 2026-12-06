import { describe, expect, it } from "vitest";

import { passkeyRegisterVerifyBody } from "../../../src/api/schemas/auth.js";
import { setupAdminVerifyBody } from "../../../src/api/schemas/setup.js";

const credential = (transports?: string[]) => ({
	id: "cred-id",
	rawId: "cred-id",
	type: "public-key",
	response: { clientDataJSON: "client-data", attestationObject: "attestation", transports },
	authenticatorAttachment: "cross-platform",
});

describe.each([
	{ name: "passkeyRegisterVerifyBody", schema: passkeyRegisterVerifyBody },
	{ name: "setupAdminVerifyBody", schema: setupAdminVerifyBody },
])("$name transports", ({ schema }) => {
	it("drops transports it doesn't know instead of rejecting the credential", () => {
		// What Chrome on Linux reports for a YubiKey Security Key C NFC
		const body = schema.parse({ credential: credential(["nfc", "smart-card", "usb"]) });

		expect(body.credential.response.transports).toEqual(["nfc", "usb"]);
	});

	it("keeps every known transport", () => {
		const known = ["usb", "nfc", "ble", "internal", "hybrid"];

		expect(schema.parse({ credential: credential(known) }).credential.response.transports).toEqual(
			known,
		);
	});

	it("accepts a credential without transports", () => {
		expect(
			schema.parse({ credential: credential() }).credential.response.transports,
		).toBeUndefined();
	});

	it("still rejects transports that aren't strings", () => {
		const body = { credential: credential([1] as unknown as string[]) };

		expect(schema.safeParse(body).success).toBe(false);
	});
});
