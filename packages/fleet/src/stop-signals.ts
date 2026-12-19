const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const stops = new Set<() => void>();

function stopAll(signal: NodeJS.Signals): void {
	const stopping = [...stops];
	stops.clear();
	// Left in place, the listener would catch the signal that is passed on below.
	for (const name of STOP_SIGNALS) process.removeListener(name, stopAll);
	const failures: unknown[] = [];
	for (const stop of stopping) {
		try {
			stop();
		} catch (error) {
			failures.push(error);
		}
	}
	process.kill(process.pid, signal);
	if (failures.length > 0) {
		throw new AggregateError(failures, `Stopping on ${signal} failed for a running process.`);
	}
}

/**
 * Calls `stop` when this process gets SIGINT, SIGTERM or SIGHUP, then passes
 * the signal on, once for all the callbacks that are registered. The process
 * listens with one listener per signal, however many callbacks there are. A
 * callback that throws doesn't keep the others from running: their errors are
 * thrown together after the signal is passed on. Returns the function that
 * ends the registration: call it when the work that `stop` ends has finished.
 */
export function onStopSignal(stop: () => void): () => void {
	if (stops.size === 0) for (const name of STOP_SIGNALS) process.on(name, stopAll);
	stops.add(stop);
	return () => {
		if (stops.delete(stop) && stops.size === 0) {
			for (const name of STOP_SIGNALS) process.removeListener(name, stopAll);
		}
	};
}
