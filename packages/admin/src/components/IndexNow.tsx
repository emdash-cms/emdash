import { Button, Label, Switch } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { fetchIndexNow, updateIndexNow } from "../lib/api/indexnow.js";
import { SettingRow, SettingsSection } from "./settings/SettingsLayout.js";

function useIndexNow() {
	const client = useQueryClient();
	const queryKey = ["indexnow"];
	const query = useQuery({ queryKey, queryFn: fetchIndexNow });
	const mutation = useMutation({
		mutationFn: updateIndexNow,
		onSuccess: () => client.invalidateQueries({ queryKey }),
	});
	return { query, mutation };
}

export function IndexNowSettings() {
	const { t, i18n } = useLingui();
	const { query, mutation } = useIndexNow();
	const info = query.data;
	const format = (time: number) => new Date(time).toLocaleString(i18n.locale);
	return (
		<SettingsSection title={t`IndexNow`}>
			<SettingRow className="flex items-start justify-between gap-6">
				<div className="grid gap-1">
					<Label htmlFor="indexnow-enabled">{t`Notify search engines`}</Label>
					<p
						id="indexnow-description"
						className="text-sm text-kumo-subtle"
					>{t`Send changed public URLs to IndexNow. Participating search engines include Bing. Google does not use IndexNow.`}</p>
				</div>
				<Switch
					id="indexnow-enabled"
					checked={!!info?.enabled}
					disabled={!info || mutation.isPending}
					onCheckedChange={(enabled) => mutation.mutate({ action: enabled ? "enable" : "disable" })}
					aria-describedby="indexnow-description"
					aria-label={t`Notify search engines`}
				/>
			</SettingRow>
			{info?.enabled && (
				<SettingRow>
					<div className="grid justify-items-start gap-2 text-sm" role="status">
						{info.reason === "staging" && (
							<p>{t`IndexNow is inactive while the site is in staging.`}</p>
						)}
						{info.reason === "missing" && (
							<p>{t`Set a public site URL to start sending updates.`}</p>
						)}
						{info.reason === "invalid" && (
							<p>{t`IndexNow requires a public HTTP or HTTPS site URL.`}</p>
						)}
						{info.reason === "paused" && (
							<p>{t`Submissions paused. Check the key file or regenerate the key.`}</p>
						)}
						{info.submittedAt ? (
							<p>
								{info.status
									? t`Last submission: ${format(info.submittedAt)} (HTTP ${info.status})`
									: t`Connection failed at ${format(info.submittedAt)}.`}
							</p>
						) : (
							!info.reason && <p>{t`No URLs submitted yet.`}</p>
						)}
						{info.retryAt && (
							<p>{t`Queued URLs will be included with the next submission after ${format(info.retryAt)}.`}</p>
						)}
						<Button
							type="button"
							disabled={mutation.isPending}
							onClick={() => mutation.mutate({ action: "rotate" })}
						>{t`Regenerate key`}</Button>
					</div>
				</SettingRow>
			)}
			{(query.isError || mutation.isError) && (
				<p role="alert">{t`Could not load or update IndexNow settings. Try again.`}</p>
			)}
		</SettingsSection>
	);
}

export function SubmitIndexNow({ collection, id }: { collection: string; id: string }) {
	const { t } = useLingui();
	const { query, mutation } = useIndexNow();
	if (!query.data?.enabled || query.data.reason) return null;
	return (
		<div className="mt-3">
			<Button
				type="button"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate({ action: "submit", collection, id })}
			>{t`Submit this URL`}</Button>
			{mutation.isSuccess && <p role="status">{t`Public URL queued for IndexNow`}</p>}
			{mutation.isError && (
				<p role="alert">{t`Could not submit this URL. Check the published entry and its canonical URL.`}</p>
			)}
		</div>
	);
}
