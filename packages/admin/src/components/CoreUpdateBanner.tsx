import { Button, ClipboardText } from "@cloudflare/kumo";
import { Trans, useLingui } from "@lingui/react/macro";
import { ArrowUpRight, X } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

import { fetchCoreUpdateStatus } from "../lib/api/core-update.js";
import { useCurrentUser } from "../lib/api/current-user.js";
import { cn } from "../lib/utils.js";
import { LogoIcon } from "./Logo.js";

/** Matches Role.ADMIN in @emdash-cms/auth (same constant as Sidebar). */
const ROLE_ADMIN = 50;

const UPDATE_COMMAND = "npx upgrade-emdash@latest";
const UPDATING_GUIDE_URL = "https://docs.emdashcms.com/deployment/updating/";

function releaseNotesUrl(version: string): string {
	return `https://github.com/emdash-cms/emdash/releases/tag/emdash%40${encodeURIComponent(version)}`;
}

/**
 * Advance width of a version string in em, from Noto Sans's tabular digit
 * (0.594em) and period (0.268em), so the stub can shrink long versions to fit.
 */
function versionAdvanceEm(version: string): string {
	let em = 0;
	for (const char of version) {
		if (char === ".") em += 0.268;
		else if (char >= "0" && char <= "9") em += 0.594;
		else em += 0.6;
	}
	return em.toFixed(3);
}

// Scoped to the deployment base path so EmDash sites sharing an origin
// (subpath deployments) keep independent dismissals. Computed lazily so
// the module can load where `location` is unavailable (SSR, Node tests).
function getDismissKey(): string {
	if (typeof location === "undefined") return "emdash:core-update-dismissed:/";
	return `emdash:core-update-dismissed:${location.pathname.split("/_emdash/")[0] || "/"}`;
}

function readDismissedVersion(): string | null {
	try {
		return localStorage.getItem(getDismissKey());
	} catch {
		return null;
	}
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
	const { t } = useLingui();
	return (
		<a
			href={href}
			target="_blank"
			rel="noopener noreferrer"
			className="inline-flex items-center gap-0.5 rounded text-kumo-subtle no-underline decoration-kumo-line underline-offset-3 hover:text-kumo-default hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-brand"
		>
			{children}
			<ArrowUpRight
				className="size-3 opacity-80 rtl:-scale-x-100"
				role="img"
				aria-label={t`Opens in a new tab`}
			/>
		</a>
	);
}

/** A wrapping "·"-separated row whose separators never dangle at a line edge. */
function MetaRow({ className, children }: { className: string; children: ReactNode }) {
	return (
		<div className={cn("emdash-update-ticket-meta text-kumo-subtle", className)}>
			<p className="emdash-update-ticket-meta-row">{children}</p>
		</div>
	);
}

function MetaItem({ className, children }: { className?: string; children: ReactNode }) {
	return (
		<span className={cn("emdash-update-ticket-meta-item", className)}>
			<span className="min-w-0">{children}</span>
		</span>
	);
}

/**
 * Banner shown to admins on the dashboard when the npm registry reports a
 * newer `emdash` version than the one running. Dismissible per version:
 * hiding 0.24 re-arms the banner when 0.25 ships.
 */
export function CoreUpdateBanner() {
	const { t } = useLingui();
	const titleId = useId();
	const { data: user } = useCurrentUser();
	const isAdmin = (user?.role ?? 0) >= ROLE_ADMIN;

	const { data: status } = useQuery({
		queryKey: ["core-update"],
		queryFn: fetchCoreUpdateStatus,
		enabled: isAdmin,
		staleTime: 60 * 60 * 1000,
		retry: false,
	});

	const [dismissedVersion, setDismissedVersion] = useState(readDismissedVersion);

	if (!isAdmin || !status?.updateAvailable || !status.latest) return null;
	if (dismissedVersion === status.latest) return null;

	const latest = status.latest;
	const current = status.current;
	const dismiss = () => {
		try {
			localStorage.setItem(getDismissKey(), latest);
		} catch {
			// Storage unavailable (private mode) — hide for this render only.
		}
		setDismissedVersion(latest);
	};

	const releaseNotes = (
		<ExternalLink href={releaseNotesUrl(latest)}>{t`Release notes`}</ExternalLink>
	);
	const updatingGuide = <ExternalLink href={UPDATING_GUIDE_URL}>{t`Updating guide`}</ExternalLink>;

	return (
		<div className="emdash-update-ticket-frame">
			<section
				aria-labelledby={titleId}
				className="emdash-update-ticket rounded-lg text-base leading-5 text-kumo-default"
				style={{ "--ver-em": versionAdvanceEm(latest) } as CSSProperties}
			>
				<span className="emdash-update-ticket-paper" aria-hidden="true">
					<span className="emdash-update-ticket-notch emdash-update-ticket-notch-before" />
					<span className="emdash-update-ticket-notch emdash-update-ticket-notch-after" />
				</span>
				<div className="emdash-update-ticket-stub">
					<span className="text-xs leading-5 font-medium text-kumo-subtle">{t`New version`}</span>
					<bdi className="emdash-update-ticket-version leading-5 font-semibold whitespace-nowrap tabular-nums text-kumo-default">
						{latest}
					</bdi>
					<LogoIcon className="emdash-update-ticket-mark size-14 opacity-16" aria-hidden="true" />
				</div>

				<div className="emdash-update-ticket-text">
					<h2 id={titleId} className="font-medium text-kumo-default">
						{t`A new version of EmDash is ready`}
					</h2>
					<MetaRow className="emdash-update-ticket-sub">
						<MetaItem>
							<Trans>
								You're on <bdi className="tabular-nums">{current}</bdi>
							</Trans>
						</MetaItem>
						<MetaItem className="emdash-update-ticket-sub-link">{releaseNotes}</MetaItem>
						<MetaItem className="emdash-update-ticket-sub-link">{updatingGuide}</MetaItem>
					</MetaRow>
				</div>

				<div className="emdash-update-ticket-actions" dir="ltr">
					<ClipboardText
						size="base"
						text={`$ ${UPDATE_COMMAND}`}
						textToCopy={UPDATE_COMMAND}
						className="emdash-update-ticket-command"
						labels={{ copyAction: t`Copy update command` }}
						tooltip={{ text: t`Copy update command`, copiedText: t`Copied` }}
					/>
				</div>
				<MetaRow className="emdash-update-ticket-foot">
					<MetaItem>{releaseNotes}</MetaItem>
					<MetaItem>{updatingGuide}</MetaItem>
				</MetaRow>

				<Button
					variant="ghost"
					shape="square"
					className="emdash-update-ticket-dismiss -me-[13px] text-kumo-subtle hover:text-kumo-default"
					aria-label={t`Dismiss`}
					onClick={dismiss}
					icon={<X aria-hidden="true" />}
				/>
			</section>
		</div>
	);
}
