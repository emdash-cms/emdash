import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FleetUsageError } from "../src/errors.js";
import type { SiteResult, SiteStatus } from "../src/result.js";
import { orderSites, parseWaveSize, readSiteOrder, runWaves } from "../src/waves.js";

interface Site {
	key: string;
}

function sites(...keys: string[]): Site[] {
	return keys.map((key) => ({ key }));
}

function result(key: string, status: SiteStatus): SiteResult {
	return { key, status, steps: [] };
}

function notReached(site: Site): SiteResult {
	return { key: site.key, status: "skipped", steps: [{ name: "wave", status: "skipped" }] };
}

/** A runner whose sites end only when the test says so. */
function manualRunner() {
	const started: string[] = [];
	const finish = new Map<string, (status: SiteStatus) => void>();
	const fail = new Map<string, (error: Error) => void>();
	return {
		started,
		run(site: Site): Promise<SiteResult> {
			started.push(site.key);
			return new Promise((resolve, reject) => {
				finish.set(site.key, (status) => resolve(result(site.key, status)));
				fail.set(site.key, reject);
			});
		},
		end(key: string, status: SiteStatus = "done") {
			finish.get(key)!(status);
		},
		throw(key: string, error: Error) {
			fail.get(key)!(error);
		},
	};
}

async function settle(): Promise<void> {
	await new Promise((resolve) => setImmediate(resolve));
}

function statuses(results: SiteResult[]): string[] {
	return results.map((site) => `${site.key} ${site.status}`);
}

function usageError(action: () => unknown): FleetUsageError {
	try {
		action();
	} catch (error) {
		if (error instanceof FleetUsageError) return error;
		throw error;
	}
	throw new Error("expected a usage error");
}

describe("runWaves", () => {
	it("runs the sites in waves of the given size, in the order given", async () => {
		const waves: string[] = [];
		const run = await runWaves(sites("a", "b", "c", "d", "e"), {
			waveSize: 2,
			run: async (site, wave) => {
				waves.push(`${wave} ${site.key}`);
				return result(site.key, "done");
			},
			notReached,
		});

		expect(waves).toEqual(["1 a", "1 b", "2 c", "2 d", "3 e"]);
		expect(statuses(run.results)).toEqual(["a done", "b done", "c done", "d done", "e done"]);
		expect(run.waves).toBe(3);
		expect(run.stoppedAfter).toBeUndefined();
	});

	it("runs one site at a time without a wave size", async () => {
		const runner = manualRunner();
		const run = runWaves(sites("a", "b"), { run: runner.run, notReached });
		await settle();
		expect(runner.started).toEqual(["a"]);

		runner.end("a");
		await settle();
		expect(runner.started).toEqual(["a", "b"]);
		runner.end("b");
		expect((await run).waves).toBe(2);
	});

	it("starts a wave's sites together, and the next wave only when all of them have finished", async () => {
		const runner = manualRunner();
		const run = runWaves(sites("a", "b", "c"), { waveSize: 2, run: runner.run, notReached });
		await settle();
		expect(runner.started).toEqual(["a", "b"]);

		runner.end("a");
		await settle();
		expect(runner.started).toEqual(["a", "b"]);

		runner.end("b");
		await settle();
		expect(runner.started).toEqual(["a", "b", "c"]);
		runner.end("c");
		await run;
	});

	it.each<[SiteStatus, { stopOn?: SiteStatus[] }]>([
		["failed", {}],
		["waiting", { stopOn: ["failed", "waiting"] }],
	])(
		"lets a wave's other sites finish when one ends %s, and starts no further wave",
		async (status, stop) => {
			const runner = manualRunner();
			const run = runWaves(sites("a", "b", "c", "d", "e", "f"), {
				waveSize: 2,
				...stop,
				run: runner.run,
				notReached,
			});
			await settle();
			runner.end("a");
			runner.end("b");
			await settle();

			runner.end("c", status);
			await settle();
			expect(runner.started).toEqual(["a", "b", "c", "d"]);
			runner.end("d");

			const finished = await run;
			expect(runner.started).toEqual(["a", "b", "c", "d"]);
			expect(statuses(finished.results)).toEqual([
				"a done",
				"b done",
				`c ${status}`,
				"d done",
				"e skipped",
				"f skipped",
			]);
			expect(finished.results[4]).toEqual(notReached({ key: "e" }));
			expect(finished.waves).toBe(2);
			expect(finished.stoppedAfter).toBe(2);
		},
	);

	it("goes on after a site that was skipped", async () => {
		const run = await runWaves(sites("a", "b", "c"), {
			run: async (site) => result(site.key, site.key === "a" ? "skipped" : "done"),
			notReached,
		});

		expect(statuses(run.results)).toEqual(["a skipped", "b done", "c done"]);
		expect(run.stoppedAfter).toBeUndefined();
	});

	it("goes on after a waiting site, and stops at a failed one", async () => {
		const run = await runWaves(sites("a", "b", "c", "d"), {
			run: async (site) =>
				result(site.key, site.key === "a" ? "waiting" : site.key === "c" ? "failed" : "done"),
			notReached,
		});

		expect(statuses(run.results)).toEqual(["a waiting", "b done", "c failed", "d skipped"]);
		expect(run.stoppedAfter).toBe(3);
	});

	it("reports no stop when the site that failed was in the last wave", async () => {
		const run = await runWaves(sites("a", "b"), {
			run: async (site) => result(site.key, site.key === "b" ? "failed" : "done"),
			notReached,
		});

		expect(statuses(run.results)).toEqual(["a done", "b failed"]);
		expect(run.stoppedAfter).toBeUndefined();
	});

	it("lets a wave's other sites finish before an error thrown for one of them ends the run", async () => {
		const runner = manualRunner();
		let ended = false;
		const run = runWaves(sites("a", "b", "c"), {
			waveSize: 2,
			run: runner.run,
			notReached,
		}).finally(() => {
			ended = true;
		});
		await settle();

		runner.throw("a", new Error("the runner broke"));
		await settle();
		expect(ended).toBe(false);

		runner.end("b");
		await expect(run).rejects.toThrow("the runner broke");
		expect(runner.started).toEqual(["a", "b"]);
	});

	it("lets a wave's other sites finish when the runner throws before it returns a promise", async () => {
		const runner = manualRunner();
		let ended = false;
		const run = runWaves(sites("a", "b", "c"), {
			waveSize: 2,
			run(site) {
				if (site.key === "b") throw new Error("the runner broke");
				return runner.run(site);
			},
			notReached,
		}).finally(() => {
			ended = true;
		});
		await settle();
		expect(ended).toBe(false);

		runner.end("a");
		await expect(run).rejects.toThrow("the runner broke");
		expect(runner.started).toEqual(["a"]);
	});

	it.each([0, -1, 1.5, Number.NaN])(
		"refuses the wave size %s before any site runs",
		async (waveSize) => {
			const runner = manualRunner();
			await expect(
				runWaves(sites("a"), { waveSize, run: runner.run, notReached }),
			).rejects.toMatchObject({ name: "FleetUsageError", code: "WAVE_SIZE_INVALID" });
			expect(runner.started).toEqual([]);
		},
	);

	it("returns nothing for no sites", async () => {
		const runner = manualRunner();
		expect(await runWaves([], { run: runner.run, notReached })).toEqual({ results: [], waves: 0 });
	});
});

