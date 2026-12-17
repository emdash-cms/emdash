import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { FleetUsageError } from "./errors.js";
import type { SiteResult, SiteStatus } from "./result.js";

export const DEFAULT_WAVE_SIZE = 1;

const DEFAULT_STOP_ON: readonly SiteStatus[] = ["failed", "waiting"];
const WAVE_SIZE_PATTERN = /^[1-9]\d{0,5}$/;
const LINE_BREAK_PATTERN = /\r?\n/;

export interface WaveOptions<Site, Result extends SiteResult> {
	/** How many sites run at the same time. Default: 1. */
	waveSize?: number;
	/** Changes one site and reports how it ended. `wave` counts from 1. */
	run(site: Site, wave: number): Promise<Result>;
	/** The result of a site that no wave reached. */
	notReached(site: Site): Result;
	/** A site that ends with one of these keeps further waves from starting. Default: `failed` and `waiting`. */
	stopOn?: readonly SiteStatus[];
}

export interface WaveRun<Result extends SiteResult> {
	/** One result per site, in the order the sites were given. */
	results: Result[];
	/** How many waves started. */
	waves: number;
	/** The last wave that ran, when it kept later sites from running. */
	stoppedAfter?: number;
}

/**
 * Runs the sites in waves, one wave after another. Every site of a wave
 * starts together and runs to its end, whatever the others do. Once a site
 * ends with a status in `stopOn`, no further wave starts, and the sites that
 * weren't reached get `notReached`.
 */
export async function runWaves<Site, Result extends SiteResult>(
	sites: readonly Site[],
	options: WaveOptions<Site, Result>,
): Promise<WaveRun<Result>> {
	const waveSize = options.waveSize ?? DEFAULT_WAVE_SIZE;
	if (!Number.isInteger(waveSize) || waveSize < 1) {
		throw new FleetUsageError(
			"WAVE_SIZE_INVALID",
			"The wave size must be a whole number of 1 or more.",
		);
	}
	const stopOn = options.stopOn ?? DEFAULT_STOP_ON;

	const results: Result[] = [];
	let waves = 0;
	for (let start = 0; start < sites.length; start += waveSize) {
		const wave = ++waves;
		// oxlint-disable-next-line no-await-in-loop -- a wave starts only after the one before it has finished
		const settled = await Promise.allSettled(
			sites.slice(start, start + waveSize).map(async (site) => options.run(site, wave)),
		);
		for (const outcome of settled) {
			if (outcome.status === "rejected") throw outcome.reason;
			results.push(outcome.value);
		}
		const rest = sites.slice(start + waveSize);
		const stopped = settled.some(
			(outcome) => outcome.status === "fulfilled" && stopOn.includes(outcome.value.status),
		);
		if (stopped && rest.length > 0) {
			results.push(...rest.map((site) => options.notReached(site)));
			return { results, waves, stoppedAfter: wave };
		}
	}
	return { results, waves };
}

/** Reads `--wave-size`. */
export function parseWaveSize(value: string | undefined): number {
	if (value === undefined) return DEFAULT_WAVE_SIZE;
	if (!WAVE_SIZE_PATTERN.test(value)) {
		throw new FleetUsageError(
			"WAVE_SIZE_INVALID",
			`--wave-size must be a whole number of 1 or more, not "${value}".`,
		);
	}
	return Number(value);
}

export interface ReadSiteOrderOptions {
	/** Default: `process.cwd()`. */
	cwd?: string;
}

/**
 * Reads an order file: one site key per line, with blank lines and lines that
 * start with `#` skipped. Stops at a key the fleet doesn't have and at a key
 * listed twice.
 */
export async function readSiteOrder(
	fleet: { configPath: string; sites: readonly { key: string }[] },
	file: string,
	options: ReadSiteOrderOptions = {},
): Promise<string[]> {
	const path = resolve(options.cwd ?? process.cwd(), file);
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new FleetUsageError("ORDER_FILE_UNREADABLE", `Couldn't read ${path}: ${reason}`, {
			cause: error,
		});
	}

	const known = new Set(fleet.sites.map((site) => site.key));
	const lines = new Map<string, number>();
	for (const [index, raw] of text.split(LINE_BREAK_PATTERN).entries()) {
		const key = raw.trim();
		if (key === "" || key.startsWith("#")) continue;
		const line = index + 1;
		if (!known.has(key)) {
			throw new FleetUsageError(
				"ORDER_FILE_INVALID",
				`${path}:${line}: ${fleet.configPath} has no site "${key}". An order file has one site key per line.`,
			);
		}
		const first = lines.get(key);
		if (first !== undefined) {
			throw new FleetUsageError(
				"ORDER_FILE_INVALID",
				`${path}:${line}: "${key}" is already on line ${first}.`,
			);
		}
		lines.set(key, line);
	}
	return [...lines.keys()];
}

/**
 * Puts the sites that `order` names first, in its order, and leaves the others
 * after them as they were. Keys in `order` that aren't among the sites are
 * ignored.
 */
export function orderSites<Site extends { key: string }>(
	sites: readonly Site[],
	order: readonly string[],
): Site[] {
	const position = new Map(order.map((key, index) => [key, index]));
	const named = sites
		.filter((site) => position.has(site.key))
		.toSorted((a, b) => position.get(a.key)! - position.get(b.key)!);
	return [...named, ...sites.filter((site) => !position.has(site.key))];
}
