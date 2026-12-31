// The changes made to a control's chips: what Undo takes back, and the names on their way to
// being values.

import * as React from "react";
import { flushSync } from "react-dom";

import { useStableCallback } from "../../lib/hooks.js";
import { termExactMatches } from "../../lib/taxonomy-match.js";
import type { TokenCreate, TokenOption } from "./TokenField.js";

/** A change to the chosen ids. `moved` is the one that only changed its place. */
interface Change {
	from: readonly string[];
	to: readonly string[];
	moved?: string;
	/** The automatic values that the first one chosen joined. */
	joined?: readonly string[];
}

/** A name on its way to being a value, shown as a chip until then. */
interface Pending {
	readonly key: number;
	readonly name: string;
	/** Where it's created. Without one, it's looked up first. */
	readonly place: TokenCreate | undefined;
	/** The only group it's for, or null for all of them. */
	readonly group: string | null;
	/** Taken back before it arrived. */
	dropped: boolean;
	/** The new value's id, once it exists. */
	id?: string;
	/** Its arrival among the chips. */
	change?: Change;
}

export type PendingToken = Readonly<Pick<Pending, "key" | "name" | "place" | "group">>;

/** What one action did, which one Undo takes back. */
type Step = (Change | Pending)[];

/** What one action adds. */
export interface TokenAddition {
	/** Values to choose. */
	ids?: readonly string[];
	/** Names to create in `place`, or to look up in `group` when there is none. */
	names?: readonly string[];
	place?: TokenCreate;
	/** By `TokenGroup.id`, or null for every group. */
	group?: string | null;
}

/** Puts `id` in `list` beside the neighbour it has in `like`: the one before it, if that's there. */
export function placeLike(list: readonly string[], id: string, like: readonly string[]): string[] {
	const at = like.indexOf(id);
	const previous = like.slice(0, at).findLast((other) => list.includes(other));
	if (previous !== undefined) return list.toSpliced(list.indexOf(previous) + 1, 0, id);
	const next = like.slice(at + 1).find((other) => list.includes(other));
	return list.toSpliced(next === undefined ? list.length : list.indexOf(next), 0, id);
}

/** Makes `change` on `current`, leaving whatever else changed since it was first made alone. */
function applyChange({ from, to, moved }: Change, current: readonly string[]): string[] {
	let next = current.filter((id) => id !== moved && (to.includes(id) || !from.includes(id)));
	for (const id of to) {
		const placed = id === moved ? current.includes(id) : !from.includes(id) && !next.includes(id);
		if (placed) next = placeLike(next, id, to);
	}
	return next;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((id, index) => id === b[index]);
}

export interface TokenChangesOptions {
	tokens: readonly TokenOption[];
	/** Values shown before the first one is chosen, which it joins. */
	automatic: readonly string[];
	onChange: (ids: string[]) => void;
	/**
	 * What a name turns out to add, which only counts while `wanted` still says so: Undo can take it
	 * back meanwhile. It rejects with why it can't be told, as a failure to add it.
	 */
	lookUp: (
		pending: Readonly<Pick<Pending, "name" | "group">>,
		wanted: () => boolean,
	) => Promise<TokenAddition>;
	/** After a change made here shows, with the names of what it removed. */
	onChanged: (change: { added: readonly TokenOption[]; removed: readonly string[] }) => void;
	/** After a change made elsewhere shows, such as a failed save that took one back. */
	onChangedElsewhere: () => void;
	onMoved: (id: string, ids: readonly string[]) => void;
	onAdding: (entries: readonly PendingToken[]) => void;
	onAddFailed: (pending: PendingToken, error: unknown) => void;
}

