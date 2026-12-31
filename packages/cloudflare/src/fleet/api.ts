import { FleetProviderError } from "@emdash-cms/fleet";

const API_BASE = "https://api.cloudflare.com/client/v4";
const MAX_ERROR_LENGTH = 500;
/** How much of a cut message comes from its end, where Cloudflare says what to do. */
const ERROR_END_LENGTH = 200;
/** A shorter wait goes unmentioned. */
const ANNOUNCED_WAIT_MS = 5_000;
const RATELIMIT_REMAINING_PATTERN = /;\s*r=(\d+)/;
const RATELIMIT_RESET_PATTERN = /;\s*t=(\d+)/;

export interface RequestBudget {
	/** How many requests the provider sends within one window. */
	requests: number;
	windowSeconds: number;
}

/**
 * Cloudflare allows 1,200 requests per five minutes per user, across the
 * dashboard and every token. The rest is left to Wrangler and to other tools.
 */
export const DEFAULT_REQUEST_BUDGET: RequestBudget = { requests: 1100, windowSeconds: 300 };

export interface ApiDependencies {
	fetch: typeof globalThis.fetch;
	now: () => number;
	sleep: (milliseconds: number) => Promise<void>;
	/** Tells the operator why nothing happens for a while. */
	notify?: (line: string) => void;
}

export interface ApiCall {
	method: "GET" | "POST" | "PUT" | "DELETE";
	/** Below `/client/v4`, starting with `/`. */
	path: string;
	query?: Record<string, string | number | undefined>;
	body?: unknown;
}

export interface ApiResult<Result> {
	result: Result;
	/** `result_info` of a paginated list. */
	info: Record<string, unknown> | undefined;
}

