import { Button, Loader } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";

import { useSettingsTabShown } from "./ContentSettingsSections.js";
import { REVISION_LIST_LIMIT, revisionsQueryOptions } from "./revisions/revision-query.js";
import { useRevisionViewContext } from "./revisions/revision-view-context.js";
import { RevisionList } from "./revisions/RevisionList.js";

interface RevisionHistoryProps {
	collection: string;
	entryId: string;
}

/**
 * The Revisions tab of the content settings sidebar: the entry's saved versions by day. Reads
 * them only while the tab is open.
 */
export function RevisionHistory({ collection, entryId }: RevisionHistoryProps) {
	const { t } = useLingui();
	const view = useRevisionViewContext();
	const shown = useSettingsTabShown();

	const {
		data: list,
		isError,
		isPlaceholderData,
		refetch,
	} = useQuery({
		...revisionsQueryOptions(collection, entryId, view?.listLimit ?? REVISION_LIST_LIMIT),
		enabled: shown,
	});

	if (list) {
		return list.items.length === 0 ? (
			<p className="text-pretty text-kumo-subtle">
				{t`Versions show up here after you save a change.`}
			</p>
		) : (
			<RevisionList list={list} loadingOlder={isPlaceholderData} />
		);
	}
	if (isError) {
		return (
			<div className="flex flex-col items-start gap-2">
				<p className="text-kumo-danger">{t`Couldn't load versions`}</p>
				<Button type="button" variant="secondary" size="sm" onClick={() => void refetch()}>
					{t`Try again`}
				</Button>
			</div>
		);
	}
	return (
		<div className="flex justify-center py-6">
			<Loader aria-label={t`Loading`} />
		</div>
	);
}
