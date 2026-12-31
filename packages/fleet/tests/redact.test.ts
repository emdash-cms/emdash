import { afterEach, describe, expect, it, vi } from "vitest";

import { createRedactor, passedSecrets, proxySecrets } from "../src/redact.js";

/** A made-up token as a two-line CI secret or a misquoted env file would give it. */
const TWO_LINE_TOKEN = "abc123SECRET\nline2part  ";

describe("createRedactor", () => {
	it("hides a secret that is printed without the whitespace at its ends", () => {
		let quoted = "";
		try {
			new Headers().append("authorization", `Bearer ${TWO_LINE_TOKEN}`);
		} catch (error) {
			quoted = (error as Error).message;
		}
		expect(quoted).toContain("abc123SECRET\nline2part");
		const redact = createRedactor([TWO_LINE_TOKEN]);

		const redacted = redact(quoted);

		expect(redacted).toContain("[redacted]");
		expect(redacted).not.toContain("abc123SECRET");
		expect(redacted).not.toContain("line2part");
	});

	it.each([
		["contains another one", ["generated-key-value", "generated-key"], "generated-key-value"],
		["overlaps another one", ["generated-key", "key-value"], "generated-key-value"],
	])("hides all of a secret that %s", (_, secrets, printed) => {
		for (const order of [secrets, secrets.toReversed()]) {
			expect(createRedactor(order)(`refused ${printed} here`)).toBe("refused [redacted] here");
		}
	});

	it("hides a secret that is printed with a colour code inside it", () => {
		const redact = createRedactor(["generated-key-value"]);

		expect(redact("key generated\u001B[31m-key-value\u001B[39m refused")).toBe(
			"key [redacted] refused",
		);
	});

	it("hides the trimmed form of a secret added during the run", () => {
		const redact = createRedactor();
		redact.add("  generated-key-value\n");

		expect(redact("key generated-key-value")).toBe("key [redacted]");
	});

	it("hides each line of a secret when a tool starts every line with its own text", () => {
		const redact = createRedactor(["ghp_FAKEfirstline1234\nREGISTRY_PASSWORD=FAKEpass5678  "]);
		const printed = [
			"npm error Bearer ghp_FAKEfirstline1234",
			"npm error REGISTRY_PASSWORD=FAKEpass5678 is not a legal HTTP header value",
		].join("\n");

		const redacted = redact(printed);

		expect(redacted).not.toContain("ghp_FAKEfirstline1234");
		expect(redacted).not.toContain("FAKEpass5678");
	});

	it.each([
		{ name: "CRLF", lineEnd: "\r\n" },
		{ name: "CR", lineEnd: "\r" },
	])("hides a secret of several lines once its $name line ends became LF", ({ lineEnd }) => {
		const redact = createRedactor([`FAKEtokenOne1234${lineEnd}FAKEtokenTwo5678`]);

		const redacted = redact("Bearer FAKEtokenOne1234\nFAKEtokenTwo5678 is invalid");

		expect(redacted).not.toContain("FAKEtokenOne1234");
		expect(redacted).not.toContain("FAKEtokenTwo5678");
	});

	it("hides a secret whole when a shorter secret it contains was added first", () => {
		const redact = createRedactor(["FAKEinner123456", "FAKEinner123456XYZouter789"]);

		expect(redact("token FAKEinner123456XYZouter789 refused")).toBe("token [redacted] refused");
	});

	it("hides a secret whole when it is added during the run after a shorter one it contains", () => {
		const redact = createRedactor(["FAKEinner123456"]);
		expect(redact("token FAKEinner123456 refused")).toBe("token [redacted] refused");

		redact.add("FAKEinner123456XYZouter789");

		expect(redact("token FAKEinner123456XYZouter789 refused")).toBe("token [redacted] refused");
	});

	it("hides a secret that a tool's line wrap splits, and the same secret unwrapped", () => {
		const redact = createRedactor([
			"glpat-FAKE1234abcd#5678efgh-9012ijkl",
			"FAKEb64tok/en+with=pad==",
		]);
		const printed = [
			"Failed to resolve dependency tree: Failed to resolve dependency: Failed",
			"      to fetch metadata from http://fakeuser:glpat-FAKE1234abcd#5678efgh-",
			"      9012ijkl@127.0.0.1:9/fa4-madeup-dependency: builder error",
			"      Failed to fetch metadata from http://fakeuser:FAKEb64tok/",
			"      en+with=pad==@127.0.0.1:9/fa4-madeup-dependency",
			"Again glpat-FAKE1234abcd#5678efgh-9012ijkl",
		].join("\n");

		const redacted = redact(printed);

		expect(redacted).toContain("fakeuser:[redacted]@127.0.0.1:9/fa4-madeup-dependency: builder");
		expect(redacted).toContain("Again [redacted]");
		for (const piece of ["glpat-FAKE1234abcd", "9012ijkl", "FAKEb64tok", "en+with=pad"]) {
			expect(redacted).not.toContain(piece);
		}
	});

	it("hides a secret whose space a line wrap took", () => {
		const redact = createRedactor(["FAKE pass phrase 99"]);

		expect(redact("password FAKE pass\n      phrase 99 refused")).toBe(
			"password [redacted] refused",
		);
		expect(redact("password FAKE pass \n      phrase 99 refused")).toBe(
			"password [redacted] refused",
		);
	});

	it("keeps the line break beside a secret that starts or ends with spaces", () => {
		const redact = createRedactor(["  FAKElead12345", "FAKEtrail12345  "]);

		expect(redact("first\n  FAKElead12345 rest")).toBe("first\n[redacted] rest");
		expect(redact("FAKEtrail12345\n      next")).toBe("[redacted]\n      next");
	});

	it("stays fast on a secret of many lines that the text holds only in part", () => {
		const lines = Array.from({ length: 28 }, (_, index) => `FAKEkeyline${index}`);
		const redact = createRedactor([lines.join("\n")]);
		const printed = `${lines.slice(0, -1).join("\n")}\nFAKEkeyline2X`;

		const started = performance.now();
		const redacted = redact(printed);

		expect(performance.now() - started).toBeLessThan(500);
		expect(redacted).not.toContain("FAKEkeyline");
	});

	it("stays fast on a secret of many spaces that the text breaks after each one", () => {
		const words = Array.from({ length: 30 }, (_, index) => `w${index}`);
		const redact = createRedactor([`${words.join(" ")} END`]);
		const printed = `${words.join(" \n")} \nENX`;

		const started = performance.now();
		redact(printed);

		expect(performance.now() - started).toBeLessThan(500);
	});

	it("leaves a word alone when only the secret's trimmed form is short", () => {
		const redact = createRedactor(["ab    "]);

		expect(redact("ab is short, ab     is not")).toBe("ab is short, [redacted] is not");
	});
});

