import type { AuthResult } from "emdash";

/** Header a test sends to stand in for the identity an external provider verified. */
export const TEST_IDENTITY_HEADER = "x-test-external-identity";

export async function authenticate(request: Request): Promise<AuthResult> {
	const email = request.headers.get(TEST_IDENTITY_HEADER);
	if (!email) throw new Error("No external identity on the request");
	return { email, name: "External User", role: 50 };
}