describe("parseWaveSize", () => {
	it("reads a whole number, and 1 when the option is missing", () => {
		expect(parseWaveSize("3")).toBe(3);
		expect(parseWaveSize(undefined)).toBe(1);
	});

	it.each(["0", "-2", "2.5", "two", "3 ", "03"])("refuses %j", (value) => {
		const error = usageError(() => parseWaveSize(value));
		expect(error.code).toBe("WAVE_SIZE_INVALID");
		expect(error.message).toContain(JSON.stringify(value));
	});
});

describe("readSiteOrder", () => {
	const fleet = {
		configPath: "/fleet/fleet.config.ts",
		sites: sites("mill", "bakery", "harbour", "lantern"),
	};
	const directories: string[] = [];

	async function orderFile(text: string): Promise<{ cwd: string; path: string }> {
		const cwd = await mkdtemp(join(tmpdir(), "emdash-fleet-order-"));
		directories.push(cwd);
		const path = join(cwd, "order.txt");
		await writeFile(path, text);
		return { cwd, path };
	}

	async function orderError(text: string): Promise<{ error: FleetUsageError; path: string }> {
		const { cwd, path } = await orderFile(text);
		try {
			await readSiteOrder(fleet, "order.txt", { cwd });
		} catch (error) {
			if (error instanceof FleetUsageError) return { error, path };
			throw error;
		}
		throw new Error("expected the order file to be refused");
	}

	afterEach(async () => {
		await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
	});

	it("reads one key per line and skips blank lines and comments", async () => {
		const { cwd } = await orderFile(
			"# canaries first\nlantern\n\n  bakery  \r\n# then the rest\nmill\n",
		);

		expect(await readSiteOrder(fleet, "order.txt", { cwd })).toEqual(["lantern", "bakery", "mill"]);
	});

	it("names the line of a key the fleet doesn't have", async () => {
		const { error, path } = await orderError("bakery\n\norchard\n");

		expect(error.code).toBe("ORDER_FILE_INVALID");
		expect(error.message).toContain(`${path}:3:`);
		expect(error.message).toContain('no site "orchard"');
	});

	it("refuses a line that holds more than a key", async () => {
		const { error, path } = await orderError("bakery # the canary\n");

		expect(error.code).toBe("ORDER_FILE_INVALID");
		expect(error.message).toContain(`${path}:1:`);
	});

	it("names both lines of a key listed twice", async () => {
		const { error, path } = await orderError("bakery\nmill\nbakery\n");

		expect(error.code).toBe("ORDER_FILE_INVALID");
		expect(error.message).toContain(`${path}:3:`);
		expect(error.message).toContain("line 1");
	});

	it("stops at a file that doesn't exist", async () => {
		const { cwd } = await orderFile("");

		await expect(readSiteOrder(fleet, "missing.txt", { cwd })).rejects.toMatchObject({
			name: "FleetUsageError",
			code: "ORDER_FILE_UNREADABLE",
			message: expect.stringContaining(join(cwd, "missing.txt")),
		});
	});
});

describe("orderSites", () => {
	const selected = sites("mill", "bakery", "harbour", "lantern");

	function ordered(order: string[]): string[] {
		return orderSites(selected, order).map((site) => site.key);
	}

	it("puts the named sites first, in the file's order, and keeps the others as they were", () => {
		expect(ordered(["lantern", "bakery"])).toEqual(["lantern", "bakery", "mill", "harbour"]);
	});

	it("ignores a key that isn't among the selected sites", () => {
		expect(ordered(["orchard", "harbour"])).toEqual(["harbour", "mill", "bakery", "lantern"]);
	});

	it("keeps the sites as they were for an empty order", () => {
		expect(ordered([])).toEqual(["mill", "bakery", "harbour", "lantern"]);
	});
});