describe("the secrets in proxy addresses", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const basic = (user: string) => Buffer.from(user).toString("base64");

	/** Passwords as an address holds them, decoded, and in the other forms a program prints. */
	const passwords = [
		{ written: "pa%23ss-1", decoded: "pa#ss-1", printed: [] },
		{ written: "pa#ss-1", decoded: "pa#ss-1", printed: ["pa%23ss-1"] },
		{ written: "2024#ss-word", decoded: "2024#ss-word", printed: ["2024%23ss-word"] },
		{ written: "#ss-word", decoded: "#ss-word", printed: ["%23ss-word"] },
		{ written: "7/ss-word", decoded: "7/ss-word", printed: ["7%2Fss-word"] },
		{ written: "pa ss-word1", decoded: "pa ss-word1", printed: ["pa%20ss-word1"] },
		{ written: "p@ss/2#x", decoded: "p@ss/2#x", printed: ["p%40ss%2F2%23x"] },
		{ written: "p%21ss|word1", decoded: "p!ss|word1", printed: ["p%21ss%7Cword1", "p!ss%7Cword1"] },
		{ written: "abc$def+123", decoded: "abc$def+123", printed: ["abc%24def%2B123"] },
		{ written: "50%off%23word", decoded: "50%off#word", printed: [] },
	];
	const users = ["ci", "daniel", "firstname.lastname"];

	function expectHidden(redact: (text: string) => string, value: string, user: string) {
		return ({ written, decoded, printed }: (typeof passwords)[number]) => {
			for (const form of [written, decoded, ...printed, basic(`${user}:${decoded}`)]) {
				expect(redact(`refused ${form}`), form).toBe("refused [redacted]");
			}
			expect(redact(`can't read ${value}`)).not.toContain(written);
			expect(redact(`wrote /home/${user}/exports`)).toBe(`wrote /home/${user}/exports`);
		};
	}

	describe.each([
		["a proxy with http", "HTTPS_PROXY", (user: string) => `http://${user}@proxy.example.com:3128`],
		["a proxy with socks", "all_proxy", (user: string) => `socks5://${user}@proxy.example.com/`],
		["a proxy without a scheme", "http_proxy", (user: string) => `${user}@proxy.example.com:3128`],
		["a proxy after a space", "HTTP_PROXY", (user: string) => ` http://${user}@proxy.example.com`],
	])("%s", (_, name, address) => {
		it.each(passwords)("hides the password $written", (password) => {
			for (const user of users) {
				const value = address(`${user}:${password.written}`);
				vi.stubEnv(name, value);
				expectHidden(createRedactor(), value, user)(password);
				vi.stubEnv(name, undefined);
				expectHidden(createRedactor(passedSecrets({ [name]: value })), value, user)(password);
			}
		});
	});

	describe.each([
		["one address", (user: string) => `https://${user}@npm.example.com/`],
		["a scope after the host", (user: string) => `https://${user}@npm.example.com:8443/@acme/`],
		["an unreadable port", (user: string) => `https://${user}@npm.example.com:\${PORT}/@acme/`],
		["text before the address", (user: string) => `registry="https://${user}@npm.example.com/"`],
		[
			"two addresses",
			(user: string) => `https://${user}@a.example:8080,https://ci:other-pass@b.example:8080`,
		],
		[
			"two addresses, the other way round",
			(user: string) => `https://ci:other-pass@b.example:8080 https://${user}@a.example:8080`,
		],
	])("a passed value with %s", (_, address) => {
		it.each(passwords)("hides the password $written", (password) => {
			for (const user of users) {
				const value = address(`${user}:${password.written}`);
				const redact = createRedactor(passedSecrets({ PRIVATE_REGISTRY: value }));
				expectHidden(redact, value, user)(password);
				if (value.includes("other-pass")) expect(redact("other-pass")).toBe("[redacted]");
			}
		});
	});

	it("reads no address in a variable that isn't a proxy", () => {
		expect(
			proxySecrets({
				HTTP_PROXY: "http://proxy.example.com:3128",
				NO_PROXY: "http://user:not-a-proxy@localhost",
				NPM_TOKEN: "http://user:registry@example.com",
			}),
		).toEqual([]);
	});

	it.each([
		"ab12".repeat(32_000),
		"a://".repeat(32_000),
		`https://a:${"b@".repeat(60_000)}`,
		`https://a:${"/@".repeat(60_000)}`,
	])("stays fast on a long passed value", (value) => {
		const started = performance.now();
		passedSecrets({ BLOB: value });

		expect(performance.now() - started).toBeLessThan(500);
	});

	it.each(["http", "https", "socks", "socks4a", "socks5h"])(
		"takes a user name without a password as the secret in an address with %s",
		(scheme) => {
			for (const token of ["proxytoken", "proxy/token/"]) {
				vi.stubEnv("ALL_PROXY", `${scheme}://${token}@proxy.example.com:1080`);

				expect(createRedactor()(`refused ${token}`)).toBe("refused [redacted]");
			}
		},
	);

	it("takes out a proxy's password that ends in a slash", () => {
		vi.stubEnv("HTTPS_PROXY", "http://ci:abc123pass/@proxy.example.com:3128");

		expect(createRedactor()("refused abc123pass/")).toBe("refused [redacted]");
	});

	it.each([
		"https://registry.example.com/@acme",
		"https://registry.example.com/theme@1.2.0",
		"ssh://deploy@git.example.com/theme.git",
		"builds@example.com",
	])("takes nothing but the value itself from %s", (value) => {
		const redact = createRedactor(passedSecrets({ PASSED: value }));

		expect(redact(value)).toBe("[redacted]");
		expect(redact("deploy builds from registry.example.com/theme")).toBe(
			"deploy builds from registry.example.com/theme",
		);
	});

	it.each(["", "x", "x-oauth-basic"])(
		"takes a token out that is the user name beside the password %j",
		(password) => {
			vi.stubEnv("HTTPS_PROXY", `http://token%2Das-user-9d2c:${password}@proxy.example.com:3128`);
			const redact = createRedactor();

			for (const token of ["token%2Das-user-9d2c", "token-as-user-9d2c"]) {
				expect(
					redact(`can't reach http://${token}:${password}@proxy.example.com:3128`),
				).not.toContain(token);
				expect(redact(`no answer for ${token}`)).toBe("no answer for [redacted]");
			}
		},
	);

	it("takes a token out that holds a raw character no user name can have", () => {
		vi.stubEnv("ALL_PROXY", "http://proxy#token/value@proxy.example.com");

		expect(createRedactor()("refused proxy#token/value")).toBe("refused [redacted]");
	});

	it.each(["http://", ""])(
		"takes a short token out in its place in an address with %j",
		(scheme) => {
			vi.stubEnv("HTTPS_PROXY", `${scheme}abc12@proxy.example.com`);

			expect(createRedactor()(`can't reach ${scheme}abc12@proxy.example.com`)).not.toContain(
				"abc12",
			);
		},
	);

	it("takes a token out of the address of a Git dependency", () => {
		const redact = createRedactor(
			passedSecrets({ THEME: "git+https://deploytoken@git.example.com/acme/theme.git" }),
		);

		expect(redact("refused deploytoken")).toBe("refused [redacted]");
	});

	it.each(["daniel", "ci", "u"])(
		"takes a short password out together with the user name %s, and leaves the name alone elsewhere",
		(name) => {
			vi.stubEnv("HTTPS_PROXY", `http://${name}:a%23c1@proxy.example.com:8080`);
			vi.stubEnv("HTTP_PROXY", `${name}:pw@proxy.example.com:8080`);
			const redact = createRedactor();

			for (const password of ["a%23c1", "a#c1", "pw"]) {
				for (const scheme of ["", "http://"]) {
					const address = `${scheme}${name}:${password}@proxy.example.com:8080`;
					expect(redact(address)).not.toContain(password);
				}
			}
			expect(redact(`wrote /home/${name}/exports`)).toBe(`wrote /home/${name}/exports`);
		},
	);

	it("leaves a person's long user name alone", () => {
		vi.stubEnv("HTTPS_PROXY", "http://firstname.lastname:s3cret-pass@proxy.example.com:3128");

		expect(createRedactor()("wrote /home/firstname.lastname/exports")).toBe(
			"wrote /home/firstname.lastname/exports",
		);
	});
});
