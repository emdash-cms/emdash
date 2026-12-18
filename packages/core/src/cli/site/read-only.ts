/**
 * `emdash site read-only`: turn read-only mode on or off and report it.
 */

import type { EmDashClient, ReadOnlyStatus } from "../../client/index.js";
import { SiteTransferCliError, sleepFor, withRetry, type TransferRuntime } from "./shared.js";

type ReadOnlyClient = Pick<EmDashClient, "readOnlyStatus" | "readOnlyEnable" | "readOnlyDisable">;

const SETTLE_POLL_MS = 2000;
const SETTLE_NOTICE_MS = 10_000;

/**
 * Turn the mode on and return once every write transaction older than the
 * switch has ended, so a backup or export taken next misses nothing.
 */
export async function turnReadOnlyOn(
	client: ReadOnlyClient,
	message: string | null,
	runtime: TransferRuntime,
): Promise<ReadOnlyStatus> {
	let status = await withRetry(runtime, "Turning read-only mode on", () =>
		client.readOnlyEnable(message),
	);
	let lastNotice = Number.NEGATIVE_INFINITY;
	while (status.enabled && !status.settled) {
		if (Date.now() - lastNotice >= SETTLE_NOTICE_MS) {
			runtime.reporter.info("Waiting for writes that started before read-only mode to finish");
			lastNotice = Date.now();
		}
		await sleepFor(runtime, SETTLE_POLL_MS);
		status = await withRetry(runtime, "Checking read-only mode", () => client.readOnlyStatus());
	}
	if (!status.enabled) {
		throw new SiteTransferCliError(
			"READ_ONLY_TURNED_OFF",
			"Read-only mode was turned off before earlier writes finished.",
		);
	}
	return status;
}

export function turnReadOnlyOff(
	client: ReadOnlyClient,
	runtime: TransferRuntime,
): Promise<ReadOnlyStatus> {
	return withRetry(runtime, "Turning read-only mode off", () => client.readOnlyDisable());
}

export function readOnlyStatus(
	client: ReadOnlyClient,
	runtime: TransferRuntime,
): Promise<ReadOnlyStatus> {
	return withRetry(runtime, "Checking read-only mode", () => client.readOnlyStatus());
}
