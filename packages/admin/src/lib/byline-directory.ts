import { keepPreviousData, useQuery } from "@tanstack/react-query";
import * as React from "react";

import { fetchBylines, type BylineSummary } from "./api";
import { useDebouncedValue } from "./hooks.js";

/** The bylines the content editor can name, wherever it learned about them. */
export interface BylineDirectory {
	get: (id: string) => BylineSummary | undefined;
	/** Keeps a byline a search found, or one just created or edited, so every credit can show it. */
	remember: (byline: BylineSummary) => void;
}

/** The later copy of one byline. Only some responses say where its avatar is stored. */
function newer(known: BylineSummary | undefined, next: BylineSummary): BylineSummary {
	if (!known) return next;
	const [older, latest] = next.updatedAt >= known.updatedAt ? [known, next] : [next, known];
	return latest.avatarStorageKey || older.avatarMediaId !== latest.avatarMediaId
		? latest
		: { ...latest, avatarStorageKey: older.avatarStorageKey };
}

/**
 * The bylines on the first page the editor loads and in the entry's own credits, plus any it's
 * told to remember. The directory changes only when one of them does.
 */
export function useBylineDirectory(
	page: readonly BylineSummary[] | undefined,
	credited: readonly BylineSummary[] | undefined,
): BylineDirectory {
	const [found, setFound] = React.useState<ReadonlyMap<string, BylineSummary>>(new Map());
	const remember = React.useCallback((byline: BylineSummary) => {
		setFound((current) => new Map(current).set(byline.id, byline));
	}, []);
	return React.useMemo(() => {
		const known = new Map<string, BylineSummary>();
		for (const byline of [...(page ?? []), ...(credited ?? []), ...found.values()]) {
			known.set(byline.id, newer(known.get(byline.id), byline));
		}
		return { get: (id) => known.get(id), remember };
	}, [credited, found, page, remember]);
}

/** The editor's directory, so the page header and the settings panel name the same bylines. */
export const BylineDirectoryContext = React.createContext<BylineDirectory | null>(null);

export interface BylineSearch {
	/** The query the results answer. */
	query: string;
	results: readonly BylineSummary[];
	/** Loading from the first keystroke, while the request still waits for the typing to pause. */
	status: "idle" | "loading" | "error";
	/** More bylines match than `results` holds. */
	truncated: boolean;
	retry: () => void;
}

const NO_BYLINES: BylineSummary[] = [];

/** Searches every byline in the entry's locale as `query` changes. An empty one searches nothing. */
export function useBylineSearch(query: string, locale: string | null | undefined): BylineSearch {
	const typed = query.trim();
	const settled = useDebouncedValue(query, 300).trim();
	const request = useQuery({
		queryKey: ["bylines", "credit-picker", locale ?? null, settled],
		queryFn: () => fetchBylines({ search: settled, locale: locale ?? undefined, limit: 20 }),
		enabled: typed !== "" && settled !== "",
		placeholderData: keepPreviousData,
	});
	const answered = request.isSuccess && !request.isPlaceholderData;
	let status: BylineSearch["status"] = "idle";
	if (typed !== "" && !(typed === settled && answered)) {
		status = typed === settled && request.isError && !request.isFetching ? "error" : "loading";
	}
	const { refetch } = request;
	return {
		query: settled,
		results: request.data?.items ?? NO_BYLINES,
		status,
		truncated: Boolean(request.data?.nextCursor),
		retry: React.useCallback(() => void refetch(), [refetch]),
	};
}
