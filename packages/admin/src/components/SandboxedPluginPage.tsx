/**
 * SandboxedPluginPage
 *
 * Renders a plugin's admin page using Block Kit. Sends page_load/block_action/form_submit
 * interactions to the plugin's admin route and renders the returned blocks.
 */

import { Loader, useKumoToastManager } from "@cloudflare/kumo";
import { BlockRenderer } from "@emdash-cms/blocks";
import type { Block, BlockInteraction, BlockResponse } from "@emdash-cms/blocks";
import { useLingui } from "@lingui/react/macro";
import { WarningCircle } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiPath } from "../api-path.js";
import { apiFetch, API_BASE_PATH } from "../lib/api/client.js";
import { resolvePluginLinkTarget } from "../lib/plugin-links.js";

interface SandboxedPluginPageProps {
	pluginId: string;
	page: string;
}

export function SandboxedPluginPage({ pluginId, page }: SandboxedPluginPageProps) {
	const { t } = useLingui();
	const [blocks, setBlocks] = useState<Block[]>([]);
	const [loading, setLoading] = useState(true);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const toastManager = useKumoToastManager();
	const toastManagerRef = useRef(toastManager);
	const toastId = useRef<string | null>(null);

	// Kumo returns new manager wrappers on each render; requests must not depend on their identity.
	useEffect(() => {
		toastManagerRef.current = toastManager;
	});

	const clearToast = useCallback(() => {
		if (toastId.current) toastManagerRef.current.close(toastId.current);
		toastId.current = null;
	}, []);
	const requestGeneration = useRef(0);

	// Send an interaction to the plugin admin route
	const sendInteraction = useCallback(
		async (interaction: BlockInteraction, showLoading = false) => {
			const generation = ++requestGeneration.current;
			clearToast();
			if (showLoading) {
				setLoading(true);
				setError(null);
			} else {
				setPending(true);
			}
			try {
				const requestInteraction =
					interaction.type === "page_load" ? interaction : { ...interaction, page };
				const response = await apiFetch(apiPath`${API_BASE_PATH}/plugins/${pluginId}/admin`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(requestInteraction),
				});
				if (generation !== requestGeneration.current) return;

				if (!response.ok) {
					const text = await response.text();
					if (generation !== requestGeneration.current) return;
					setError(t`Plugin responded with ${response.status}: ${text}`);
					return;
				}

				const body = (await response.json()) as { data: BlockResponse };
				if (generation !== requestGeneration.current) return;
				const data = body.data;
				setBlocks(data.blocks);
				setError(null);

				if (data.toast) {
					toastId.current = toastManagerRef.current.add({
						title: data.toast.message,
						variant: data.toast.type,
						timeout: 0,
					});
				}
			} catch (err) {
				if (generation === requestGeneration.current) {
					setError(err instanceof Error ? err.message : t`Failed to communicate with plugin`);
				}
			} finally {
				if (generation === requestGeneration.current) {
					if (showLoading) setLoading(false);
					setPending(false);
				}
			}
		},
		[page, pluginId, t, clearToast],
	);

	// Initial page load
	useEffect(() => {
		void sendInteraction({ type: "page_load", page }, true);
		return () => {
			requestGeneration.current++;
			clearToast();
		};
	}, [sendInteraction, page, clearToast]);

	// Handle block actions
	const handleAction = useCallback(
		(interaction: BlockInteraction) => {
			void sendInteraction(interaction);
		},
		[sendInteraction],
	);

	if (loading) {
		return (
			<div className="flex items-center justify-center py-16">
				<Loader aria-label={t`Loading...`} className="text-kumo-subtle" />
			</div>
		);
	}

	if (error) {
		return (
			<div className="rounded-lg border border-kumo-danger/50 bg-kumo-danger/5 p-6">
				<div className="flex items-start gap-3">
					<WarningCircle className="h-5 w-5 shrink-0 text-kumo-danger" />
					<div>
						<h3 className="font-semibold text-kumo-danger">{t`Plugin Error`}</h3>
						<p className="mt-1 text-sm text-kumo-subtle">{error}</p>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="relative">
			<div
				aria-busy={pending || undefined}
				className={pending ? "opacity-60 transition-opacity" : "transition-opacity"}
			>
				<BlockRenderer
					blocks={blocks}
					onAction={handleAction}
					resolveLinkTarget={(target) => resolvePluginLinkTarget(pluginId, target)}
				/>
			</div>
			{pending && (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0 flex items-center justify-center"
				>
					<Loader aria-label={t`Updating...`} className="text-kumo-subtle" />
				</div>
			)}
			<span role="status" className="sr-only">
				{pending ? t`Updating...` : ""}
			</span>
		</div>
	);
}
