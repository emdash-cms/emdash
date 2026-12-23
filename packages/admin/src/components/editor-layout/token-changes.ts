// The changes made to a control's chips: what Undo takes back, and the values on their way to
// being created.

import * as React from "react";

import { useStableCallback } from "../../lib/hooks.js";
import { termExactMatches } from "../../lib/taxonomy-match.js";
import type { TokenCreate, TokenOption } from "./TokenField.js";

/** A change to the chosen ids. `moved` is the one that only changed its place. */
interface Change {
	from: readonly string[];
	to: readonly string[];
	moved?: string;
}

/** A name on its way to being a value, shown as a chip until then. */
interface Creation {
	readonly key: number;
	readonly name: string;
	readonly place: TokenCreate;
	sent: boolean;
	/** Taken back before it arrived, so it goes away again when it does. */
	dropped: boolean;
	/** Its arrival among the chips. */
	change: Change | null;
}

export type TokenCreation = Pick<Creation, "key" | "name" | "place">;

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
	onChange: (ids: string[]) => void;
	/** After a change made here shows. Other people's changes stay quiet. */
	onChanged: (change: { added: string[]; removed: string[] }) => void;
	onMoved: (id: string, ids: readonly string[]) => void;
	onCreating: (names: string[]) => void;
	onCreateFailed: (creation: TokenCreation, error: unknown) => void;
}

export function useTokenChanges({
	tokens,
	onChange,
	onChanged,
	onMoved,
	onCreating,
	onCreateFailed,
}: TokenChangesOptions) {
	const ids = React.useMemo(() => tokens.map((token) => token.id), [tokens]);
	const [creating, setCreating] = React.useState<readonly TokenCreation[]>([]);
	const historyRef = React.useRef({
		done: [] as (Change | Creation)[],
		undone: [] as (Change | Creation)[],
	});
	const queueRef = React.useRef<Creation[]>([]);
	const runningRef = React.useRef<Creation | null>(null);
	/** The creation whose value is expected among the chips. */
	const awaitedRef = React.useRef<Creation | null>(null);
	const lastKeyRef = React.useRef(0);
	/** Whether the next change to show was made here. */
	const localRef = React.useRef(false);
	const failed = useStableCallback(onCreateFailed);

	const show = (creation: Creation) => setCreating((shown) => [...shown, creation]);
	const hide = (creation: Creation) =>
		setCreating((shown) =>
			shown.includes(creation) ? shown.filter((other) => other !== creation) : shown,
		);

	const shownRef = React.useRef(tokens);
	React.useLayoutEffect(() => {
		const before = shownRef.current;
		shownRef.current = tokens;
		if (before === tokens) return;
		const had = new Set(before.map((token) => token.id));
		const has = new Set(ids);
		const added = tokens.filter((token) => !had.has(token.id));
		const removed = before.filter((token) => !has.has(token.id));
		const awaited = awaitedRef.current;
		const arrived = awaited && added.find((token) => termExactMatches(token, awaited.name));
		if (awaited && arrived) {
			awaitedRef.current = null;
			awaited.change = { from: ids.filter((id) => id !== arrived.id), to: ids };
			hide(awaited);
			if (awaited.dropped) {
				onChange([...awaited.change.from]);
				return;
			}
		}
		if ((!localRef.current && !arrived) || added.length + removed.length === 0) return;
		localRef.current = false;
		onChanged({
			added: added.map((token) => token.label),
			removed: removed.map((token) => token.label),
		});
	});

	const commit = (next: string[], moved?: string) => {
		localRef.current = moved === undefined;
		onChange(next);
	};

	const change = useStableCallback((next: string[], moved?: string) => {
		if (sameIds(next, ids)) return;
		historyRef.current.done.push({ from: ids, to: next, moved });
		historyRef.current.undone = [];
		commit(next, moved);
	});

	/** Creates what's waiting, one at a time and in order. It goes on after the control unmounts. */
	const run = async () => {
		if (runningRef.current) return;
		for (let next = queueRef.current.shift(); next; next = queueRef.current.shift()) {
			const creation = next;
			creation.sent = true;
			runningRef.current = creation;
			awaitedRef.current = creation;
			let failure: { error: unknown } | null = null;
			try {
				// oxlint-disable-next-line no-await-in-loop -- one at a time keeps the chips in order
				await creation.place.create(creation.name);
			} catch (error) {
				failure = { error };
			}
			runningRef.current = null;
			hide(creation);
			if (!failure) continue;
			awaitedRef.current = null;
			const history = historyRef.current;
			history.done = history.done.filter((entry) => entry !== creation);
			history.undone = history.undone.filter((entry) => entry !== creation);
			if (!creation.dropped) failed(creation, failure.error);
		}
	};

	const create = useStableCallback((place: TokenCreate, names: readonly string[]) => {
		const history = historyRef.current;
		for (const name of names) {
			const running = runningRef.current;
			// Asked for again after Undo took it back on its way: that one will do.
			const again =
				running?.dropped &&
				!running.change &&
				running.place.id === place.id &&
				termExactMatches({ label: name }, running.name)
					? running
					: null;
			const creation: Creation = again ?? {
				key: ++lastKeyRef.current,
				name,
				place,
				sent: false,
				dropped: false,
				change: null,
			};
			creation.dropped = false;
			history.done.push(creation);
			if (!again) queueRef.current.push(creation);
			show(creation);
		}
		history.undone = [];
		onCreating([...names]);
		void run();
	});

	/** Takes back or puts back a creation that hasn't arrived. False when it's neither on its way nor waiting. */
	const toggleCreation = (creation: Creation, undo: boolean): boolean => {
		if (creation === runningRef.current) {
			creation.dropped = undo;
		} else if (creation.sent) {
			return false;
		} else if (undo) {
			queueRef.current = queueRef.current.filter((other) => other !== creation);
		} else {
			queueRef.current.push(creation);
			void run();
		}
		if (undo) {
			hide(creation);
			onChanged({ added: [], removed: [creation.name] });
		} else {
			show(creation);
			onCreating([creation.name]);
		}
		return true;
	};

	/** Skips the changes that no longer show, such as one whose save failed. */
	const step = (undo: boolean) => {
		const { done, undone } = historyRef.current;
		const [source, target] = undo ? [done, undone] : [undone, done];
		for (let entry = source.pop(); entry; entry = source.pop()) {
			const made = "place" in entry ? entry.change : entry;
			if (!made) {
				if (!("place" in entry) || !toggleCreation(entry, undo)) continue;
				target.push(entry);
				return;
			}
			const next = applyChange(undo ? { ...made, from: made.to, to: made.from } : made, ids);
			if (sameIds(next, ids)) continue;
			target.push(entry);
			commit(next, made.moved);
			if (made.moved !== undefined) onMoved(made.moved, next);
			return;
		}
	};

	return {
		ids,
		creating,
		change,
		create,
		undo: () => step(true),
		redo: () => step(false),
	};
}
