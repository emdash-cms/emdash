const DASHBOARD_URL = "https://i18n.emdashcms.com/";
const GUIDE_URL = "https://docs.emdashcms.com/contributing/translating/";
const CATALOG_URL = "https://github.com/emdash-cms/emdash/blob/main/";

const DESCRIPTION_LIMIT = 4096;
const TIERS = [
	{ label: "Under 100 missing", below: 100, counts: true },
	{ label: "100 to 999 missing", below: 1000, counts: false },
	{ label: "1,000 or more missing", below: Infinity, counts: false },
];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Key paths in Lunaria's shape, from gettext-parser's `translations`: `[msgid]`, or
 * `[msgctxt, msgid]` for entries with a context.
 */
export function catalogKeys(translations) {
	const keys = [];
	for (const [context, entries] of Object.entries(translations)) {
		for (const msgid of Object.keys(entries)) {
			if (msgid !== "") keys.push(context ? [context, msgid] : [msgid]);
		}
	}
	return keys;
}

/**
 * Scheduled runs start late by varying amounts. Flooring to midnight UTC keeps each window
 * overlapping the previous run's instead of leaving a gap that no digest covers.
 */
export function weekCutoff(now) {
	const cutoff = new Date(now - WEEK_MS);
	cutoff.setUTCHours(0, 0, 0, 0);
	return cutoff;
}

/** A Discord webhook payload: the digest as an embed, and the role ping, if any, as content. */
export function buildMessage({ count, locales, release, since, roleId }) {
	const strings = count === 1 ? "1 new string" : `${count} new strings`;
	const title = release ? `New admin strings since ${release}` : "New admin strings this week";
	const intro = release
		? `${strings} landed on main since the ${release} release and will ship with the next one.`
		: `${strings} landed on main since ${since}.`;
	const behind = locales
		.filter(({ missing }) => missing > 0)
		.toSorted((a, b) => a.missing - b.missing || a.lang.localeCompare(b.lang));
	const complete = locales
		.filter(({ missing }) => missing === 0)
		.map(({ lang }) => lang)
		.toSorted();

	const describe = (linked) => {
		const lines = [intro];
		if (complete.length > 0) lines.push("", "**Complete**", complete.join(" · "));
		let from = 0;
		for (const { label, below, counts } of TIERS) {
			let to = from;
			while (to < behind.length && behind[to].missing < below) to += 1;
			if (to === from) continue;
			const entries = behind.slice(from, to).map(({ lang, path, missing }, offset) => {
				const name = from + offset < linked ? `[${lang}](${CATALOG_URL}${path})` : lang;
				return counts ? `${name} ${missing}` : name;
			});
			lines.push("", `**${label}**`, entries.join(" · "));
			from = to;
		}
		lines.push(
			"",
			`[Translation dashboard](${DASHBOARD_URL}) · [How to help translate](${GUIDE_URL})`,
		);
		return lines.join("\n");
	};

	let linked = behind.length;
	let description = describe(linked);
	while (description.length > DESCRIPTION_LIMIT && linked > 0) {
		linked -= 1;
		description = describe(linked);
	}

	return {
		...(roleId ? { content: `<@&${roleId}>` } : {}),
		embeds: [{ title, url: DASHBOARD_URL, description }],
	};
}
