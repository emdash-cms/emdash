/**
 * Sidebar layout choices remembered per browser: the expanded width, whether
 * the sidebar is expanded or collapsed to the icon rail, and which nav groups
 * are folded. Every field falls back to its default on its own, so one bad
 * value never discards the others.
 */
export interface SidebarPreferences {
	width: number;
	open: boolean;
	foldedGroups: readonly string[];
}

export const SIDEBAR_WIDTH = { default: 232, min: 200, max: 360 } as const;

const STORAGE_KEY = "emdash-sidebar";

const DEFAULT_PREFERENCES: SidebarPreferences = {
	width: SIDEBAR_WIDTH.default,
	open: true,
	foldedGroups: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseWidth(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return SIDEBAR_WIDTH.default;
	if (value < SIDEBAR_WIDTH.min || value > SIDEBAR_WIDTH.max) return SIDEBAR_WIDTH.default;
	return value;
}

export function parseSidebarPreferences(raw: string | null): SidebarPreferences {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw ?? "null");
	} catch {
		return DEFAULT_PREFERENCES;
	}
	if (!isRecord(parsed)) return DEFAULT_PREFERENCES;
	return {
		width: parseWidth(parsed.width),
		open: typeof parsed.open === "boolean" ? parsed.open : DEFAULT_PREFERENCES.open,
		foldedGroups: Array.isArray(parsed.foldedGroups)
			? parsed.foldedGroups.filter((key): key is string => typeof key === "string")
			: DEFAULT_PREFERENCES.foldedGroups,
	};
}

export function readSidebarPreferences(): SidebarPreferences {
	if (typeof window === "undefined") return DEFAULT_PREFERENCES;
	try {
		return parseSidebarPreferences(window.localStorage.getItem(STORAGE_KEY));
	} catch {
		return DEFAULT_PREFERENCES;
	}
}

/** Merges `update` into what is stored now, so writers of different fields never undo each other. */
export function writeSidebarPreferences(update: Partial<SidebarPreferences>): void {
	if (typeof window === "undefined") return;
	try {
		const next = { ...readSidebarPreferences(), ...update };
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
	} catch {}
}