/** A request the Cloudflare API answered with an error. */
export class CloudflareApiError extends FleetProviderError {
	constructor(
		message: string,
		readonly status: number,
		/** The `code` of each entry in the response's `errors`. */
		readonly codes: number[],
		/** The response's `errors` as text, without the request. */
		readonly detail: string,
	) {
		super("PLATFORM_ERROR", message);
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Cuts the middle out of a text that is longer than a message can carry. Takes redacted text: a cut can halve a secret. */
export function shortened(text: string): string {
	return text.length > MAX_ERROR_LENGTH
		? `${text.slice(0, MAX_ERROR_LENGTH - ERROR_END_LENGTH)}...${text.slice(-ERROR_END_LENGTH)}`
		: text;
}

function describe(call: ApiCall): string {
	return `${call.method} ${call.path}`;
}

/**
 * Sends the provider's requests to the Cloudflare API and keeps them within
 * the request budget. Every request the provider makes goes through `fetch`
 * here, the D1 queries and R2 uploads included.
 */
export class CloudflareApi {
	readonly #token: string;
	readonly #budget: RequestBudget;
	readonly #dependencies: ApiDependencies;
	/** When each counted request was sent, oldest first. */
	readonly #sent: number[] = [];
	#blockedUntil = 0;
	/** The end of the wait that was announced last. */
	#announcedUntil = 0;
	#refused: FleetProviderError | undefined;

	constructor(token: string, budget: RequestBudget, dependencies: ApiDependencies) {
		this.#token = token;
		this.#budget = budget;
		this.#dependencies = dependencies;
	}

	redact(text: string): string {
		let redacted = text.replaceAll(this.#token, "[redacted]");
		// `fetch` quotes a header value it refuses without the whitespace at its ends.
		const trimmed = this.#token.trim();
		if (trimmed) redacted = redacted.replaceAll(trimmed, "[redacted]");
		return redacted;
	}

	/**
	 * Waits until `count` more requests fit into the budget, then counts them
	 * as sent. A process that sends its own requests with the same token, such
	 * as `emdash migrate`, is accounted for this way before it starts.
	 */
	async reserve(count = 1): Promise<void> {
		const { now, sleep, notify } = this.#dependencies;
		const windowMs = this.#budget.windowSeconds * 1000;
		const wanted = Math.min(count, this.#budget.requests);
		while (true) {
			const time = now();
			while (this.#sent.length > 0 && this.#sent[0]! <= time - windowMs) this.#sent.shift();
			const overBy = this.#sent.length + wanted - this.#budget.requests;
			const budgetFreeAt = overBy > 0 ? this.#sent[overBy - 1]! + windowMs : time;
			const freeAt = Math.max(budgetFreeAt, this.#blockedUntil);
			if (freeAt <= time) break;
			// Sites that are worked on at once wait at once: only a wait that ends later is news.
			if (freeAt - Math.max(time, this.#announcedUntil) >= ANNOUNCED_WAIT_MS) {
				this.#announcedUntil = freeAt;
				notify?.(
					`waiting ${Math.ceil((freeAt - time) / 1000)} seconds to stay within Cloudflare's API rate limit`,
				);
			}
			// oxlint-disable-next-line no-await-in-loop -- waits for the budget, then checks it again
			await sleep(freeAt - time);
		}
		const time = now();
		for (let index = 0; index < wanted; index++) this.#sent.push(time);
	}

	/** How long a request can wait for the budget before it is sent. */
	get longestWaitMs(): number {
		return this.#budget.windowSeconds * 1000;
	}

	/** A `fetch` that counts against the budget and remembers a refused request. */
	readonly fetch: typeof globalThis.fetch = async (input, init) => {
		await this.reserve();
		return this.#send(input, init);
	};

	/** Sends a request that is already counted. `fetch` says only "fetch failed" and keeps why in the error's cause. */
	async #send(...request: Parameters<typeof globalThis.fetch>): Promise<Response> {
		let response: Response;
		try {
			response = await this.#dependencies.fetch(...request);
		} catch (error) {
			const cause = error instanceof TypeError ? error.cause : undefined;
			if (!(cause instanceof Error)) throw error;
			const why = "code" in cause && typeof cause.code === "string" ? cause.code : cause.message;
			throw new TypeError(`fetch failed (${why})`, { cause: error });
		}
		this.#observe(response);
		return response;
	}

	/**
	 * A `fetch` that gives each request `timeoutMs` from the moment it is sent,
	 * for a caller whose own timeout would run out during the wait for the budget.
	 */
	fetchWithin(timeoutMs: number): typeof globalThis.fetch {
		return async (input, init) => {
			await this.reserve();
			const timeout = AbortSignal.timeout(timeoutMs);
			return this.#send(input, {
				...init,
				signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
			});
		};
	}

	#observe(response: Response): void {
		const limit = response.headers.get("ratelimit");
		if (limit && RATELIMIT_REMAINING_PATTERN.exec(limit)?.[1] === "0") {
			const reset = Number(RATELIMIT_RESET_PATTERN.exec(limit)?.[1] ?? 0);
			this.#blockedUntil = this.#dependencies.now() + reset * 1000;
		}
		if (response.status === 429) {
			const header = Number(response.headers.get("retry-after"));
			const retryAfterSeconds =
				Number.isFinite(header) && header > 0 ? Math.ceil(header) : undefined;
			this.#blockedUntil = Math.max(
				this.#blockedUntil,
				this.#dependencies.now() + (retryAfterSeconds ?? 0) * 1000,
			);
			this.#refused = new FleetProviderError(
				"RATE_LIMITED",
				`Cloudflare refused a request because the API's rate limit is used up (1,200 requests per five minutes per user). ${
					retryAfterSeconds === undefined
						? "Run the command again in five minutes."
						: `Run the command again in ${retryAfterSeconds} seconds.`
				}`,
				{ retryAfterSeconds },
			);
		}
	}

	/** The error for a call that got no answer. */
	unanswered(call: ApiCall, error: unknown): FleetProviderError {
		return new FleetProviderError(
			"PLATFORM_ERROR",
			shortened(
				this.redact(
					`Cloudflare API ${describe(call)} got no answer: ${error instanceof Error ? error.message : String(error)}`,
				),
			),
		);
	}

	/** The rate limit error of a request since the last call, if one was refused. */
	takeRefusal(): FleetProviderError | undefined {
		const refused = this.#refused;
		this.#refused = undefined;
		return refused;
	}

	/** Sends a call and returns its `result`. A 429 is never sent again. */
	async request<Result = unknown>(call: ApiCall): Promise<ApiResult<Result>>;
	async request<Result = unknown>(
		call: ApiCall,
		handling: { notFound: "null" },
	): Promise<ApiResult<Result> | null>;
	async request<Result = unknown>(
		call: ApiCall,
		handling?: { notFound: "null" },
	): Promise<ApiResult<Result> | null> {
		const url = new URL(`${API_BASE}${call.path}`);
		for (const [name, value] of Object.entries(call.query ?? {})) {
			if (value !== undefined) url.searchParams.set(name, String(value));
		}
		let response: Response;
		try {
			response = await this.fetch(url, {
				method: call.method,
				headers: {
					authorization: `Bearer ${this.#token}`,
					...(call.body === undefined ? {} : { "content-type": "application/json" }),
				},
				body: call.body === undefined ? undefined : JSON.stringify(call.body),
				redirect: "error",
			});
		} catch (error) {
			throw this.unanswered(call, error);
		}
		const refused = this.takeRefusal();
		if (refused) {
			await response.body?.cancel();
			throw refused;
		}
		if (response.status === 404 && handling?.notFound === "null") {
			await response.body?.cancel();
			return null;
		}
		// Some calls, such as deleting a custom domain, succeed with 204 and no envelope.
		if (response.status === 204) {
			await response.body?.cancel();
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a 204 has no result to validate
			return { result: undefined as Result, info: undefined };
		}
		let envelope: unknown;
		try {
			envelope = await response.json();
		} catch {
			envelope = undefined;
		}
		if (!response.ok || !isRecord(envelope) || envelope.success !== true) {
			const errors = isRecord(envelope) && Array.isArray(envelope.errors) ? envelope.errors : [];
			const details = errors.filter(isRecord);
			const text = details
				.map((error) =>
					[error.code, error.message]
						.filter((part) => typeof part === "number" || typeof part === "string")
						.join(" "),
				)
				.filter(Boolean)
				.join("; ");
			throw new CloudflareApiError(
				shortened(
					this.redact(
						`Cloudflare API ${describe(call)} failed with HTTP ${response.status}${text ? `: ${text}` : ""}`,
					),
				),
				response.status,
				details.map((error) => Number(error.code)).filter(Number.isFinite),
				this.redact(text),
			);
		}
		return {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each caller validates the fields it reads
			result: envelope.result as Result,
			info: isRecord(envelope.result_info) ? envelope.result_info : undefined,
		};
	}

	/**
	 * Every item of a list that pages with `page` and `per_page`. A response
	 * without `result_info` counts as the whole list, because an endpoint that
	 * doesn't page answers every `page` with the same items.
	 */
	async list(call: ApiCall, perPage = 100): Promise<unknown[]> {
		const items: unknown[] = [];
		for (let page = 1; ; page++) {
			// oxlint-disable-next-line no-await-in-loop -- pages are read in order
			const { result, info } = await this.request({
				...call,
				query: { ...call.query, page, per_page: perPage },
			});
			if (!Array.isArray(result) || result.length === 0) break;
			items.push(...result);
			const totalPages = Number(info?.total_pages);
			const totalCount = Number(info?.total_count);
			if (Number.isFinite(totalPages) ? page >= totalPages : !(items.length < totalCount)) break;
		}
		return items;
	}
}
