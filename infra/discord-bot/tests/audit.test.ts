import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AuditMessages, type AuditEnv, type AuditPost } from "../src/audit.js";
import worker from "../src/index.js";
import { storeLink } from "../src/kv.js";

const testEnv = env as AuditEnv;
const guildId = "123456789";
const auditChannel = "777777777";

interface SentRequest {
	method: string;
	url: string;
	body: Record<string, unknown>;
}

let sent: SentRequest[];

function stubDiscord() {
	sent = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const text = await request.text();
		sent.push({ method: request.method, url: request.url, body: text ? JSON.parse(text) : {} });
		if (request.url.endsWith("/threads")) return Response.json({ id: "thread-1" });
		return Response.json({ id: `message-${sent.length}` });
	});
}

beforeEach(() => {
	testEnv.DISCORD_APP_ID = "test-application";
	testEnv.DISCORD_GUILD_ID = guildId;
	testEnv.DISCORD_BOT_TOKEN = "test-bot-token";
	testEnv.AUDIT_CHANNEL_ID = auditChannel;
	delete testEnv.AUDIT;
	stubDiscord();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const post: AuditPost = {
	header: "Audit of `abc123` (nightly): 1 new",
	threadName: "Audit of abc123",
	findings: [
		{
			content: "**high** F-1: Title (core)",
			buttons: [
				{ label: "Advisory", customId: "audit:adv:F-1" },
				{ label: "False positive", customId: "audit:fp:F-1" },
			],
		},
	],
};

function messages(ctx = createExecutionContext()) {
	return new AuditMessages(ctx, testEnv);
}

describe("AuditMessages.postRun", () => {
	test("posts the header, opens a thread on it and posts each finding with its buttons", async () => {
		await messages().postRun(post);

		expect(sent.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
			`POST /api/v10/channels/${auditChannel}/messages`,
			`POST /api/v10/channels/${auditChannel}/messages/message-1/threads`,
			"POST /api/v10/channels/thread-1/messages",
		]);
		expect(sent[0]?.body).toMatchObject({
			content: post.header,
			allowed_mentions: { parse: [] },
			flags: 4,
		});
		expect(sent[2]?.body).toMatchObject({
			content: "**high** F-1: Title (core)",
			allowed_mentions: { parse: [] },
			components: [
				{
					type: 1,
					components: [
						{ type: 2, style: 2, label: "Advisory", custom_id: "audit:adv:F-1" },
						{ type: 2, style: 2, label: "False positive", custom_id: "audit:fp:F-1" },
					],
				},
			],
		});
	});

	test("refuses buttons outside the audit namespace without posting anything", async () => {
		const bad = structuredClone(post);
		bad.findings[0]!.buttons = [{ label: "Unlink", customId: "unlink" }];

		await expect(messages().postRun(bad)).rejects.toThrow("bad audit button");
		expect(sent).toHaveLength(0);
	});

	test("refuses to post when no audit channel is configured", async () => {
		delete testEnv.AUDIT_CHANNEL_ID;

		await expect(messages().postRun(post)).rejects.toThrow("AUDIT_CHANNEL_ID");
		expect(sent).toHaveLength(0);
	});

	test("waits out Discord's rate limit and posts the message once", async () => {
		const posted: string[] = [];
		let limited = false;
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new Request(input, init).url;
			if (url.endsWith("/threads")) return Response.json({ id: "thread-1" });
			if (url.includes("/channels/thread-1/") && !limited) {
				limited = true;
				return Response.json({ retry_after: 0.01 }, { status: 429 });
			}
			posted.push(url);
			return Response.json({ id: "message-1" });
		});

		await messages().postRun(post);

		expect(limited).toBe(true);
		expect(posted.filter((url) => url.includes("/channels/thread-1/"))).toHaveLength(1);
	});
});

describe("audit button clicks", () => {
	test("forwards the click with the linked GitHub login and edits in the reply", async () => {
		const discordId = randomDiscordId();
		await storeLink(testEnv.KV, {
			github_id: Number(discordId.slice(0, 9)),
			github_login: "maintainer",
			discord_id: discordId,
			discord_username: "maintainer",
			linked_at: new Date().toISOString(),
		});
		const triage = vi.fn(async () => "Recorded F-1 as false positive.");
		testEnv.AUDIT = { triage };
		stubDiscord();

		const { initial, interaction } = await click(discordId, "audit:fp:F-1");

		expect(initial).toEqual({ type: 5, data: { flags: 64 } });
		expect(triage).toHaveBeenCalledWith({
			customId: "audit:fp:F-1",
			githubLogin: "maintainer",
			discordUserId: discordId,
		});
		const edit = sent.find((r) => r.method === "PATCH");
		expect(edit?.url).toContain(
			`/webhooks/test-application/${interaction.token}/messages/@original`,
		);
		expect(edit?.body).toMatchObject({
			content: "Recorded F-1 as false positive.",
			allowed_mentions: { parse: [] },
		});
	});

	test("passes no login for an unlinked member, leaving the decision to the audit service", async () => {
		const triage = vi.fn(async () => "Link your GitHub account with /link first.");
		testEnv.AUDIT = { triage };

		await click(randomDiscordId(), "audit:adv:F-1");

		expect(triage).toHaveBeenCalledWith(expect.objectContaining({ githubLogin: undefined }));
	});

	test("tells the clicker when the audit service fails", async () => {
		testEnv.AUDIT = {
			triage: async () => {
				throw new Error("down");
			},
		};

		await click(randomDiscordId(), "audit:adv:F-1");

		expect(sent.find((r) => r.method === "PATCH")?.body).toMatchObject({
			content: "Could not record that. Try again, or use the audit viewer.",
		});
	});

	test("answers at once when the audit service isn't bound", async () => {
		const { initial } = await click(randomDiscordId(), "audit:adv:F-1");

		expect(initial).toMatchObject({ type: 4, data: { content: "Audit triage isn't available." } });
	});

	test("does not forward other buttons", async () => {
		const triage = vi.fn(async () => "");
		testEnv.AUDIT = { triage };

		const { initial } = await click(randomDiscordId(), "something:else");

		expect(initial).toMatchObject({ type: 4, data: { content: "Unknown command." } });
		expect(triage).not.toHaveBeenCalled();
	});
});

async function click(discordId: string, customId: string) {
	const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
	testEnv.DISCORD_PUBLIC_KEY = toHex(
		new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
	);
	const interaction = {
		type: 3,
		id: crypto.randomUUID(),
		token: crypto.randomUUID(),
		application_id: "test-application",
		guild_id: guildId,
		member: { user: { id: discordId, username: "member" }, roles: [] },
		data: { custom_id: customId, component_type: 2 },
	};
	const body = JSON.stringify(interaction);
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = new Uint8Array(
		await crypto.subtle.sign(
			"Ed25519",
			pair.privateKey,
			new TextEncoder().encode(timestamp + body),
		),
	);
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		new Request("https://worker.test/interactions", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Signature-Ed25519": toHex(signature),
				"X-Signature-Timestamp": timestamp,
			},
			body,
		}),
		testEnv,
		ctx,
	);
	const initial: unknown = await response.json();
	await waitOnExecutionContext(ctx);
	return { initial, interaction };
}

function randomDiscordId(): string {
	return String(Math.floor(Math.random() * 1e15));
}

function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
