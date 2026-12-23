import * as React from "react";

import type { SiteSettingsUpdate } from "../../lib/api/index.js";

/**
 * A settings form's values, and the saved ones they're compared with. Reading the settings again,
 * as every save does, keeps what was edited in the meantime.
 */
export function useSettingsForm(settings: SiteSettingsUpdate | undefined) {
	const [formData, setFormData] = React.useState<SiteSettingsUpdate>({});
	const [savedFormData, setSavedFormData] = React.useState<SiteSettingsUpdate>({});
	const savedRef = React.useRef(savedFormData);
	savedRef.current = savedFormData;

	React.useEffect(() => {
		if (!settings) return;
		const saved = savedRef.current;
		setFormData((current) => withEdits(settings, saved, current));
		setSavedFormData(settings);
	}, [settings]);

	return { formData, setFormData, savedFormData, setSavedFormData };
}

/** `next`, except for the settings that differ between `saved` and `current`. */
function withEdits(
	next: SiteSettingsUpdate,
	saved: SiteSettingsUpdate,
	current: SiteSettingsUpdate,
): SiteSettingsUpdate {
	const savedValues = new Map<string, unknown>(Object.entries(saved));
	const edits = Object.entries(current).filter(
		([key, value]) => JSON.stringify(value) !== JSON.stringify(savedValues.get(key)),
	);
	return { ...next, ...Object.fromEntries(edits) };
}