export function useTokenChanges({
	tokens,
	automatic,
	onChange,
	lookUp,
	onChanged,
	onChangedElsewhere,
	onMoved,
	onAdding,
	onAddFailed,
}: TokenChangesOptions) {
	const ids = React.useMemo(() => tokens.map((token) => token.id), [tokens]);
	const [pending, setPending] = React.useState<readonly PendingToken[]>([]);
	const historyRef = React.useRef({ done: [] as Step[], undone: [] as Step[] });
	const queueRef = React.useRef<Pending[]>([]);
	const runningRef = React.useRef<Pending | null>(null);
	/** New values expected among the chips, by id. */
	const arrivingRef = React.useRef(new Map<string, Pending>());
	const lastKeyRef = React.useRef(0);
	/** Set when the next change to show was made here, with the names it took back along the way. */
	const localRef = React.useRef<{ dropped: string[] } | null>(null);
	const failed = useStableCallback(onAddFailed);
	const answerTo = useStableCallback(lookUp);

	const hide = (entry: Pending) =>
		setPending((shown) =>
			shown.includes(entry) ? shown.filter((other) => other !== entry) : shown,
		);

	const shownRef = React.useRef({ tokens, automatic });
	React.useLayoutEffect(() => {
		const before = shownRef.current;
		shownRef.current = { tokens, automatic };
		if (
			before.tokens === tokens ||
			sameIds(
				before.tokens.map(({ id }) => id),
				ids,
			)
		)
			return;
		const local = localRef.current;
		localRef.current = null;
		const had = new Set([...before.automatic, ...before.tokens.map(({ id }) => id)]);
		const has = new Set([...automatic, ...ids]);
		const added = tokens.filter((token) => !had.has(token.id));
		const removed = before.tokens.filter((token) => !has.has(token.id));
		if (added.length + removed.length === 0) return;
		let arrived = false;
		for (const { id } of added) {
			const entry = arrivingRef.current.get(id);
			if (!entry) continue;
			arrivingRef.current.delete(id);
			entry.change = { from: ids.filter((other) => other !== id), to: ids };
			hide(entry);
			arrived = true;
		}
		if (!local && !arrived) {
			onChangedElsewhere();
			return;
		}
		onChanged({
			added,
			removed: [...removed.map(({ label }) => label), ...(local?.dropped ?? [])],
		});
	});

	const commit = (next: string[], moved?: string, dropped: string[] = []) => {
		localRef.current = moved === undefined ? { dropped } : null;
		onChange(next);
	};

	/** Chooses `next`, and returns the change it is or null for none. */
	const choose = (next: readonly string[], moved?: string): Change | null => {
		const kept = next.length > 0 ? automatic.filter((id) => !next.includes(id)) : [];
		const to = [...kept, ...next];
		if (sameIds(to, ids)) return null;
		commit(to, moved);
		return { from: ids, to, moved, joined: kept };
	};

	const record = (step: Step) => {
		if (step.length === 0) return;
		historyRef.current.done.push(step);
		historyRef.current.undone = [];
	};

	const change = useStableCallback((next: string[], moved?: string) => {
		const made = choose(next, moved);
		if (made) record([made]);
	});

	/** Starts an addition and returns the step it is. It takes the place of `found`, whose lookup it answers. */
	const begin = useStableCallback(
		({ ids: more = [], names = [], place, group = null }: TokenAddition, found?: Pending): Step => {
			const missing = more.filter((id) => !ids.includes(id));
			const made = missing.length > 0 ? choose([...ids, ...missing]) : null;
			const running = runningRef.current;
			const entries = names.map((name, index): Pending => {
				// Asked for again after Undo took it back on its way: that one will do.
				if (
					running?.dropped &&
					running.place &&
					running.place.id === place?.id &&
					termExactMatches({ label: name }, running.name)
				) {
					running.dropped = false;
					return running;
				}
				const key = index === 0 && found ? found.key : ++lastKeyRef.current;
				return { key, name, place, group: place?.id ?? group, dropped: false };
			});
			const queued = entries.filter((entry) => entry !== running);
			if (found) {
				queueRef.current.unshift(...queued);
				setPending((shown) => shown.flatMap((other) => (other === found ? entries : other)));
			} else {
				queueRef.current.push(...queued);
				setPending((shown) => [...shown, ...entries]);
			}
			return made ? [made, ...entries] : entries;
		},
	);

	/** Puts what became of `entry` in the step it was part of. */
	const settle = (entry: Pending, parts: Step) => {
		for (const step of [...historyRef.current.done, ...historyRef.current.undone]) {
			const at = step.indexOf(entry);
			if (at !== -1) step.splice(at, 1, ...parts);
		}
	};

	/** Closing or reloading the tab would lose the names on their way without a word, so it asks first. */
	const askBeforeUnload = (event: BeforeUnloadEvent) => {
		const waiting = [runningRef.current, ...queueRef.current];
		if (waiting.some((entry) => entry && !entry.dropped)) event.preventDefault();
	};

	/**
	 * Looks up and creates what's waiting, one at a time so the chips keep the order they were typed
	 * in. It goes on after the control unmounts.
	 */
	const run = async () => {
		if (runningRef.current) return;
		window.addEventListener("beforeunload", askBeforeUnload);
		for (let next = queueRef.current.shift(); next; next = queueRef.current.shift()) {
			const entry = next;
			runningRef.current = entry;
			try {
				if (entry.place) {
					// oxlint-disable-next-line no-await-in-loop -- one at a time
					await entry.place.create(entry.name, (id) => {
						entry.id = id;
						if (!entry.dropped) arrivingRef.current.set(id, entry);
						return !entry.dropped;
					});
				} else {
					// oxlint-disable-next-line no-await-in-loop -- one at a time
					const addition = await answerTo(entry, () => !entry.dropped);
					// The next name adds to what this one leaves, so that has to show first.
					if (!entry.dropped)
						settle(
							entry,
							flushSync(() => begin(addition, entry)),
						);
				}
			} catch (error) {
				settle(entry, []);
				if (!entry.dropped) failed(entry, error);
			}
			runningRef.current = null;
			hide(entry);
		}
		window.removeEventListener("beforeunload", askBeforeUnload);
	};

	/** Adds values as one step. */
	const add = useStableCallback((addition: TokenAddition) => {
		const parts = begin(addition);
		record(parts);
		const entries = parts.filter((part) => "key" in part);
		if (entries.length > 0) onAdding(entries);
		void run();
	});

	/** Takes back a name that hasn't arrived, or asks for it again. False when it isn't on its way. */
	const toggle = (entry: Pending, undo: boolean): boolean => {
		const running = entry === runningRef.current;
		if (undo) {
			if (!running && !queueRef.current.includes(entry)) return false;
			queueRef.current = queueRef.current.filter((other) => other !== entry);
			hide(entry);
		} else {
			if (!running) queueRef.current.push(entry);
			setPending((shown) => [...shown, entry]);
		}
		entry.dropped = undo;
		return true;
	};

	/** Skips the steps that no longer show, such as one whose save failed. */
	const step = (undo: boolean) => {
		const { done, undone } = historyRef.current;
		const [source, target] = undo ? [done, undone] : [undone, done];
		for (let parts = source.pop(); parts; parts = source.pop()) {
			const entries: Pending[] = [];
			const changes: Change[] = [];
			for (const part of parts) {
				if (!("key" in part)) changes.push(part);
				else if (part.change) changes.push(part.change);
				else if (undo || part.id === undefined) {
					if (toggle(part, undo)) entries.push(part);
				} else {
					// Created after Undo took it back, so it only has to be chosen.
					part.change = { from: ids, to: [...ids, part.id] };
					changes.push(part.change);
				}
			}
			let next = undo
				? changes.reduceRight(
						(shown, { from, to, moved }) => applyChange({ from: to, to: from, moved }, shown),
						ids,
					)
				: changes.reduce((shown, made) => applyChange(made, shown), ids);
			// Automatic values come and go with the first one chosen, not with one beside others.
			if ((undo ? next : ids).length > 0) {
				for (const id of changes.flatMap(({ joined = [] }) => joined)) {
					if (ids.includes(id) === next.includes(id)) continue;
					next = ids.includes(id) ? placeLike(next, id, ids) : next.filter((other) => other !== id);
				}
			}
			const changed = !sameIds(next, ids);
			if (!changed && entries.length === 0) continue;
			target.push(parts);
			const moved = changes.at(-1)?.moved;
			const dropped = undo ? entries.map(({ name }) => name) : [];
			if (changed) commit(next, moved, dropped);
			else if (undo) onChanged({ added: [], removed: dropped });
			if (moved !== undefined) onMoved(moved, next);
			if (!undo && entries.length > 0) {
				onAdding(entries);
				void run();
			}
			return;
		}
	};

	return {
		ids,
		pending,
		change,
		add,
		undo: () => step(true),
		redo: () => step(false),
	};
}
