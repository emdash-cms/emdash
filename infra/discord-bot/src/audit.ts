import { WorkerEntrypoint } from "cloudflare:workers";

import { discordRequest } from "./discord.js";

// A private audit service, bound as AUDIT, posts each run's new findings through the bot so that the
// messages can carry triage buttons. The bot stores nothing about them: it forwards button clicks to
// the service with the clicker's linked GitHub login, and the service decides who may triage.

const DISCORD_API = "https://discord.com/api/v10";
export const AUDIT_PREFIX = "audit:";
const MAX_CONTENT = 2000;
const MAX_BUTTONS = 5;
const MAX_FINDINGS = 50;
const MAX_RATE_LIMIT_RETRIES = 5;
const MAX_RETRY_AFTER_SECONDS = 10;

export interface AuditPost {
	header: string;
	threadName: string;
	findings: { content: string; buttons: { label: string; customId: string }[] }[];
}

/** The service's side: records the decision a button names and returns the text to show the clicker. */
export interface AuditTriage {
	triage(click: { customId: string; githubLogin?: string; discordUserId: string }): Promise<string>;
}

export function isAuditButton(customId: string | undefined): customId is string {
	return customId !== undefined && customId.startsWith(AUDIT_PREFIX) && customId.length <= 100;
}

/** Optional until the audit service is deployed; then bind AUDIT to its triage entrypoint and set the channel. */
export type AuditEnv = Env & { AUDIT?: AuditTriage; AUDIT_CHANNEL_ID?: string };

function validate(post: AuditPost): void {
	const tooLong = (text: string) => text.length === 0 || text.length > MAX_CONTENT;
	if (tooLong(post.header) || post.threadName.length === 0 || post.threadName.length > 100) {
		throw new Error("bad audit post");
	}
	if (post.findings.length > MAX_FINDINGS) throw new Error("too many findings in one post");
	for (const finding of post.findings) {
		if (tooLong(finding.content) || finding.buttons.length > MAX_BUTTONS) {
			throw new Error("bad audit finding");
		}
		for (const button of finding.buttons) {
			if (
				!isAuditButton(button.customId) ||
				button.label.length === 0 ||
				button.label.length > 80
			) {
				throw new Error("bad audit button");
			}
		}
	}
}

export class AuditMessages extends WorkerEntrypoint<AuditEnv> {
	/** Posts the header in the audit channel, then one message per finding in a thread on it. */
	async postRun(post: AuditPost): Promise<void> {
		validate(post);
		const channel = this.env.AUDIT_CHANNEL_ID;
		if (!channel) throw new Error("AUDIT_CHANNEL_ID is not set");
		const headers = {
			Authorization: `Bot ${this.env.DISCORD_BOT_TOKEN}`,
			"Content-Type": "application/json",
		};
		const send = async <T>(url: string, body: unknown): Promise<T> => {
			for (let attempt = 0; ; attempt++) {
				const result = await discordRequest<{ value: T } | { retryAfter: number }>(
					url,
					{ method: "POST", headers, body: JSON.stringify(body) },
					async (res) => {
						if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
							const { retry_after } = await res.json<{ retry_after?: number }>();
							return { retryAfter: Math.min(retry_after ?? 1, MAX_RETRY_AFTER_SECONDS) };
						}
						if (!res.ok) throw new Error(`Discord answered ${res.status}`);
						return { value: await res.json<T>() };
					},
				);
				if ("value" in result) return result.value;
				await scheduler.wait(result.retryAfter * 1000);
			}
		};
		const noMentions = { allowed_mentions: { parse: [] }, flags: 4 };

		const header = await send<{ id: string }>(`${DISCORD_API}/channels/${channel}/messages`, {
			content: post.header,
			...noMentions,
		});
		const thread = await send<{ id: string }>(
			`${DISCORD_API}/channels/${channel}/messages/${header.id}/threads`,
			{ name: post.threadName, auto_archive_duration: 10080 },
		);
		for (const finding of post.findings) {
			await send(`${DISCORD_API}/channels/${thread.id}/messages`, {
				content: finding.content,
				...noMentions,
				components: [
					{
						type: 1,
						components: finding.buttons.map((button) => ({
							type: 2,
							style: 2,
							label: button.label,
							custom_id: button.customId,
						})),
					},
				],
			});
		}
	}
}
