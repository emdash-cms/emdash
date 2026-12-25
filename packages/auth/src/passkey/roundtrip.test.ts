import { createHash, createPrivateKey, sign } from "node:crypto";

import { createAssertionSignatureMessage, coseAlgorithmES256 } from "@oslojs/webauthn";
import { describe, expect, it } from "vitest";

import { verifyAuthenticationResponse } from "./authenticate.js";
import { generateRegistrationOptions, verifyRegistrationResponse } from "./register.js";
import type { ChallengeData, ChallengeStore } from "./types.js";

const config = {
	rpName: "Test Site",
	rpId: "example.com",
	origins: ["https://example.com"],
};

// Test-only key pairs with leading-zero coordinates to exercise fixed-width storage.
const keys = [
	{
		name: "leading-zero y",
		x: "noKKfJk87iBa_Ex44xDsMff7UUutAjCeyRmviiKBg6c",
		y: "ANUwGlscoE2BGZPRujR1X641mEMsi-5tfsRnqHr75UA",
		d: "fEGhGh4hvpO3FNqMhC32U3Kd5CP-upmR05u0Y51Y87Q",
	},
	{
		name: "leading-zero x",
		x: "ABb8EOfONr5afqk8KOgmy3bRiGj2W5k5tgfLPK1FC4k",
		y: "4sgikT-_Oz0440k8UXixbIoxUjfCgtFBGuksw14rhio",
		d: "MLMgLpbu7BWWVjDdETjQ52TqcYs0PHv8P-NOTYuc_R0",
	},
	{
		name: "full-width coordinates",
		x: "irqEmbEVxeRCUoug_j6unwv1f8vGZYhf3CGuq05s9pk",
		y: "aKXXWTrF76U6IY1jySNcePa2-t2rloZff9ANYiOohkk",
		d: "wmRHYQNc3i9sp1pOsOC9Jx4mRiRokC46W-T07MgyX_g",
	},
];

function makeChallengeStore(): ChallengeStore {
	const challenges = new Map<string, ChallengeData>();
	return {
		set: async (challenge, data) => {
			challenges.set(challenge, data);
		},
		get: async (challenge) => challenges.get(challenge) ?? null,
		delete: async (challenge) => {
			challenges.delete(challenge);
		},
	};
}

function clientData(type: string, challenge: string): Buffer {
	return Buffer.from(JSON.stringify({ type, challenge, origin: config.origins[0] }));
}

// CBOR { fmt: "none", attStmt: {}, authData: <byte string> }.
function noneAttestation(authData: Buffer): Buffer {
	const length = Buffer.alloc(3);
	length[0] = 0x59;
	length.writeUInt16BE(authData.length, 1);
	return Buffer.concat([
		Buffer.from("a363666d74646e6f6e656761747453746d74a0686175746844617461", "hex"),
		length,
		authData,
	]);
}

describe("ES256 passkey registration to authentication", () => {
	it.each(keys)("signs in with $name", async ({ x, y, d }) => {
		const store = makeChallengeStore();
		const options = await generateRegistrationOptions(
			config,
			{ id: "user_1", email: "user@example.com", name: "User" },
			[],
			store,
		);
		const xBytes = Buffer.from(x, "base64url");
		const yBytes = Buffer.from(y, "base64url");
		const credentialId = Buffer.from("test-credential");
		const id = credentialId.toString("base64url");
		const rpIdHash = createHash("sha256").update(config.rpId).digest();
		const idLength = Buffer.alloc(2);
		idLength.writeUInt16BE(credentialId.length);
		// COSE EC2 key: { 1: 2, 3: -7, -1: 1, -2: x, -3: y }.
		const coseKey = Buffer.concat([
			Buffer.from("a5010203262001215820", "hex"),
			xBytes,
			Buffer.from("225820", "hex"),
			yBytes,
		]);
		const registrationAuthData = Buffer.concat([
			rpIdHash,
			Buffer.from([0x45, 0, 0, 0, 0]), // UP, UV, AT; counter 0
			Buffer.alloc(16), // AAGUID
			idLength,
			credentialId,
			coseKey,
		]);
		const registered = await verifyRegistrationResponse(
			config,
			{
				id,
				rawId: id,
				type: "public-key",
				response: {
					clientDataJSON: clientData("webauthn.create", options.challenge).toString("base64url"),
					attestationObject: noneAttestation(registrationAuthData).toString("base64url"),
				},
			},
			store,
		);
		expect(registered.algorithm).toBe(coseAlgorithmES256);

		const challenge = Buffer.from("authentication-challenge").toString("base64url");
		await store.set(challenge, { type: "authentication", expiresAt: Date.now() + 60_000 });
		const clientDataJSON = clientData("webauthn.get", challenge);
		const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([0x05, 0, 0, 0, 1])]);
		const privateKey = createPrivateKey({
			format: "jwk",
			key: { kty: "EC", crv: "P-256", x, y, d },
		});
		const signature = sign(
			"sha256",
			createAssertionSignatureMessage(authenticatorData, clientDataJSON),
			privateKey,
		);
		await expect(
			verifyAuthenticationResponse(
				config,
				{
					id,
					rawId: id,
					type: "public-key",
					response: {
						clientDataJSON: clientDataJSON.toString("base64url"),
						authenticatorData: authenticatorData.toString("base64url"),
						signature: signature.toString("base64url"),
					},
				},
				{ id, ...registered },
				store,
			),
		).resolves.toEqual({ credentialId: id, newCounter: 1 });
		expect(registered.publicKey).toEqual(
			new Uint8Array(Buffer.concat([Buffer.from([0x04]), xBytes, yBytes])),
		);
	});
});
