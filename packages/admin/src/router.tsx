/**
 * TanStack Router configuration for EmDash Admin
 *
 * Defines all admin routes and their components.
 */

import { Banner, Button, Loader, useKumoToastManager } from "@cloudflare/kumo";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { QueryClient } from "@tanstack/react-query";
import {
	keepPreviousData,
	useQuery,
	useInfiniteQuery,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import {
	createRouter,
	createRootRouteWithContext,
	createRoute,
	Outlet,
	Link,
	useParams,
	useNavigate,
	useSearch,
	useMatches,
} from "@tanstack/react-router";
import * as React from "react";

import type { OutsideValue } from "./co-editing/types.js";
import { NestedBreadcrumb, useBreadcrumbLabel } from "./components/AdminBreadcrumbs.js";
import { BlockTypeList } from "./components/BlockTypeList.js";
import { EMPTY_BYLINE_FILTER, type BylineFilterState } from "./components/BylineFilter";
import type { BylineFormValues } from "./components/BylineFormDialog.js";
import type { SyncProblem } from "./components/co-editing/SyncStatus.js";
import { CommentInbox } from "./components/comments/CommentInbox";
import { ContentEditor, type ReferenceEntryRow } from "./components/ContentEditor";
import {
	CONTENT_LIST_PAGE_SIZES,
	ContentList,
	EMPTY_DATE_FILTER,
	type ContentDateFilter,
	type ContentListSort,
	type ContentStatusFilter,
} from "./components/ContentList";
import { ContentTypeEditor } from "./components/ContentTypeEditor";
import { ContentTypeList, contentTypePlaceholders } from "./components/ContentTypeList";
import { Dashboard } from "./components/Dashboard";
import { DeviceAuthorizePage } from "./components/DeviceAuthorizePage";
import { EntryLockNotice } from "./components/EntryLockNotice";
import { InviteAcceptPage } from "./components/InviteAcceptPage";
import { LoginPage } from "./components/LoginPage";
import { MagicLinkConfirmPage } from "./components/MagicLinkConfirmPage";
import { MediaLibrary } from "./components/MediaLibrary";
import { MenuEditor } from "./components/MenuEditor";
import { MenuList } from "./components/MenuList";
import { PluginManager } from "./components/PluginManager";
import { PluginSettings } from "./components/PluginSettings";
import { Redirects } from "./components/Redirects";
import { RegistryBrowse } from "./components/RegistryBrowse";
import { RegistryPluginDetail } from "./components/RegistryPluginDetail";
import { RelationList } from "./components/RelationList";
import { RequireAdmin } from "./components/RequireAdmin.js";
import { SandboxedPluginPage } from "./components/SandboxedPluginPage";
import { SectionEditor } from "./components/SectionEditor";
import { Sections } from "./components/Sections";
import { Settings } from "./components/Settings";
import { AllowedDomainsSettings } from "./components/settings/AllowedDomainsSettings";
import { ApiTokenSettings } from "./components/settings/ApiTokenSettings";
import { BackupSettings } from "./components/settings/BackupSettings";
import { CacheSettings } from "./components/settings/CacheSettings.js";
import { EmailSettings } from "./components/settings/EmailSettings";
import { GeneralSettings } from "./components/settings/GeneralSettings";
import { MediaUsageSettings } from "./components/settings/MediaUsageSettings";
import { SecuritySettings } from "./components/settings/SecuritySettings";
import { SeoSettings } from "./components/settings/SeoSettings";
import { SidebarsSettings } from "./components/settings/SidebarsSettings";
import { SocialSettings } from "./components/settings/SocialSettings";
import { TransferSettings } from "./components/settings/TransferSettings";
import { SetupWizard } from "./components/SetupWizard";
import { Shell } from "./components/Shell";
import { SignupPage } from "./components/SignupPage";
import { TaxonomyManager } from "./components/TaxonomyManager";
import { Widgets } from "./components/Widgets";
import { WordPressImport } from "./components/WordPressImport";
import { useAdminBranding } from "./lib/admin-branding-context.js";
import {
	apiPath,
	parseApiResponse,
	fetchManifest,
	fetchContentList,
	fetchContentAuthors,
	fetchContent,
	createContent,
	updateContent,
	deleteContent,
	fetchTranslations,
	fetchMediaList,
	updateMedia,
	uploadMedia,
	createRelation,
	deleteRelation,
	fetchCollections,
	fetchRelations,
	updateRelation,
	type CreateRelationInput,
	type UpdateRelationInput,
	fetchBlockTypes,
	fetchCollection,
	createCollection,
	updateCollection,
	deleteCollection,
	createField,
	updateField,
	deleteField,
	reorderFields,
	reorderCollections,
	fetchOrphanedTables,
	registerOrphanedTable,
	fetchUsers,
	fetchBylines,
	createByline,
	updateByline,
	setSearchEnabled,
	fetchTrashedContent,
	restoreContent,
	permanentDeleteContent,
	duplicateContent,
	scheduleContent,
	unscheduleContent,
	publishContent,
	unpublishContent,
	discardDraft,
	fetchRevision,
	fetchMediaFolder,
	fetchMediaFolders,
	createMediaFolder,
	renameMediaFolder,
	deleteMediaFolder,
	ApiResponseError,
	isListConflict,
	isTerminalRequestError,
	useCurrentUser,
	type AdminManifest,
	type CreateCollectionInput,
	type UpdateCollectionInput,
	type CreateFieldInput,
	type BylineCreditInput,
	type ContentSeoInput,
	type ContentItem,
	type UpdateContentInput,
	type CurrentUser,
	type MediaUploadOptions,
	type Revision,
	type RevisionListItem,
	type RevisionListResponse,
	type UserListItem,
} from "./lib/api";
import { useAdminLayout } from "./lib/api/admin-layout.js";
import { apiFetch } from "./lib/api/client";
import {
	fetchComments,
	fetchCommentCounts,
	updateCommentStatus,
	deleteComment,
	bulkCommentAction,
	type CommentStatus,
} from "./lib/api/comments";
import { saveRecoveryRevision, type RecoveryInput } from "./lib/api/rooms.js";
import { runBulkAction } from "./lib/bulk";
import { parseCalendarSearch } from "./lib/calendar";
import { copyEditsText } from "./lib/co-editing/copy-edits.js";
import { useCoEditing } from "./lib/co-editing/hooks.js";
import { RoomOperationsContext } from "./lib/co-editing/operations.js";
import { whenOutsideValuesUnfocused } from "./lib/co-editing/outside-values.js";
import {
	RoomSaveError,
	type CoEditing,
	type RoomEditing,
	type RoomEvent,
} from "./lib/co-editing/types.js";
import { canDuplicateEntry, canPublishEntry, entryEditAccess } from "./lib/content-permissions";
import { describeContentValidationError } from "./lib/content-validation-errors";
import { invalidateContentViews } from "./lib/invalidate-content-views.js";
import { usePluginPage } from "./lib/plugin-context";
import { getPluginBlocks } from "./lib/pluginBlocks";
import {
	autosavedDraftKey,
	lastAutosavedDrafts,
	withAutosavedDraft,
} from "./lib/revision-list-cache.js";
import { sanitizeRedirectUrl } from "./lib/url";
import { usePagedQuery } from "./lib/use-paged-query";
import { useEntryLock } from "./lib/useEntryLock";
import { BylineSchemaPage } from "./routes/byline-schema";
import { BylinesPage } from "./routes/bylines";
import { CalendarPage } from "./routes/calendar";
import { UsersPage } from "./routes/users";

// Router context type
interface RouterContext {
	queryClient: QueryClient;
}

interface ContentUpdateChanges {
	data?: Record<string, unknown>;
	slug?: string;
	publishedAt?: string | null;
	authorId?: string | null;
	bylines?: BylineCreditInput[];
	skipRevision?: boolean;
	seo?: ContentSeoInput;
	references?: Record<string, string[]>;
	expected?: UpdateContentInput["expected"];
	/** Optimistic-concurrency token from the latest response. */
	_rev?: string;
}

interface EntryMutationTarget {
	targetCollection: string;
	targetId: string;
	targetLocale?: string;
}

interface ContentUpdateMutationInput extends EntryMutationTarget {
	/** `outside`: a value outside a room's document, saved at once without `_rev`. */
	source: "editor" | "auxiliary" | "outside";
	changes: ContentUpdateChanges;
}

/** The values outside a room's document that save through the entry's update route. */
type OutsideValueChanges = Pick<
	ContentUpdateChanges,
	"seo" | "authorId" | "bylines" | "references" | "expected"
>;

/** How many times a list change is rebased on a fresh read before its failure shows. */
const LIST_SAVE_ATTEMPTS = 3;

interface AutosaveMutationInput extends EntryMutationTarget {
	changes: Pick<ContentUpdateChanges, "data" | "slug" | "bylines" | "references" | "_rev">;
	referenceRows?: Record<string, ReferenceEntryRow[]>;
	/** Keep the draft revision this autosave replaces, as a manual save does. */
	keepReplacedRevision?: boolean;
}

interface PublishMutationInput extends EntryMutationTarget {
	revision: string | undefined;
	savedReferences: boolean;
}

function isSaveConflict(error: unknown): boolean {
	return error instanceof ApiResponseError && error.code === "CONFLICT";
}

/**
 * The editor's reference pages once an autosave has written `saved`: fields the
 * save left alone keep their cached page, and each saved field holds exactly the
 * entries that were sent.
 */
function withAutosavedReferences(
	cached: ContentItem["references"],
	saved: Record<string, ReferenceEntryRow[]> | undefined,
	fields: Record<string, { validation?: Record<string, unknown> }>,
): ContentItem["references"] {
	if (!saved) return cached;
	const next = { ...cached };
	for (const [field, rows] of Object.entries(saved)) {
		const targetCollection = fields[field]?.validation?.targetCollection;
		if (typeof targetCollection !== "string") continue;
		next[field] = {
			children: rows.map((row) => ({
				id: row.id,
				slug: row.slug,
				collection: targetCollection,
				title: row.title ?? null,
				locale: row.locale ?? null,
				translationGroup: row.translationGroup ?? null,
			})),
		};
	}
	return next;
}

/** The `limit` a revision list query key asks for. */
function revisionListLimit(queryKey: readonly unknown[]): number {
	const options = queryKey[3];
	return options &&
		typeof options === "object" &&
		"limit" in options &&
		typeof options.limit === "number"
		? options.limit
		: Number.POSITIVE_INFINITY;
}

function patchAutosaveQueries(
	queryClient: QueryClient,
	params: {
		collection: string;
		id: string;
		savedItem: ContentItem;
		payload: {
			data?: Record<string, unknown>;
			slug?: string;
		};
		referenceRows?: Record<string, ReferenceEntryRow[]>;
		fields: Record<string, { validation?: Record<string, unknown> }>;
		/** The draft revision the entry had when the autosave was sent. */
		previousDraftId: string | null;
		/** Whether the server kept that draft revision. */
		keepPreviousDraft: boolean;
	},
) {
	const {
		collection,
		id,
		savedItem,
		payload,
		referenceRows,
		fields,
		previousDraftId,
		keepPreviousDraft,
	} = params;
	const draftRevisionId = savedItem.draftRevisionId;

	if (draftRevisionId) {
		const listsKey = ["revisions", collection, id];
		const lists = queryClient.getQueriesData<RevisionListResponse>({ queryKey: listsKey });
		const listRead = queryClient.isFetching({ queryKey: listsKey }) > 0;
		// The server writes the new draft over the one it replaces, keeping that one's
		// staged references and slug.
		const previousDraft = previousDraftId
			? (queryClient.getQueryData<Revision>(["revision", previousDraftId]) ??
				lists.flatMap(([, list]) => list?.items ?? []).find((item) => item.id === previousDraftId))
			: undefined;
		const existing = queryClient.getQueryData<Revision>(["revision", draftRevisionId]);
		const nextData: Record<string, unknown> = {
			...previousDraft?.data,
			...existing?.data,
			...payload.data,
		};

		if (payload.slug !== undefined) {
			nextData._slug = payload.slug;
		}
		// A draft autosave doesn't move the entry's `updatedAt`.
		const createdAt = new Date().toISOString();

		queryClient.setQueryData<Revision>(["revision", draftRevisionId], {
			id: draftRevisionId,
			collection,
			entryId: id,
			data: nextData,
			authorId: existing?.authorId ?? savedItem.authorId,
			createdAt: existing?.createdAt ?? createdAt,
		});

		// An autosave replaces the draft revision, so an open version list would otherwise
		// mark a revision that no longer exists as the current version.
		const me = queryClient.getQueryData<CurrentUser>(["currentUser"]);
		const draft: RevisionListItem = {
			id: draftRevisionId,
			collection,
			entryId: id,
			data: nextData,
			authorId: me?.id ?? savedItem.authorId,
			createdAt,
			author: me ? { id: me.id, name: me.name?.trim() || null } : null,
			editedBy: null,
		};
		const autosaved = lastAutosavedDrafts(queryClient);
		const autosavedKey = autosavedDraftKey(collection, id);
		const previousIsAutosave =
			previousDraftId !== null && autosaved.get(autosavedKey) === previousDraftId;
		// An autosave that kept the draft it replaced wrote a revision the next autosave keeps too.
		if (keepPreviousDraft) autosaved.delete(autosavedKey);
		else autosaved.set(autosavedKey, draftRevisionId);
		for (const [queryKey, list] of lists) {
			if (!list) continue;
			queryClient.setQueryData(
				queryKey,
				withAutosavedDraft(list, {
					draft,
					previousDraftId,
					previousIsAutosave,
					liveRevisionId: savedItem.liveRevisionId ?? null,
					limit: revisionListLimit(queryKey),
					keepPrevious: keepPreviousDraft,
				}),
			);
		}
		if (listRead) {
			// A read already in flight may predate this write and would land over the patch,
			// so it is dropped and made again.
			void queryClient
				.cancelQueries({ queryKey: listsKey })
				.then(() => queryClient.invalidateQueries({ queryKey: listsKey }));
		} else {
			// The patch is a guess: the server keeps a previous draft that wasn't an autosave, and
			// the new draft can name people this client doesn't know about. Open lists read the
			// server's copy now, and the rest when they next mount.
			void queryClient.invalidateQueries({ queryKey: listsKey, refetchType: "active" });
		}
	}

	// Match by (collection, id) prefix rather than an exact locale-scoped key: the
	// editor reads `{ locale: activeLocale }`, undefined when i18n is off, while the
	// saved item carries the DB default "en". An exact key would write to an entry
	// nobody observes, leaving the editor on stale revision pointers.
	// The save response carries no `references` (only the editor GET hydrates
	// them), and an entry reopened from this cache would show its reference
	// fields empty, so the cached pages are carried over.
	const contentKey = ["content", collection, id];
	const contentRead = queryClient.isFetching({ queryKey: contentKey }) > 0;
	queryClient.setQueriesData<ContentItem>({ queryKey: contentKey }, (cached) => ({
		...savedItem,
		references:
			savedItem.references ?? withAutosavedReferences(cached?.references, referenceRows, fields),
	}));
	if (contentRead) {
		// A read already in flight may predate this write and would land over the patch,
		// so it is dropped and made again.
		void queryClient
			.cancelQueries({ queryKey: contentKey })
			.then(() => queryClient.invalidateQueries({ queryKey: contentKey }));
	}
}

/**
 * Decode the entry version encoded in an opaque `_rev` token
 * (`base64("version:updatedAt")`). Returns `undefined` for malformed tokens.
 */
function decodeRevVersion(rev: string): number | undefined {
	try {
		const decoded = atob(rev);
		const colonIdx = decoded.indexOf(":");
		if (colonIdx === -1) return undefined;

		const version = parseInt(decoded.slice(0, colonIdx), 10);
		return Number.isNaN(version) ? undefined : version;
	} catch {
		return undefined;
	}
}

/**
 * Decide whether a refetched revision should replace the stored write token.
 * Adopt the fetched revision when there is no stored version, and ratchet
 * forward by the decoded entry version so a delayed old read cannot replace a
 * newer successful-write token.
 */
function shouldAdoptRevision(
	storedVersion: number | undefined,
	fetchedRev: string | undefined,
): boolean {
	if (storedVersion === undefined) return true;
	const fetchedVersion = fetchedRev ? decodeRevVersion(fetchedRev) : undefined;
	return typeof fetchedVersion === "number" && fetchedVersion > storedVersion;
}

// Create a base root route without Shell for setup
const baseRootRoute = createRootRouteWithContext<RouterContext>()({
	component: BaseRootComponent,
});

function BaseRootComponent() {
	const { t } = useLingui();
	const { siteName } = useAdminBranding();
	const siteLabel = siteName?.trim() || "EmDash";
	const standaloneTitle = useMatches({
		select: (matches) =>
			matches.some((match) => match.routeId === "/_admin")
				? undefined
				: matches.at(-1)?.staticData.pageTitle,
	});
	const title = standaloneTitle ? t(standaloneTitle) : undefined;
	React.useEffect(() => {
		if (title) document.title = `${title} · ${siteLabel}`;
	}, [title, siteLabel]);
	return <Outlet />;
}

// Setup route (standalone, no Shell)
const setupRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	path: "/setup",
	staticData: { pageTitle: msg`Setup` },
	component: SetupWizard,
});

// Login route (standalone, no Shell)
const loginRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	path: "/login",
	staticData: { pageTitle: msg`Log in` },
	component: LoginPageWrapper,
});

function LoginPageWrapper() {
	// Extract redirect URL from query params, sanitized to prevent open redirect / XSS
	const searchParams = new URLSearchParams(window.location.search);
	const redirect = sanitizeRedirectUrl(searchParams.get("redirect") || "/_emdash/admin");
	return <LoginPage redirectUrl={redirect} />;
}

const magicLinkConfirmRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	path: "/login/magic-link",
	staticData: { pageTitle: msg`Confirm magic link` },
	component: MagicLinkConfirmPageWrapper,
	validateSearch: (search: Record<string, unknown>) => ({
		token: typeof search.token === "string" ? search.token : undefined,
		redirect: typeof search.redirect === "string" ? search.redirect : undefined,
	}),
});

function MagicLinkConfirmPageWrapper() {
	const { token, redirect } = useSearch({ from: "/login/magic-link" });
	const safeRedirect = sanitizeRedirectUrl(redirect || "/_emdash/admin");
	return <MagicLinkConfirmPage token={token ?? null} redirectUrl={safeRedirect} />;
}

// Signup route (standalone, no Shell)
const signupRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	path: "/signup",
	staticData: { pageTitle: msg`Sign up` },
	component: SignupPage,
});

// Invite accept route (standalone, no Shell)
const inviteAcceptRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	path: "/invite/accept",
	staticData: { pageTitle: msg`Accept invitation` },
	component: InviteAcceptPage,
	validateSearch: (search: Record<string, unknown>) => ({
		token: typeof search.token === "string" ? search.token : undefined,
	}),
});

// Device authorization route (standalone, no Shell)
const deviceRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	path: "/device",
	staticData: { pageTitle: msg`Authorize device` },
	component: DeviceAuthorizePage,
});

// Layout route with Shell wrapper for admin pages (pathless - matches all admin routes)
const adminLayoutRoute = createRoute({
	getParentRoute: () => baseRootRoute,
	id: "_admin",
	component: RootComponent,
});

// Isomorphic requestIdleCallback polyfill
if (typeof window !== "undefined" && typeof window.requestIdleCallback === "undefined") {
	window.requestIdleCallback = (cb) => setTimeout(cb, 50);
	window.cancelIdleCallback = (id) => clearTimeout(id);
}

function RootComponent() {
	const { t } = useLingui();
	const {
		data: manifest,
		isLoading,
		error,
	} = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});
	// The navigation follows the user's sidebar layout, so wait for the first
	// load of the user. Later resets (authorization recovery) must not unmount the admin.
	const currentUser = useCurrentUser();
	const [userSettled, setUserSettled] = React.useState(false);
	if (!userSettled && !currentUser.isLoading) setUserSettled(true);

	if (isLoading || !userSettled) {
		return <ConfigurationLoadingScreen />;
	}

	if (error || !manifest) {
		return <ErrorScreen error={error?.message ?? t`Failed to load admin`} />;
	}

	// Plugin admin components are passed via props and available through PluginAdminContext
	return (
		<Shell manifest={manifest}>
			<Outlet />
		</Shell>
	);
}

// Dashboard route - matches the index path "/"
const dashboardRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/",
	component: DashboardPage,
	staticData: { pageTitle: msg`Dashboard` },
});

function DashboardPage() {
	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});

	if (!manifest) return null;

	return <Dashboard manifest={manifest} />;
}

const calendarRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/calendar",
	component: CalendarPage,
	staticData: { fullBleed: true, pageTitle: msg`Calendar` },
	validateSearch: parseCalendarSearch,
});

// Content list route
const contentListRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content/$collection",
	component: ContentListPage,
	validateSearch: (search: Record<string, unknown>) => ({
		locale: typeof search.locale === "string" ? search.locale : undefined,
	}),
	staticData: { pageTitle: msg`Content` },
});

function ContentListPage() {
	const { t } = useLingui();
	const { collection } = useParams({ from: "/_admin/content/$collection" });
	const { locale: localeParam } = useSearch({ from: "/_admin/content/$collection" });
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const toastManager = useKumoToastManager();

	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});
	const { data: currentUser } = useCurrentUser();
	const canFilterByAuthor = (currentUser?.role ?? 0) >= ROLE_CONTRIBUTOR;

	const i18n = manifest?.i18n;

	// Default to defaultLocale when i18n is enabled and no locale specified
	const activeLocale = i18n ? (localeParam ?? i18n.defaultLocale) : undefined;

	// Controlled sort state — passed to the list, and included in the query
	// key so changing direction invalidates the current cursor chain.
	// Default sorts by the collection's dateField, else last-updated.
	// `sortOverride` is the user's explicit choice (null until they click a
	// column), keeping the default reactive as the manifest loads and per-collection.
	const [sortOverride, setSortOverride] = React.useState<ContentListSort | null>(null);
	const sort: ContentListSort = sortOverride ?? {
		field: manifest?.collections[collection]?.dateField ?? "updatedAt",
		direction: "desc",
	};
	React.useEffect(() => setSortOverride(null), [collection]);

	// Server-side search term (debounced inside ContentList). Part of the query
	// key so a new term restarts the cursor chain from a filtered first page.
	const [searchTerm, setSearchTerm] = React.useState("");

	// Filter state. All are part of the query key so changing any of
	// them restarts the cursor chain from a filtered first page.
	const [statusFilter, setStatusFilter] = React.useState<ContentStatusFilter>("all");
	const [authorFilter, setAuthorFilter] = React.useState("");
	const [dateFilter, setDateFilter] = React.useState<ContentDateFilter>(EMPTY_DATE_FILTER);
	const [bylineFilter, setBylineFilter] = React.useState<BylineFilterState>(EMPTY_BYLINE_FILTER);

	// Only the parts that change the result set belong in the query key —
	// `includeInferred` alone, with nothing selected, filters nothing.
	const bylineApiParams = React.useMemo(() => {
		if (!bylineFilter.none && bylineFilter.bylineIds.length === 0) return undefined;
		return {
			bylines: bylineFilter.none ? undefined : bylineFilter.bylineIds,
			bylinesNone: bylineFilter.none,
			includeInferredBylines: bylineFilter.includeInferred,
		};
	}, [bylineFilter]);

	// Match the Date column's browser-local days, then serialize the bounds as UTC instants.
	const dateApiParams = React.useMemo(() => {
		const hasRange = !!dateFilter.from || !!dateFilter.to;
		if (!hasRange) return undefined;
		return {
			dateField: dateFilter.field,
			dateFrom: dateFilter.from
				? new Date(`${dateFilter.from}T00:00:00.000`).toISOString()
				: undefined,
			dateTo: dateFilter.to ? new Date(`${dateFilter.to}T23:59:59.999`).toISOString() : undefined,
		};
	}, [dateFilter]);

	// Authors are collection-wide (the endpoint doesn't scope by locale), so the
	// query key omits locale to avoid refetching/cache-fragmenting on locale
	// switches, and the selection stays valid across locales.
	const { data: authors } = useQuery({
		queryKey: ["content", collection, "authors"],
		queryFn: () => fetchContentAuthors(collection),
		enabled: !!manifest && canFilterByAuthor,
	});

	const contentList = usePagedQuery({
		scope: ["content", collection],
		queryKey: [
			{
				locale: activeLocale,
				sort,
				search: searchTerm,
				status: statusFilter,
				author: authorFilter,
				date: dateApiParams,
				byline: bylineApiParams,
			},
		],
		queryFn: ({ page, perPage }) =>
			fetchContentList(collection, {
				locale: activeLocale,
				page,
				limit: perPage,
				orderBy: sort.field,
				order: sort.direction,
				search: searchTerm || undefined,
				status: statusFilter === "all" ? undefined : statusFilter,
				authorId: authorFilter || undefined,
				...dateApiParams,
				...bylineApiParams,
			}),
		pageSizes: CONTENT_LIST_PAGE_SIZES,
		enabled: !!manifest,
	});

	// A failed trash request (subscribers can't read the trash) only hides the
	// trash rows; it never replaces the list with an error screen.
	const trash = usePagedQuery({
		scope: ["content", collection, "trash"],
		queryKey: [{ locale: activeLocale }],
		queryFn: ({ page, perPage }) =>
			fetchTrashedContent(collection, { locale: activeLocale, page, limit: perPage }),
		pageSizes: CONTENT_LIST_PAGE_SIZES,
		enabled: !!manifest,
	});

	const deleteMutation = useMutation({
		mutationFn: (id: string) => deleteContent(collection, id),
		onSuccess: () => {
			void invalidateContentViews(queryClient);
		},
	});

	const restoreMutation = useMutation({
		mutationFn: (id: string) => restoreContent(collection, id),
		onSuccess: () => {
			void invalidateContentViews(queryClient);
		},
		onError: (mutationError) => {
			toastManager.add({
				title: t`Failed to restore`,
				description: mutationError instanceof Error ? mutationError.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const permanentDeleteMutation = useMutation({
		mutationFn: (id: string) => permanentDeleteContent(collection, id),
		onSuccess: () => {
			void invalidateContentViews(queryClient);
		},
	});

	const duplicateMutation = useMutation({
		mutationFn: (id: string) => duplicateContent(collection, id),
		onSuccess: () => {
			void invalidateContentViews(queryClient);
		},
		onError: (mutationError) => {
			toastManager.add({
				title: t`Failed to duplicate`,
				description: mutationError instanceof Error ? mutationError.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	// Bulk actions run the existing per-entry endpoints through a
	// concurrency-limited queue (runBulkAction) — selection persists across
	// pagination, so an unbounded fan-out could fire hundreds of parallel
	// requests. Per-id failures are collected (not thrown) and returned to
	// ContentList, which keeps the failed rows selected for a retry; the
	// toasts surface the failure count and the list is refetched either way.
	const bulkPublishMutation = useMutation({
		mutationFn: async (ids: string[]) => {
			const { failedIds } = await runBulkAction(ids, (id) =>
				publishContent(collection, id, { locale: activeLocale }),
			);
			return { total: ids.length, failedIds };
		},
		onSuccess: ({ total, failedIds }) => {
			if (failedIds.length === 0) {
				toastManager.add({ title: t`Published ${total} items`, variant: "success" });
			} else {
				toastManager.add({
					title: t`Failed to publish`,
					description: t`${failedIds.length} of ${total} could not be published`,
					variant: "error",
				});
			}
		},
		onSettled: () => {
			void invalidateContentViews(queryClient);
		},
	});

	const bulkUnpublishMutation = useMutation({
		mutationFn: async (ids: string[]) => {
			const { failedIds } = await runBulkAction(ids, (id) =>
				unpublishContent(collection, id, { locale: activeLocale }),
			);
			return { total: ids.length, failedIds };
		},
		onSuccess: ({ total, failedIds }) => {
			if (failedIds.length === 0) {
				toastManager.add({ title: t`Moved ${total} items to draft`, variant: "success" });
			} else {
				toastManager.add({
					title: t`Failed to update`,
					description: t`${failedIds.length} of ${total} could not be updated`,
					variant: "error",
				});
			}
		},
		onSettled: () => {
			void invalidateContentViews(queryClient);
		},
	});

	const bulkDeleteMutation = useMutation({
		mutationFn: async (ids: string[]) => {
			const { failedIds } = await runBulkAction(ids, (id) => deleteContent(collection, id));
			return { total: ids.length, failedIds };
		},
		onSuccess: ({ total, failedIds }) => {
			if (failedIds.length === 0) {
				toastManager.add({ title: t`Moved ${total} items to trash`, variant: "success" });
			} else {
				toastManager.add({
					title: t`Failed to delete`,
					description: t`${failedIds.length} of ${total} could not be deleted`,
					variant: "error",
				});
			}
		},
		onSettled: () => {
			void invalidateContentViews(queryClient);
		},
	});

	// Keep every hook above the early returns below — a render that takes a
	// guard (e.g. `error`) must run the same number of hooks as a full render,
	// or React throws #300 "Rendered fewer hooks than expected" (#1415).
	if (!manifest) {
		return <LoadingScreen />;
	}

	const collectionConfig = manifest.collections[collection];

	if (!collectionConfig) {
		return <NotFoundPage message={t`Collection "${collection}" not found`} />;
	}

	if (contentList.query.error) {
		return <ErrorScreen error={contentList.query.error.message} />;
	}

	const listColumns = (collectionConfig.listColumns ?? []).flatMap((slug) => {
		const field = collectionConfig.fields[slug];
		if (!field) return [];
		return [
			{
				slug,
				label: field.label ?? slug,
				kind: field.kind,
				options: Array.isArray(field.options) ? field.options : undefined,
			},
		];
	});

	const handleLocaleChange = (locale: string) => {
		// Update URL search params without full navigation
		void navigate({
			to: "/content/$collection",
			params: { collection },
			search: { locale: locale || undefined },
		});
	};

	return (
		<ContentList
			collection={collection}
			collectionLabel={collectionConfig.label}
			items={contentList.items}
			pagination={contentList.pagination}
			listColumns={listColumns}
			trashedItems={trash.items}
			trashPagination={trash.pagination}
			isLoading={contentList.query.isLoading}
			isTrashedLoading={trash.query.isLoading}
			trashedCount={trash.pagination.totalCount}
			onDelete={(id) => deleteMutation.mutateAsync(id)}
			onRestore={(id) => restoreMutation.mutate(id)}
			onPermanentDelete={(id) => permanentDeleteMutation.mutateAsync(id)}
			onDuplicate={(id) => duplicateMutation.mutate(id)}
			canDuplicate={(item) => !currentUser || canDuplicateEntry(currentUser, item)}
			i18n={i18n}
			basePath={manifest.basePath}
			activeLocale={activeLocale}
			onLocaleChange={handleLocaleChange}
			urlPattern={collectionConfig.urlPattern}
			titleField={collectionConfig.titleField}
			dateField={collectionConfig.dateField}
			timezone={manifest.timezone ?? "UTC"}
			sort={sort}
			onSortChange={setSortOverride}
			onSearchChange={setSearchTerm}
			statusFilter={statusFilter}
			onStatusFilterChange={setStatusFilter}
			authors={authors}
			authorFilter={authorFilter}
			onAuthorFilterChange={canFilterByAuthor ? setAuthorFilter : undefined}
			dateFilter={dateFilter}
			onDateFilterChange={setDateFilter}
			bylineFilter={bylineFilter}
			onBylineFilterChange={setBylineFilter}
			onBulkPublish={(ids) => bulkPublishMutation.mutateAsync(ids).then((r) => r.failedIds)}
			onBulkUnpublish={(ids) => bulkUnpublishMutation.mutateAsync(ids).then((r) => r.failedIds)}
			onBulkDelete={(ids) => bulkDeleteMutation.mutateAsync(ids).then((r) => r.failedIds)}
			bulkTagTaxonomies={
				(currentUser?.role ?? 0) >= ROLE_EDITOR
					? manifest.taxonomies.filter((taxonomy) => taxonomy.collections.includes(collection))
					: []
			}
			pluginStates={manifest.plugins}
			userRole={currentUser?.role ?? 0}
		/>
	);
}

// Content new route
const contentNewRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content/$collection/new",
	component: ContentNewPage,
	staticData: { fullBleed: true, pageTitle: msg`New content` },
	validateSearch: (search: Record<string, unknown>) => ({
		locale: typeof search.locale === "string" ? search.locale : undefined,
	}),
});

function ContentNewPage() {
	const { collection } = useParams({ from: "/_admin/content/$collection/new" });
	const { locale } = useSearch({ from: "/_admin/content/$collection/new" });
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { t } = useLingui();
	const toastManager = useKumoToastManager();
	const [selectedBylines, setSelectedBylines] = React.useState<BylineCreditInput[]>([]);
	const { data: currentUser } = useCurrentUser();
	const adminLayout = useAdminLayout();

	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});

	// Locale the picker should scope to. URL `?locale=` wins; otherwise
	// fall back to the configured defaultLocale. Single-locale installs
	// resolve to `defaultLocale` too — the server treats that as "use the
	// configured default" so behaviour matches pre-i18n in that case.
	const pickerLocale = locale ?? manifest?.i18n?.defaultLocale;

	// Send the resolved picker locale so the new entry's locale matches
	// the locale the byline picker was scoped to.
	const createMutation = useMutation({
		mutationFn: (data: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		}) => createContent(collection, { ...data, locale: pickerLocale }),
		onSuccess: (result) => {
			void invalidateContentViews(queryClient);
			void navigate({
				to: "/content/$collection/$id",
				params: { collection, id: result.id },
				search: { locale: result.locale },
				ignoreBlocker: true,
			});
		},
		onError: (error) => {
			toastManager.add({
				title: t`Failed to save`,
				description:
					describeContentValidationError(
						error,
						manifest?.collections[collection]?.fields ?? EMPTY_FIELDS,
					) ?? (error instanceof Error ? error.message : t`An error occurred`),
				variant: "error",
			});
		},
	});

	const pluginBlocks = React.useMemo(() => (manifest ? getPluginBlocks(manifest) : []), [manifest]);

	// The picker is locale-pinned to the entry being created so editors
	// only see bylines that will actually hydrate at this locale (per the
	// strict per-locale model from migration 040). Locale is part of the
	// query key so switching locales fetches a fresh slice rather than
	// reusing a stale cache.
	const { data: bylinesData, isSuccess: bylinesLoaded } = useQuery({
		queryKey: ["bylines", "picker", pickerLocale ?? null],
		queryFn: () => fetchBylines({ locale: pickerLocale, limit: 100 }),
		enabled: !!manifest,
	});

	const createBylineMutation = useMutation({
		mutationFn: (values: BylineFormValues) => createByline({ ...values, locale: pickerLocale }),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["bylines"] });
		},
	});

	const updateBylineMutation = useMutation({
		mutationFn: ({ bylineId, values }: { bylineId: string; values: BylineFormValues }) =>
			updateByline(bylineId, values),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["bylines"] });
		},
	});

	// Stable handler identities: these flow into the memoized
	// ContentSettingsPanel, so fresh arrows on every mutation-state flip
	// would defeat the memo. mutate/mutateAsync are referentially stable.
	const handleSave = React.useCallback(
		(payload: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		}) => {
			createMutation.mutate(payload);
		},
		[createMutation.mutate],
	);

	const handleQuickCreateByline = React.useCallback(
		(values: BylineFormValues) => createBylineMutation.mutateAsync(values),
		[createBylineMutation.mutateAsync],
	);

	const handleQuickEditByline = React.useCallback(
		(bylineId: string, values: BylineFormValues) =>
			updateBylineMutation.mutateAsync({ bylineId, values }),
		[updateBylineMutation.mutateAsync],
	);

	if (!manifest) {
		return <LoadingScreen />;
	}

	const collectionConfig = manifest.collections[collection];

	if (!collectionConfig) {
		return <NotFoundPage message={t`Collection "${collection}" not found`} />;
	}

	return (
		<ContentEditor
			collection={collection}
			collectionLabel={collectionConfig.labelSingular || collectionConfig.label}
			fields={collectionConfig.fields}
			isNew
			supportsDrafts={collectionConfig.supports.includes("drafts")}
			entryLocale={pickerLocale}
			i18n={manifest?.i18n}
			isSaving={createMutation.isPending}
			saveError={
				createMutation.isError
					? {
							message:
								describeContentValidationError(createMutation.error, collectionConfig.fields) ??
								createMutation.error.message,
							token: createMutation.submittedAt,
						}
					: undefined
			}
			onSave={handleSave}
			pluginBlocks={pluginBlocks}
			availableBylines={bylinesData?.items}
			availableBylinesLoaded={bylinesLoaded}
			selectedBylines={selectedBylines}
			onBylinesChange={setSelectedBylines}
			onQuickCreateByline={handleQuickCreateByline}
			onQuickEditByline={handleQuickEditByline}
			currentUser={currentUser}
			adminLayout={adminLayout.editor}
			manifest={manifest ?? null}
			timezone={manifest.timezone ?? "UTC"}
		/>
	);
}

// Content edit route
const contentEditRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content/$collection/$id",
	component: ContentEditPage,
	staticData: { fullBleed: true, pageTitle: msg`Edit content` },
	validateSearch: (search) => ({
		...(typeof search.field === "string" && { field: search.field }),
		...(typeof search.locale === "string" && { locale: search.locale }),
		...(typeof search.thread === "string" && { thread: search.thread }),
	}),
});

// Role levels from @emdash-cms/auth
const ROLE_CONTRIBUTOR = 20;
const ROLE_AUTHOR = 30;
const ROLE_EDITOR = 40;

const EMPTY_FIELDS: AdminManifest["collections"][string]["fields"] = {};
/**
 * How long opening an entry keeps its loading state while it joins the entry's room. After that
 * the stored entry shows read-only until the room is ready.
 */
const CO_EDITING_LOADING_CAP_MS = 1500;

function ContentEditPage() {
	const { t } = useLingui();
	const { collection, id } = useParams({
		from: "/_admin/content/$collection/$id",
	});
	const searchParams = useSearch({
		from: "/_admin/content/$collection/$id",
	});
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const toastManager = useKumoToastManager();
	const isEditorDirtyRef = React.useRef(false);
	const [editorItemReset, setEditorItemReset] = React.useState({
		entryId: "",
		token: 0,
		discarded: false,
	});
	const resetEditorItem = React.useCallback(
		(entryId: string, { discarded = false }: { discarded?: boolean } = {}) => {
			setEditorItemReset((previous) => ({ entryId, token: previous.token + 1, discarded }));
		},
		[],
	);
	const handleEditorDirtyChange = React.useCallback((isDirty: boolean) => {
		isEditorDirtyRef.current = isDirty;
	}, []);

	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});

	const i18n = manifest?.i18n;
	const activeLocale = i18n ? (searchParams.locale ?? i18n.defaultLocale) : undefined;
	const collectionFields = manifest?.collections[collection]?.fields ?? EMPTY_FIELDS;

	const {
		data: rawItem,
		isLoading,
		error: itemError,
	} = useQuery({
		queryKey: ["content", collection, id, { locale: activeLocale }],
		queryFn: () => fetchContent(collection, id, { locale: activeLocale }),
		enabled: !i18n || !!activeLocale,
		retry: (failureCount, queryError) =>
			!(queryError instanceof ApiResponseError && queryError.status === 404) && failureCount < 1,
	});
	const { data: currentUser } = useCurrentUser();
	const adminLayout = useAdminLayout();

	// Nothing is withheld until the current user has loaded; the server still
	// refuses what the role can't do.
	const editAccess = rawItem && currentUser ? entryEditAccess(currentUser, rawItem) : "full";
	const canPublish = !rawItem || !currentUser || canPublishEntry(currentUser, rawItem);
	const revisionIdentity = `${collection}:${id}:${activeLocale ?? ""}`;
	// The room repeats a refused save at every update, so each refusal shows once until a save works.
	const refusedSavesRef = React.useRef(new Set<string>());
	const roomRef = React.useRef<RoomEditing | null>(null);
	const reloadOutsideValues = (values: readonly OutsideValue[]) => {
		const terms = values.filter((value) => value === "terms");
		const others = values.filter((value) => value !== "terms");
		if (terms.length > 0) {
			void whenOutsideValuesUnfocused(terms).then(() =>
				queryClient.invalidateQueries({ queryKey: ["entry-terms", collection, id] }),
			);
		}
		if (others.length > 0) {
			void whenOutsideValuesUnfocused(others).then(() =>
				queryClient.invalidateQueries({ queryKey: ["content", collection, id] }),
			);
		}
	};
	const handleRoomEvent = (event: RoomEvent) => {
		switch (event.kind) {
			case "outdated": {
				// The form stays, but a room holding the entry grants no lock to save it with.
				const snapshot = joinSnapshotRef.current;
				joinSnapshotRef.current = null;
				const updated = (description: string) =>
					toastManager.add({ title: t`The admin was updated`, description, variant: "info" });
				const stillHere = t`Your edits are still on this page. Reload it to edit with others.`;
				if (!snapshot || snapshot.identity !== revisionIdentity) {
					updated(stillHere);
					return;
				}
				void saveRecoveryRevision({ collection, id, locale: activeLocale }, snapshot.form).then(
					() =>
						updated(
							t`Your unsaved edits are in a recovery revision. Reload the page to edit with others.`,
						),
					(error: unknown) => {
						toastManager.add({
							title: t`Your unsaved edits couldn’t be kept`,
							description: error instanceof Error ? error.message : t`An error occurred`,
							variant: "error",
						});
						updated(stillHere);
					},
				);
				return;
			}
			case "recovered":
				toastManager.add({
					title: t`Your unsaved edits are in a recovery revision`,
					description: t`Find it in this entry’s revisions.`,
					variant: "info",
				});
				return;
			case "refused": {
				const key = `${revisionIdentity}\n${event.code}\n${event.message}`;
				if (refusedSavesRef.current.has(key)) return;
				refusedSavesRef.current.add(key);
				toastManager.add({
					title: t`Your latest edits couldn’t be saved`,
					description: event.message,
					variant: "error",
				});
				return;
			}
			case "checkpoint":
				refusedSavesRef.current.clear();
				if (event.editedBy.length > 0) {
					void invalidateContentViews(queryClient, { collection, id }, "none");
					void queryClient.invalidateQueries({ queryKey: ["revisions", collection, id] });
					void queryClient.invalidateQueries({ queryKey: ["publishEditedBy", collection, id] });
					// Only the first save after a publish or discard gives the entry a draft of its own.
					if (!rawItem?.draftRevisionId || rawItem.draftRevisionId === rawItem.liveRevisionId) {
						void queryClient.invalidateQueries({ queryKey: ["content", collection, id] });
					}
				}
				return;
			case "values":
				reloadOutsideValues(event.values);
				return;
			case "reconnected":
			case "operation": {
				void invalidateContentViews(queryClient, { collection, id });
				void queryClient.invalidateQueries({ queryKey: ["content", collection, id] });
				void queryClient.invalidateQueries({ queryKey: ["revisions", collection, id] });
				void queryClient.invalidateQueries({ queryKey: ["publishEditedBy", collection, id] });
				if (event.kind === "reconnected" || event.by === currentUser?.id) return;
				const name =
					roomRef.current?.presence.getUsers().find((user) => user.id === event.by)?.name ??
					queryClient
						.getQueryData<{ items: UserListItem[] }>(["users"])
						?.items.find((user) => user.id === event.by)?.name ??
					t`Someone`;
				toastManager.add({
					title: t`${name} changed this entry`,
					description: t`They changed its publishing or schedule, or replaced its draft.`,
				});
				return;
			}
			default:
				return;
		}
	};
	const coEditing = useCoEditing({
		collection,
		entryId: id,
		locale: activeLocale,
		manifest,
		onEvent: handleRoomEvent,
	});
	// The mode the session last settled in. A Take over or Join from single-editor mode keeps the
	// edit lock running while its join is in flight, so the lock's own takeover can follow.
	const [settledCoEditing, setSettledCoEditing] = React.useState<{
		identity: string;
		mode: Exclude<CoEditing["mode"], "pending">;
	} | null>(null);
	const coEditingMode =
		coEditing.mode !== "pending"
			? coEditing.mode
			: settledCoEditing?.identity === revisionIdentity
				? settledCoEditing.mode
				: null;
	// A room owns the document, so after one the form still holds the entry as the page loaded
	// it. The fields wait until the entry's current item replaces it.
	const [leftRoomEntry, setLeftRoomEntry] = React.useState<string | null>(null);
	if (
		coEditing.mode !== "pending" &&
		(settledCoEditing?.identity !== revisionIdentity || settledCoEditing.mode !== coEditing.mode)
	) {
		if (
			settledCoEditing?.identity === revisionIdentity &&
			settledCoEditing.mode === "room" &&
			coEditing.mode === "single-editor"
		) {
			setLeftRoomEntry(revisionIdentity);
		}
		setSettledCoEditing({ identity: revisionIdentity, mode: coEditing.mode });
	}
	const leavingRoom = leftRoomEntry === revisionIdentity;
	React.useEffect(() => {
		if (!leavingRoom) return;
		const identity = revisionIdentity;
		const draftRevisionId = rawItem?.draftRevisionId;
		void Promise.all([
			queryClient.invalidateQueries({ queryKey: ["content", collection, id] }),
			draftRevisionId
				? queryClient.invalidateQueries({ queryKey: ["revision", draftRevisionId] })
				: undefined,
		]).then(() => {
			resetEditorItem(id);
			setLeftRoomEntry((current) => (current === identity ? null : current));
			return undefined;
		});
	}, [leavingRoom]);
	const [loadingCapEntry, setLoadingCapEntry] = React.useState<string | null>(null);
	// The editor stays mounted across a switch to a cached entry, so only one that isn't showing
	// yet waits for the room.
	const editorShownRef = React.useRef(false);
	// A reset drops the replica. Until the next one syncs, the form would show the entry as the
	// page loaded it, so the fields wait for it. Values outside the document still save as they do
	// in the room.
	const lastRoomRef = React.useRef<RoomEditing | null>(null);
	if (coEditing.mode === "room") lastRoomRef.current = coEditing.room;
	const resetting = coEditing.mode === "pending" && coEditingMode === "room";
	const waitingForRoom =
		coEditingMode === null && !editorShownRef.current && loadingCapEntry !== revisionIdentity;
	React.useEffect(() => {
		if (!waitingForRoom) return;
		const timer = window.setTimeout(
			setLoadingCapEntry,
			CO_EDITING_LOADING_CAP_MS,
			revisionIdentity,
		);
		return () => window.clearTimeout(timer);
	}, [waitingForRoom, revisionIdentity]);
	// A reload the user turns down in the browser's prompt leaves the tab as it was.
	const lastRoomViewRef = React.useRef<Extract<CoEditing, { mode: "room" }> | null>(null);
	if (coEditing.mode === "room") lastRoomViewRef.current = coEditing;
	else if (coEditing.mode !== "reloading") lastRoomViewRef.current = null;
	const roomView =
		coEditing.mode === "room"
			? coEditing
			: coEditing.mode === "reloading"
				? lastRoomViewRef.current
				: null;
	roomRef.current = roomView?.room ?? (resetting ? lastRoomRef.current : null);
	const roomBlocked = roomView
		? roomView.offline || !roomView.editable || roomView.kept !== null
		: resetting || leavingRoom;
	/** Edits from before joining whose recovery revision failed, which the person can copy or keep again. */
	const [unkeptEdits, setUnkeptEdits] = React.useState<{
		identity: string;
		form: RecoveryInput;
		/** Null until a recovery revision has failed. */
		error: string | null;
		retrying: boolean;
	} | null>(null);
	if (unkeptEdits && unkeptEdits.identity !== revisionIdentity) setUnkeptEdits(null);
	const shownIdentityRef = React.useRef(revisionIdentity);
	shownIdentityRef.current = revisionIdentity;
	// A recovery that lands after a switch to another entry leaves that entry's edits alone.
	const keepEdits = async (identity: string, form: RecoveryInput) => {
		try {
			await saveRecoveryRevision({ collection, id, locale: activeLocale }, form);
		} catch (error) {
			const message = error instanceof Error ? error.message : t`An error occurred`;
			setUnkeptEdits((current) =>
				current?.identity === identity ||
				(current === null && shownIdentityRef.current === identity)
					? { identity, form, error: message, retrying: false }
					: current,
			);
			return;
		}
		setUnkeptEdits((current) => (current?.identity === identity ? null : current));
		if (shownIdentityRef.current === identity) handleRoomEvent({ kind: "recovered" });
	};
	let roomSync: SyncProblem | null | undefined;
	if (coEditing.mode === "pending") {
		roomSync = { kind: "joining", waiting: coEditing.waiting };
	} else if (roomView && unkeptEdits?.error != null) {
		const { identity, form, error } = unkeptEdits;
		roomSync = {
			kind: "not-kept",
			error,
			retrying: unkeptEdits.retrying,
			copy: () => copyEditsText(collectionFields, (name) => form.data[name]),
			retry: () => {
				setUnkeptEdits({ ...unkeptEdits, retrying: true });
				void keepEdits(identity, form);
			},
		};
	} else if (roomView?.kept) {
		roomSync = {
			kind: "not-saved",
			reason: roomView.kept,
			reload: coEditing.mode === "room" ? roomView.reload : () => window.location.reload(),
		};
	} else if (roomView) {
		roomSync = roomView.offline ? { kind: "offline", unreachable: roomView.unreachable } : null;
	}
	const sendReferencesRef = React.useRef<(() => Promise<boolean>) | null>(null);
	/** With `draft`, for an operation that takes the draft, which a reference change saves to. */
	const prepareRoomOperation = React.useCallback(
		async ({ draft = false }: { draft?: boolean } = {}) => {
			const room = roomRef.current;
			if (!room) return;
			const notSaved = t`Your edits couldn’t be saved, so this didn’t run. Try again.`;
			if (draft && !(await (sendReferencesRef.current?.() ?? true))) throw new Error(notSaved);
			try {
				await room.whenCovered({ save: true });
			} catch (error) {
				throw new Error(
					error instanceof RoomSaveError && error.reason === "refused" ? error.message : notSaved,
					{ cause: error },
				);
			}
		},
		[t],
	);
	const inRoom = roomView !== null;
	const roomOperations = React.useMemo(
		() => ({ prepare: prepareRoomOperation, blocked: roomBlocked, inRoom }),
		[prepareRoomOperation, roomBlocked, inRoom],
	);
	const toastManagerRef = React.useRef(toastManager);
	toastManagerRef.current = toastManager;
	/** Shows a failure the operation's control has nowhere to show, and passes it on. */
	const failWithToast = React.useCallback(
		(title: string) =>
			(error: unknown): never => {
				toastManagerRef.current.add({
					title,
					description: error instanceof Error ? error.message : t`An error occurred`,
					variant: "error",
				});
				throw error;
			},
		[t],
	);
	const handlePreviewNotSaved = React.useCallback(() => {
		toastManagerRef.current.add({
			title: t`Preview opens once your edits are saved`,
			description: t`Try again in a moment.`,
			variant: "error",
		});
	}, [t]);
	const entryDeleted = coEditing.mode === "single-editor" && coEditing.deleted;
	const showsEditor =
		Boolean(manifest?.collections[collection]) &&
		!isLoading &&
		!(itemError && !rawItem) &&
		!waitingForRoom &&
		!(coEditing.mode === "reloading" && !roomView);
	React.useLayoutEffect(() => {
		editorShownRef.current = showsEditor;
	});
	// While the first join is in flight, the fields can still remount into a room, losing the focus
	// and open blocks a field link gave them. A room that is full or busy can take any number of
	// retries, so the link doesn't wait for those.
	const fieldLinkReady =
		showsEditor && (coEditing.mode !== "pending" || coEditing.waiting) && !leavingRoom;
	const entryLock = useEntryLock({
		collection,
		entryId: id,
		locale: activeLocale,
		ready:
			Boolean(rawItem) && editAccess !== null && coEditingMode === "single-editor" && !entryDeleted,
	});
	const readFormRef = React.useRef<(() => RecoveryInput) | null>(null);
	/**
	 * Unsaved single-editor edits as a Take over or Join found them. A room's document replaces
	 * the form, so a room keeps them in a recovery revision. In single-editor mode the lock's
	 * takeover keeps the form, which autosaves them.
	 */
	const joinSnapshotRef = React.useRef<{
		from: CoEditing;
		identity: string;
		form: RecoveryInput;
	} | null>(null);
	const takeOverOrJoin = () => {
		if (coEditing.mode !== "single-editor") return;
		const form = isEditorDirtyRef.current ? readFormRef.current?.() : undefined;
		joinSnapshotRef.current = form ? { from: coEditing, identity: revisionIdentity, form } : null;
		coEditing.takeOver(entryLock.takeOver, { unsaved: Boolean(form) });
	};
	React.useEffect(() => {
		const snapshot = joinSnapshotRef.current;
		// Until the session answers the click, it shows the view the click came from.
		if (!snapshot || coEditing === snapshot.from || coEditing.mode === "pending") return;
		joinSnapshotRef.current = null;
		if (coEditing.mode !== "room" || snapshot.identity !== revisionIdentity) return;
		setUnkeptEdits({
			identity: snapshot.identity,
			form: snapshot.form,
			error: null,
			retrying: true,
		});
		void keepEdits(snapshot.identity, snapshot.form);
	}, [coEditing]);
	const revisionTokensRef = React.useRef(new Map<string, string | undefined>());
	const revisionVersionsRef = React.useRef(new Map<string, number>());
	// The draft revision of the entry version each token names, which an autosave sent with that
	// token replaces.
	const tokenDraftRevisionsRef = React.useRef(new Map<string, string | null>());
	const activeRevisionEntryRef = React.useRef("");
	if (activeRevisionEntryRef.current !== revisionIdentity) {
		activeRevisionEntryRef.current = revisionIdentity;
		revisionTokensRef.current.delete(id);
		revisionVersionsRef.current.delete(id);
		tokenDraftRevisionsRef.current.delete(id);
	}
	const recordWriteRevision = React.useCallback(
		(entryId: string, item: Pick<ContentItem, "_rev" | "draftRevisionId">) => {
			if (!item._rev) return;
			revisionTokensRef.current.set(entryId, item._rev);
			tokenDraftRevisionsRef.current.set(entryId, item.draftRevisionId ?? null);
			const version = decodeRevVersion(item._rev);
			if (typeof version === "number") revisionVersionsRef.current.set(entryId, version);
		},
		[],
	);
	// Explicit resets can apply a read while the parent still sees a dirty form.
	const handleEditorItemApplied = React.useCallback(
		(item: ContentItem) => {
			const storedVersion = revisionVersionsRef.current.get(item.id);
			if (shouldAdoptRevision(storedVersion, item._rev)) {
				recordWriteRevision(item.id, item);
			}
		},
		[recordWriteRevision],
	);
	React.useLayoutEffect(() => {
		if (!rawItem?._rev || isEditorDirtyRef.current) return;
		handleEditorItemApplied(rawItem);
	}, [rawItem?._rev, rawItem?.id, handleEditorItemApplied]);
	const editorSaveQueueRef = React.useRef<Promise<void>>(Promise.resolve());
	/** What each entry last put in the queue, until it has finished. */
	const queuedSavesRef = React.useRef(new Map<string, Promise<undefined>>());
	/** Unpublish requests still running, by entry. */
	const unpublishRequestsRef = React.useRef(new Map<string, Promise<void>>());
	// Written together with the conflict state rather than on render, so a save
	// that runs before the next render still sees the conflict.
	const conflictedEntryIdRef = React.useRef("");
	/** The entry the editor shows, or null once the page has closed. */
	const openEntryIdRef = React.useRef<string | null>(id);
	React.useEffect(() => {
		openEntryIdRef.current = id;
		return () => {
			openEntryIdRef.current = null;
		};
	}, [id]);
	const serializeEditorSave = React.useCallback(
		<T,>(
			// An action that sends nothing itself returns `earlierSave`, so it fails with that save.
			operation: (earlierSave: Promise<undefined> | undefined) => Promise<T>,
			{ explicitSave = false, allowConflict = false } = {},
		) => {
			const savesOverConflict = explicitSave && conflictedEntryIdRef.current === id;
			const earlierSave = queuedSavesRef.current.get(id);
			const result = editorSaveQueueRef.current.then(() => {
				// The token the recovery fetched is only for a save the writer starts
				// while the conflict shows; anything else would write over a version
				// they have not seen.
				if (!savesOverConflict && !allowConflict && conflictedEntryIdRef.current === id) {
					throw new Error(
						t`This entry changed somewhere else. Save anyway, or reload to get the newer version.`,
					);
				}
				return operation(earlierSave);
			});
			const queued = result.then(() => undefined);
			queuedSavesRef.current.set(id, queued);
			const finish = () => {
				if (queuedSavesRef.current.get(id) === queued) queuedSavesRef.current.delete(id);
			};
			editorSaveQueueRef.current = queued.then(finish, finish);
			return result;
		},
		[id, t],
	);
	/** Publish requests still running, by entry. */
	const publishRequestsRef = React.useRef(new Map<string, Promise<void>>());
	/** The entries with a publish or unpublish request still running. */
	const [publishingEntries, setPublishingEntries] = React.useState<ReadonlySet<string>>(new Set());

	const handleFieldFocused = React.useCallback(() => {
		const { field: _, ...preservedSearch } = searchParams;
		void navigate({ search: preservedSearch as never, replace: true });
	}, [searchParams, navigate]);

	React.useEffect(() => {
		if (typeof searchParams.field !== "string" || !fieldLinkReady) return;
		const rootField = searchParams.field.split(".")[0] ?? "";
		const rootDefinition = (roomView?.manifest?.collections[collection]?.fields ??
			collectionFields)[rootField];
		// Blocks fields reveal and focus their own nested controls after mounting them.
		if (searchParams.field.includes(".") && rootDefinition?.kind === "blocks") return;

		const timeoutId = requestIdleCallback(() => {
			const el = document.getElementById(`field-${searchParams.field}`);
			if (el) {
				el.scrollIntoView({ behavior: "smooth", block: "center" });
				el.focus();
				handleFieldFocused();
			}
		});
		return () => cancelIdleCallback(timeoutId);
	}, [
		searchParams,
		fieldLinkReady,
		handleFieldFocused,
		roomView?.manifest,
		collection,
		collectionFields,
	]);

	// Fetch translations when i18n is enabled
	const { data: translationsData } = useQuery({
		queryKey: ["translations", collection, id],
		queryFn: () => fetchTranslations(collection, id),
		enabled: !!i18n && !!rawItem,
	});

	// When a draft revision exists, fetch its data for the editor form.
	// The content table holds published data; the draft revision holds
	// the editor's working copy.
	const { data: draftRevision } = useQuery({
		queryKey: ["revision", rawItem?.draftRevisionId],
		queryFn: () => fetchRevision(rawItem!.draftRevisionId!),
		enabled: !!rawItem?.draftRevisionId,
	});

	// Merge draft revision data into the item for the editor.
	// The item's metadata (id, status, slug, etc.) comes from the content table;
	// the data fields come from the draft revision if available.
	const item = React.useMemo(() => {
		if (!rawItem) return undefined;
		if (!draftRevision?.data) return rawItem;
		// Strip revision metadata keys (prefixed with _)
		const draftData: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(draftRevision.data)) {
			if (!key.startsWith("_")) {
				draftData[key] = value;
			}
		}
		// Draft slug override
		const draftSlug =
			typeof draftRevision.data._slug === "string" ? draftRevision.data._slug : rawItem.slug;
		return {
			...rawItem,
			slug: draftSlug,
			data: { ...rawItem.data, ...draftData },
		};
	}, [rawItem, draftRevision]);

	// Fetch users list for author selector (only if user is editor+)
	const { data: usersData } = useQuery({
		queryKey: ["users"],
		queryFn: () => fetchUsers({ limit: 100 }),
		enabled: !!currentUser && currentUser.role >= ROLE_EDITOR,
		staleTime: 5 * 60 * 1000,
	});

	// Picker is locale-pinned to the entry being edited. The credit
	// hydration server-side is strict per locale (migration 040), so the
	// picker must show only bylines that will actually render at this
	// locale — otherwise the editor adds a credit that silently vanishes
	// after autosave. Query disabled until `rawItem.locale` resolves so a
	// transient `undefined` doesn't populate the cache with default-locale
	// data.
	const itemLocale = rawItem?.locale ?? undefined;
	const autosaveCompletionSequenceRef = React.useRef(0);
	const [autosaveCompletion, setAutosaveCompletion] = React.useState({ entryId: "", token: 0 });
	const autosaveRejectionSequenceRef = React.useRef(0);
	const [autosaveRejection, setAutosaveRejection] = React.useState({ entryId: "", token: 0 });
	const [editorSavePendingCounts, setEditorSavePendingCounts] = React.useState<
		ReadonlyMap<string, number>
	>(new Map());
	const updateEditorSavePendingCount = React.useCallback((entryId: string, delta: 1 | -1) => {
		setEditorSavePendingCounts((previous) => {
			const next = new Map(previous);
			const count = Math.max((next.get(entryId) ?? 0) + delta, 0);
			if (count === 0) next.delete(entryId);
			else next.set(entryId, count);
			return next;
		});
	}, []);
	const recordAutosaveCompletion = React.useCallback((entryId: string) => {
		autosaveCompletionSequenceRef.current += 1;
		setAutosaveCompletion({ entryId, token: autosaveCompletionSequenceRef.current });
	}, []);
	const recordAutosaveRejection = React.useCallback((entryId: string) => {
		autosaveRejectionSequenceRef.current += 1;
		setAutosaveRejection({ entryId, token: autosaveRejectionSequenceRef.current });
	}, []);
	const [conflictedEntryId, setConflictedEntryIdState] = React.useState("");
	const setConflictedEntryId = React.useCallback((next: React.SetStateAction<string>) => {
		conflictedEntryIdRef.current =
			typeof next === "function" ? next(conflictedEntryIdRef.current) : next;
		setConflictedEntryIdState(conflictedEntryIdRef.current);
	}, []);
	const { data: bylinesData, isSuccess: bylinesLoaded } = useQuery({
		queryKey: ["bylines", "picker", itemLocale ?? null],
		queryFn: () => fetchBylines({ locale: itemLocale, limit: 100 }),
		enabled: !!itemLocale,
	});

	const createBylineMutation = useMutation({
		mutationFn: (values: BylineFormValues) => createByline({ ...values, locale: itemLocale }),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["bylines"] });
		},
	});

	const updateBylineMutation = useMutation({
		mutationFn: ({ bylineId, values }: { bylineId: string; values: BylineFormValues }) =>
			updateByline(bylineId, values),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["bylines"] });
		},
	});

	const handleContentUpdateSuccess = React.useCallback(
		async (targetId: string, savedItem: ContentItem, targetCollection = collection) => {
			// Invalidate by (collection, id) prefix without the locale object: the
			// editor's read query is keyed `{ locale: activeLocale }` (undefined when
			// i18n is off) while `rawItem.locale` is the DB default "en", so a
			// locale-scoped invalidation key would not match and the item would never
			// refetch — leaving the publish/save buttons stale until a hard refresh.
			const contentRefresh = queryClient.invalidateQueries({
				queryKey: ["content", targetCollection, targetId],
			});
			void invalidateContentViews(queryClient, { collection: targetCollection, id: targetId });
			// Also invalidate revisions since a new one was created
			void queryClient.invalidateQueries({
				queryKey: ["revisions", targetCollection, targetId],
			});
			// Invalidate the cached draft revision so stale data doesn't overwrite the form
			if (savedItem.draftRevisionId) {
				await queryClient.invalidateQueries({
					queryKey: ["revision", savedItem.draftRevisionId],
				});
			}
			await contentRefresh;
		},
		[collection, queryClient],
	);
	const recoverFromSaveConflict = React.useCallback(
		async (
			entryId: string,
			targetCollection = collection,
			targetLocale = rawItem?.locale ?? activeLocale,
		) => {
			setConflictedEntryId(entryId);
			try {
				const server = await fetchContent(targetCollection, entryId, { locale: targetLocale });
				recordWriteRevision(entryId, server);
				return true;
			} catch {
				// Dropping the refused token would make the next save a blind write, so
				// it stays. Offering to save over a version that could not be read
				// would promise a write the server refuses again.
				setConflictedEntryId((conflicted) => (conflicted === entryId ? "" : conflicted));
				return false;
			}
		},
		[activeLocale, collection, rawItem?.locale, recordWriteRevision],
	);
	// Once the editor has moved off an entry, only a toast can tell the writer a save failed.
	const editorShows = React.useCallback(
		(entryId: string) => openEntryIdRef.current === entryId,
		[],
	);
	const recoverInEditor = React.useCallback(
		async (error: unknown, entryId: string) =>
			editorShows(entryId) &&
			isSaveConflict(error) &&
			(await recoverFromSaveConflict(entryId)) &&
			editorShows(entryId),
		[editorShows, recoverFromSaveConflict],
	);
	const [editorSaveError, setEditorSaveError] = React.useState<
		| {
				entryId: string;
				message: string;
				title: string;
				token: number;
		  }
		| undefined
	>();
	React.useEffect(() => {
		setEditorSaveError(undefined);
	}, [id]);
	const clearEditorSaveError = (entryId: string) => {
		setEditorSaveError((current) => (current?.entryId === entryId ? undefined : current));
	};
	const handleContentUpdateError = React.useCallback(
		(
			error: unknown,
			targetId: string,
			source: "editor" | "autosave" | "auxiliary" | "outside",
			toastTitle = t`Failed to save`,
		) => {
			if (editorShows(targetId) && entryLock.reportWriteError(error, targetId)) return;
			const message =
				describeContentValidationError(error, collectionFields) ??
				(error instanceof Error ? error.message : t`An error occurred`);
			if ((source === "editor" || source === "autosave") && editorShows(targetId)) {
				setEditorSaveError((current) => ({
					entryId: targetId,
					message,
					title: toastTitle,
					token: (current?.token ?? 0) + 1,
				}));
			}
			toastManager.add({ title: toastTitle, description: message, variant: "error" });
		},
		[collectionFields, editorShows, entryLock.reportWriteError, t, toastManager],
	);

	const updateMutation = useMutation({
		mutationFn: async ({
			targetCollection,
			targetId,
			targetLocale,
			source,
			changes,
		}: ContentUpdateMutationInput) => {
			const savedItem = await updateContent(
				targetCollection,
				targetId,
				{
					...changes,
					_rev: source === "outside" ? undefined : revisionTokensRef.current.get(targetId),
				},
				{ locale: targetLocale },
			);
			recordWriteRevision(targetId, savedItem);
			return savedItem;
		},
		onMutate: (variables) => {
			if (variables.source === "editor") {
				updateEditorSavePendingCount(variables.targetId, 1);
			}
		},
		onSuccess: (savedItem, variables) => {
			// Only a save the writer started resolves the conflict. An author or SEO
			// write carries the recovered token too, and clearing the notice for one
			// would hand the editor's stale copy a token the server accepts.
			if (variables.source === "editor") {
				clearEditorSaveError(variables.targetId);
				setConflictedEntryId((current) => (current === variables.targetId ? "" : current));
				// The editor holds back autosave on leaving while the last one counts as failed.
				if (autosaveMutation.isError && autosaveMutation.variables?.targetId === variables.targetId)
					autosaveMutation.reset();
			}
			void handleContentUpdateSuccess(
				variables.targetId,
				savedItem,
				variables.targetCollection,
			).then(() => {
				if (variables.source === "editor") resetEditorItem(variables.targetId);
				return undefined;
			});
		},
		onError: async (error, variables) => {
			if (await recoverInEditor(error, variables.targetId)) return;
			// The outside save reads the entry again and retries, and reports the last failure.
			if (variables.source === "outside" && isListConflict(error)) return;
			handleContentUpdateError(error, variables.targetId, variables.source);
		},
		onSettled: (_, __, variables) => {
			if (variables.source === "editor") {
				updateEditorSavePendingCount(variables.targetId, -1);
			}
		},
	});
	const publishedAtMutation = useMutation({
		mutationFn: async ({
			targetCollection,
			targetId,
			targetLocale,
			publishedAt,
			startedInRoom,
		}: EntryMutationTarget & { publishedAt: string; startedInRoom: boolean }) => {
			const savedItem = await updateContent(
				targetCollection,
				targetId,
				{
					publishedAt,
					_rev: startedInRoom ? undefined : revisionTokensRef.current.get(targetId),
				},
				{ locale: targetLocale },
			);
			recordWriteRevision(targetId, savedItem);
			return savedItem;
		},
		onSuccess: (savedItem, { targetCollection, targetId }) => {
			setConflictedEntryId((current) => (current === targetId ? "" : current));
			void handleContentUpdateSuccess(targetId, savedItem, targetCollection);
		},
		// The publication-date dialog shows the failure.
		onError: async (error, { targetCollection, targetId, targetLocale }) => {
			if (isSaveConflict(error) && editorShows(targetId))
				await recoverFromSaveConflict(targetId, targetCollection, targetLocale);
		},
	});

	// Autosave mutation - skips revision creation
	const autosaveMutation = useMutation({
		// Read when the autosave starts, after any autosave queued before it has landed. The cached
		// entry can lag behind the token while a save's read of it is still on its way.
		onMutate: ({ targetCollection, targetId }: AutosaveMutationInput) => {
			const tokenDrafts = tokenDraftRevisionsRef.current;
			return {
				previousDraftId: tokenDrafts.has(targetId)
					? (tokenDrafts.get(targetId) ?? null)
					: (queryClient.getQueryData<ContentItem>([
							"content",
							targetCollection,
							targetId,
							{ locale: activeLocale },
						])?.draftRevisionId ?? null),
			};
		},
		mutationFn: async ({
			targetCollection,
			targetId,
			targetLocale,
			changes,
			keepReplacedRevision,
		}: AutosaveMutationInput) => {
			const savedItem = await updateContent(
				targetCollection,
				targetId,
				{
					...changes,
					skipRevision: !keepReplacedRevision,
					_rev: revisionTokensRef.current.get(targetId),
				},
				{ locale: targetLocale },
			);
			recordWriteRevision(targetId, savedItem);
			return savedItem;
		},
		onSuccess: (savedItem, variables, started) => {
			clearEditorSaveError(variables.targetId);
			setConflictedEntryId((current) => (current === variables.targetId ? "" : current));
			recordAutosaveCompletion(variables.targetId);
			patchAutosaveQueries(queryClient, {
				collection: variables.targetCollection,
				id: variables.targetId,
				savedItem,
				payload: {
					data: variables.changes.data,
					slug: variables.changes.slug,
				},
				referenceRows: variables.referenceRows,
				fields: manifest?.collections[variables.targetCollection]?.fields ?? EMPTY_FIELDS,
				previousDraftId: started?.previousDraftId ?? null,
				keepPreviousDraft: Boolean(variables.keepReplacedRevision),
			});
			// Keep the cache fresh without refetching older server state back into the form
			// while the user is still typing.
			void invalidateContentViews(
				queryClient,
				{ collection: variables.targetCollection, id: variables.targetId },
				"none",
			);
		},
		onError: async (err, variables) => {
			if (await recoverInEditor(err, variables.targetId)) return;
			if (isTerminalRequestError(err)) recordAutosaveRejection(variables.targetId);
			handleContentUpdateError(err, variables.targetId, "autosave", t`Autosave failed`);
		},
	});

	const publishMutation = useMutation({
		mutationFn: ({ targetCollection, targetId, targetLocale, revision }: PublishMutationInput) =>
			publishContent(targetCollection, targetId, { locale: targetLocale, _rev: revision }),
		onSuccess: (publishedItem, { targetCollection, targetId, savedReferences }) => {
			recordWriteRevision(targetId, publishedItem);
			// A selection the preceding save sent is in no cached page yet, so the
			// entry is read again instead of keeping the pages from before it.
			queryClient.setQueriesData<ContentItem>(
				{ queryKey: ["content", targetCollection, targetId] },
				(cached) => ({
					...publishedItem,
					references:
						publishedItem.references ?? (savedReferences ? undefined : cached?.references),
				}),
			);
			if (savedReferences) {
				void queryClient.invalidateQueries({ queryKey: ["content", targetCollection, targetId] });
			}
			void invalidateContentViews(queryClient, { collection: targetCollection, id: targetId });
			void queryClient.invalidateQueries({ queryKey: ["revisions", targetCollection, targetId] });
			toastManager.add({ title: t`Published`, description: t`Content is now live` });
		},
		onError: (error, { targetId }) => {
			if (entryLock.reportWriteError(error, targetId)) return;
			toastManager.add({
				title: t`Failed to publish`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const unpublishMutation = useMutation({
		mutationFn: ({
			targetCollection,
			targetId,
			targetLocale,
			revision,
		}: EntryMutationTarget & { revision: string | undefined }) =>
			unpublishContent(targetCollection, targetId, { locale: targetLocale, _rev: revision }),
		onSuccess: (unpublishedItem, { targetCollection, targetId }) => {
			recordWriteRevision(targetId, unpublishedItem);
			void queryClient.invalidateQueries({
				queryKey: ["content", targetCollection, targetId],
			});
			void invalidateContentViews(queryClient, { collection: targetCollection, id: targetId });
			void queryClient.invalidateQueries({ queryKey: ["revisions", targetCollection, targetId] });
			toastManager.add({ title: t`Unpublished`, description: t`Content removed from public view` });
		},
		onError: (error, { targetId }) => {
			if (entryLock.reportWriteError(error, targetId)) return;
			toastManager.add({
				title: t`Failed to unpublish`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const discardDraftMutation = useMutation({
		mutationFn: ({ targetCollection, targetId, targetLocale }: EntryMutationTarget) =>
			discardDraft(targetCollection, targetId, { locale: targetLocale }),
		onSuccess: async (discardedItem, { targetCollection, targetId }) => {
			setConflictedEntryId((conflicted) => (conflicted === targetId ? "" : conflicted));
			recordWriteRevision(targetId, discardedItem);
			await queryClient.invalidateQueries({
				queryKey: ["content", targetCollection, targetId],
			});
			void invalidateContentViews(queryClient, { collection: targetCollection, id: targetId });
			void queryClient.invalidateQueries({ queryKey: ["revisions", targetCollection, targetId] });
			resetEditorItem(targetId, { discarded: true });
			toastManager.add({
				title: t`Changes discarded`,
				description: t`Reverted to published version`,
			});
		},
	});
	const applyScheduleChange = React.useCallback(
		async (
			changedItem: ContentItem,
			savedItem?: ContentItem,
			savedPayload?: { references?: Record<string, string[]> },
		) => {
			// An earlier save can have landed without its content being read yet. The cached copy is
			// older than that save, so it must not take the new revision token. The entry is read
			// again instead, which replaces a running read only while the entry is on screen.
			const savedContentUnread =
				!savedItem &&
				queryClient
					.getQueryCache()
					.findAll({ queryKey: ["content", collection, id] })
					.some(({ state }) => state.isInvalidated);
			await queryClient.cancelQueries({
				queryKey: ["content", collection, id],
				type: savedContentUnread ? "inactive" : "all",
			});
			const currentChangedItem = changedItem._rev
				? changedItem
				: await fetchContent(collection, id, { locale: rawItem?.locale ?? activeLocale });
			recordWriteRevision(id, currentChangedItem);
			if (savedContentUnread) {
				void queryClient.invalidateQueries({ queryKey: ["content", collection, id] });
				return;
			}
			queryClient.setQueriesData<ContentItem>(
				{ queryKey: ["content", collection, id] },
				(existing) => {
					const currentItem = savedItem ?? existing;
					return currentItem
						? {
								...currentItem,
								...currentChangedItem,
								data: currentItem.data,
								slug: currentItem.slug,
								byline: currentItem.byline ?? existing?.byline,
								bylines: currentItem.bylines ?? existing?.bylines,
								references: savedPayload?.references
									? undefined
									: (currentItem.references ?? existing?.references),
							}
						: currentChangedItem;
				},
			);
			// The save's own refetch was cancelled above, so a selection it sent is
			// in no cached page yet.
			if (savedPayload?.references) {
				void queryClient.invalidateQueries({ queryKey: ["content", collection, id] });
			}
		},
		[activeLocale, collection, id, queryClient, rawItem?.locale, recordWriteRevision],
	);
	const scheduleMutation = useMutation({
		mutationFn: ({
			targetCollection,
			targetId,
			targetLocale,
			scheduledAt,
		}: EntryMutationTarget & { scheduledAt: string }) =>
			scheduleContent(targetCollection, targetId, scheduledAt, { locale: targetLocale }),
		onSuccess: (_, { targetCollection, targetId }) => {
			void invalidateContentViews(queryClient, { collection: targetCollection, id: targetId });
			toastManager.add({
				title: t`Scheduled`,
				description: t`Content has been scheduled for publishing`,
			});
		},
	});

	const unscheduleMutation = useMutation({
		mutationFn: ({ targetCollection, targetId, targetLocale }: EntryMutationTarget) =>
			unscheduleContent(targetCollection, targetId, { locale: targetLocale }),
		onSuccess: (_, { targetCollection, targetId }) => {
			void invalidateContentViews(queryClient, { collection: targetCollection, id: targetId });
			toastManager.add({
				title: t`Unscheduled`,
				description: t`Content reverted to draft`,
			});
		},
		onError: (error, { targetId }) => {
			if (entryLock.reportWriteError(error, targetId)) return;
			toastManager.add({
				title: t`Failed to unschedule`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	// Create translation mutation
	const translateMutation = useMutation({
		mutationFn: (locale: string) =>
			createContent(collection, {
				data: rawItem?.data ?? {},
				slug: rawItem?.slug ?? undefined,
				locale,
				translationOf: id,
			}),
		onSuccess: (result) => {
			void invalidateContentViews(queryClient);
			void navigate({
				to: "/content/$collection/$id",
				params: { collection, id: result.id },
				search: { locale: result.locale },
			});
			toastManager.add({
				title: t`Translation created`,
				description: t`Created ${result.locale?.toUpperCase() ?? t`new`} translation`,
			});
		},
		onError: (error) => {
			toastManager.add({
				title: t`Failed to create translation`,
				description:
					describeContentValidationError(error, collectionFields) ??
					(error instanceof Error ? error.message : t`An error occurred`),
				variant: "error",
			});
		},
	});

	const deleteMutation = useMutation({
		mutationFn: () => deleteContent(collection, id, { locale: rawItem?.locale ?? activeLocale }),
		onSuccess: () => {
			void invalidateContentViews(queryClient);
			void navigate({
				to: "/content/$collection",
				params: { collection },
				search: { locale: activeLocale },
				ignoreBlocker: true,
			});
		},
	});

	// A room's editors keep the manifest the session joined with. A schema change closes the room
	// for this client as outdated, and the admin reloads.
	const editorManifest = roomView?.manifest ?? manifest;
	const pluginBlocks = React.useMemo(
		() => (editorManifest ? getPluginBlocks(editorManifest) : []),
		[editorManifest],
	);

	// Stable handler identities: these flow into the memoized
	// ContentSettingsPanel, so fresh arrows on every mutation-state flip
	// (twice per autosave cycle) would defeat the memo. mutate/mutateAsync
	// are referentially stable.
	const handleSave = React.useCallback(
		(payload: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		}) =>
			serializeEditorSave(
				() =>
					updateMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						source: "editor",
						changes: payload,
					}),
				{ explicitSave: true },
			),
		[
			activeLocale,
			collection,
			id,
			rawItem?.locale,
			serializeEditorSave,
			updateMutation.mutateAsync,
		],
	);

	const handleAutosave = React.useCallback(
		(payload: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
			referenceRows?: Record<string, ReferenceEntryRow[]>;
			keepReplacedRevision?: boolean;
		}) => {
			const { referenceRows, keepReplacedRevision, ...changes } = payload;
			const saved = serializeEditorSave(() =>
				autosaveMutation.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					changes,
					referenceRows,
					keepReplacedRevision,
				}),
			);
			void saved.catch(() => undefined);
			return saved;
		},
		[
			activeLocale,
			autosaveMutation.mutateAsync,
			collection,
			id,
			rawItem?.locale,
			serializeEditorSave,
		],
	);
	const saveOutsideValues = React.useCallback(
		async (
			values:
				| OutsideValueChanges
				| ((latest: ContentItem) => OutsideValueChanges | Promise<OutsideValueChanges>),
		): Promise<ContentItem> => {
			for (let attempt = 1; ; attempt++) {
				let changes = values;
				if (typeof changes === "function") {
					try {
						// oxlint-disable-next-line no-await-in-loop -- a retry rebases on a fresh read
						const latest = await queryClient.fetchQuery({
							queryKey: ["content", collection, id, { locale: activeLocale }],
							queryFn: () => fetchContent(collection, id, { locale: activeLocale }),
							staleTime: 0,
						});
						// oxlint-disable-next-line no-await-in-loop -- a retry rebases on a fresh read
						changes = await changes(latest);
					} catch (error) {
						handleContentUpdateError(error, id, "outside");
						throw error;
					}
				}
				try {
					// oxlint-disable-next-line no-await-in-loop -- one attempt at a time
					return await updateMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						source: "outside",
						// Reference edges save as autosaves do, without a revision.
						changes: changes.references ? { ...changes, skipRevision: true } : changes,
					});
				} catch (error) {
					if (!isListConflict(error)) throw error;
					if (typeof values !== "function" || attempt >= LIST_SAVE_ATTEMPTS) {
						handleContentUpdateError(error, id, "outside");
						throw error;
					}
				}
			}
		},
		[
			activeLocale,
			collection,
			handleContentUpdateError,
			id,
			queryClient,
			rawItem?.locale,
			updateMutation.mutateAsync,
		],
	);
	const handleAuthorChange = React.useCallback(
		(authorId: string | null) => {
			if (roomRef.current) {
				saveOutsideValues({ authorId }).catch(() => undefined);
				return;
			}
			updateMutation.mutate({
				targetCollection: collection,
				targetId: id,
				targetLocale: rawItem?.locale ?? activeLocale,
				source: "auxiliary",
				changes: { authorId },
			});
		},
		[activeLocale, collection, id, rawItem?.locale, saveOutsideValues, updateMutation.mutate],
	);
	const handlePublishedAtChange = React.useCallback(
		async (
			publishedAt: string,
			payload?: {
				data: Record<string, unknown>;
				slug?: string;
				bylines?: BylineCreditInput[];
			},
		) => {
			const startedInRoom = roomRef.current !== null;
			await serializeEditorSave(
				async (earlierSave) => {
					if (!payload) return earlierSave;
					return updateMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						source: "editor",
						changes: payload,
					});
				},
				{ allowConflict: !payload },
			);
			await publishedAtMutation
				.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					publishedAt,
					startedInRoom,
				})
				.catch((error: unknown) => {
					if (!editorShows(id) || !entryLock.reportWriteError(error, id)) throw error;
				});
		},
		[
			activeLocale,
			collection,
			editorShows,
			entryLock.reportWriteError,
			id,
			publishedAtMutation.mutateAsync,
			rawItem?.locale,
			serializeEditorSave,
			updateMutation.mutateAsync,
		],
	);

	const handleSeoChange = React.useCallback(
		(seo: ContentSeoInput) => {
			if (roomRef.current) {
				return saveOutsideValues({ seo }).then(
					() => true,
					() => false,
				);
			}
			updateMutation.mutate({
				targetCollection: collection,
				targetId: id,
				targetLocale: rawItem?.locale ?? activeLocale,
				source: "auxiliary",
				changes: { seo },
			});
			return undefined;
		},
		[activeLocale, collection, id, rawItem?.locale, saveOutsideValues, updateMutation.mutate],
	);

	const handlePublish = React.useCallback(
		(payload?: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		}) => {
			const running = publishRequestsRef.current.get(id);
			if (running) return running;

			const request = (async () => {
				if (roomRef.current) {
					await prepareRoomOperation({ draft: true }).catch(failWithToast(t`Failed to publish`));
					await publishMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						revision: undefined,
						savedReferences: false,
					});
					return;
				}
				const savedItem = await serializeEditorSave(async (earlierSave) => {
					if (!payload) return earlierSave;
					return updateMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						source: "editor",
						changes: payload,
					});
				});
				await publishMutation.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					revision: savedItem?._rev ?? revisionTokensRef.current.get(id),
					savedReferences: Boolean(payload?.references),
				});
			})();
			publishRequestsRef.current.set(id, request);
			setPublishingEntries((entries) => new Set(entries).add(id));
			void request
				.catch(() => undefined)
				.finally(() => {
					publishRequestsRef.current.delete(id);
					setPublishingEntries((entries) => new Set([...entries].filter((entry) => entry !== id)));
				});
			return request;
		},
		[
			activeLocale,
			collection,
			failWithToast,
			id,
			prepareRoomOperation,
			publishMutation.mutateAsync,
			rawItem?.locale,
			serializeEditorSave,
			t,
			updateMutation.mutateAsync,
		],
	);
	const handleUnpublish = React.useCallback(
		async (payload?: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
		}) => {
			const running = unpublishRequestsRef.current.get(id);
			if (running) return running;

			const request = (async () => {
				if (roomRef.current) {
					await prepareRoomOperation().catch(failWithToast(t`Failed to unpublish`));
					await unpublishMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						revision: undefined,
					});
					return;
				}
				const savedItem = await serializeEditorSave(async (earlierSave) => {
					if (!payload) return earlierSave;
					return updateMutation.mutateAsync({
						targetCollection: collection,
						targetId: id,
						targetLocale: rawItem?.locale ?? activeLocale,
						source: "editor",
						changes: payload,
					});
				});
				const currentToken = savedItem?._rev ?? revisionTokensRef.current.get(id);
				await unpublishMutation.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					revision: currentToken,
				});
			})();
			unpublishRequestsRef.current.set(id, request);
			setPublishingEntries((entries) => new Set(entries).add(id));
			void request
				.catch(() => undefined)
				.finally(() => {
					unpublishRequestsRef.current.delete(id);
					setPublishingEntries((entries) => new Set([...entries].filter((entry) => entry !== id)));
				});
			return request;
		},
		[
			activeLocale,
			collection,
			failWithToast,
			id,
			prepareRoomOperation,
			rawItem?.locale,
			serializeEditorSave,
			t,
			unpublishMutation.mutateAsync,
			updateMutation.mutateAsync,
		],
	);
	// The confirmation shows a failure, except a refusal the lock explains:
	// that resolves, so the confirmation closes and the lock notice takes over.
	const handleDiscardDraft = React.useCallback(async () => {
		if (roomRef.current) await prepareRoomOperation();
		return discardDraftMutation
			.mutateAsync({
				targetCollection: collection,
				targetId: id,
				targetLocale: rawItem?.locale ?? activeLocale,
			})
			.catch((error: unknown) => {
				if (!editorShows(id) || !entryLock.reportWriteError(error, id)) throw error;
			});
	}, [
		activeLocale,
		collection,
		discardDraftMutation.mutateAsync,
		editorShows,
		entryLock.reportWriteError,
		id,
		prepareRoomOperation,
		rawItem?.locale,
	]);
	const handleSchedule = React.useCallback(
		async (
			scheduledAt: string,
			payload?: {
				data: Record<string, unknown>;
				slug?: string;
				bylines?: BylineCreditInput[];
				references?: Record<string, string[]>;
			},
		) => {
			if (roomRef.current) await prepareRoomOperation({ draft: true });
			const savedItem = await serializeEditorSave(async (earlierSave) => {
				if (!payload) return earlierSave;
				return updateMutation.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					source: "editor",
					changes: payload,
				});
			});
			// The schedule dialog shows the failure, unless the lock explains it.
			const scheduledItem = await scheduleMutation
				.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					scheduledAt,
				})
				.catch((error: unknown) => {
					if (editorShows(id) && entryLock.reportWriteError(error, id)) return null;
					throw error;
				});
			if (!scheduledItem) return;
			await applyScheduleChange(scheduledItem, savedItem, payload);
		},
		[
			activeLocale,
			applyScheduleChange,
			collection,
			editorShows,
			entryLock.reportWriteError,
			id,
			prepareRoomOperation,
			rawItem?.locale,
			scheduleMutation.mutateAsync,
			serializeEditorSave,
			updateMutation.mutateAsync,
		],
	);
	const handleUnschedule = React.useCallback(
		async (payload?: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		}) => {
			if (roomRef.current) {
				await prepareRoomOperation().catch(failWithToast(t`Failed to unschedule`));
			}
			const savedItem = await serializeEditorSave(async (earlierSave) => {
				if (!payload) return earlierSave;
				return updateMutation.mutateAsync({
					targetCollection: collection,
					targetId: id,
					targetLocale: rawItem?.locale ?? activeLocale,
					source: "editor",
					changes: payload,
				});
			});
			const unscheduledItem = await unscheduleMutation.mutateAsync({
				targetCollection: collection,
				targetId: id,
				targetLocale: rawItem?.locale ?? activeLocale,
			});
			await applyScheduleChange(unscheduledItem, savedItem, payload);
		},
		[
			activeLocale,
			applyScheduleChange,
			collection,
			failWithToast,
			id,
			prepareRoomOperation,
			rawItem?.locale,
			serializeEditorSave,
			t,
			unscheduleMutation.mutateAsync,
			updateMutation.mutateAsync,
		],
	);
	// As with discarding, a refusal the lock explains closes the confirmation.
	const handleDelete = React.useCallback(async () => {
		if (roomRef.current) await prepareRoomOperation();
		return deleteMutation.mutateAsync().catch((error: unknown) => {
			if (!entryLock.reportWriteError(error, id)) throw error;
		});
	}, [deleteMutation.mutateAsync, entryLock.reportWriteError, id, prepareRoomOperation]);
	const handleTranslate = React.useCallback(
		(locale: string) => translateMutation.mutate(locale),
		[translateMutation.mutate],
	);
	const handleQuickCreateByline = React.useCallback(
		(values: BylineFormValues) => createBylineMutation.mutateAsync(values),
		[createBylineMutation.mutateAsync],
	);
	const handleQuickEditByline = React.useCallback(
		(bylineId: string, values: BylineFormValues) =>
			updateBylineMutation.mutateAsync({ bylineId, values }),
		[updateBylineMutation.mutateAsync],
	);
	const handleRevisionRestored = React.useCallback(
		async (restoredItem: ContentItem) => {
			recordWriteRevision(id, restoredItem);
			setConflictedEntryId((conflicted) => (conflicted === id ? "" : conflicted));
			await handleContentUpdateSuccess(id, restoredItem);
			resetEditorItem(id);
		},
		[id, recordWriteRevision, setConflictedEntryId, handleContentUpdateSuccess, resetEditorItem],
	);
	const handlePluginEntryRefresh = React.useCallback(async () => {
		await Promise.all([
			invalidateContentViews(queryClient, { collection, id }),
			queryClient.invalidateQueries({ queryKey: ["entry-terms", collection, id] }),
			queryClient.invalidateQueries({ queryKey: ["content", collection, id] }),
			queryClient.invalidateQueries({ queryKey: ["revisions", collection, id] }),
			queryClient.invalidateQueries({ queryKey: ["translations", collection, id] }),
		]);
	}, [collection, id, queryClient]);

	if (!manifest) {
		return <LoadingScreen />;
	}

	const collectionConfig = manifest.collections[collection];

	if (!collectionConfig) {
		return <NotFoundPage message={t`Collection "${collection}" not found`} />;
	}

	if (isLoading) {
		return <LoadingScreen />;
	}

	if (itemError && !rawItem) {
		if (itemError instanceof ApiResponseError && itemError.status === 404) {
			// Users without content:read_drafts get 404 for anything not published.
			const message =
				currentUser && currentUser.role < ROLE_CONTRIBUTOR
					? t`This entry doesn't exist or isn't published. Your role can only view published content.`
					: t`This entry doesn't exist or was deleted.`;
			return <NotFoundPage message={message} />;
		}
		return <ErrorScreen error={itemError.message} />;
	}

	if (!showsEditor) {
		return <LoadingScreen />;
	}

	const readOnlyBanner = (
		<Banner
			title={t`Read-only`}
			description={
				rawItem && currentUser && entryEditAccess(currentUser, { ...rawItem, status: "draft" })
					? t`Your role can edit your own entries only while they are drafts.`
					: t`Your role can't edit this entry.`
			}
		/>
	);
	let readOnly = true;
	let notice: React.ReactNode = null;
	if (roomView) {
		readOnly = !roomView.editable;
		// Kept edits show on the save button, which these banners would contradict.
		if (roomView.kept === null && coEditing.mode === "reloading") {
			notice = (
				<Banner
					title={t`Reloading the admin`}
					description={t`EmDash or this entry’s fields changed since you opened it.`}
					action={
						<Button
							size="sm"
							variant="secondary"
							type="button"
							onClick={() => window.location.reload()}
						>
							{t`Reload`}
						</Button>
					}
				/>
			);
		} else if (roomView.kept === null && roomView.access === "view") {
			notice = readOnlyBanner;
		}
	} else if (entryDeleted) {
		notice = (
			<Banner
				variant="alert"
				title={t`This entry was moved to Trash or deleted`}
				description={t`It’s shown read-only. An entry in Trash can be restored from there.`}
			/>
		);
	} else if (editAccess === null) {
		notice = readOnlyBanner;
	} else if (coEditingMode === "single-editor") {
		readOnly = entryLock.readOnly || coEditing.mode !== "single-editor";
		notice = (
			<EntryLockNotice
				state={entryLock.state}
				onTakeOver={takeOverOrJoin}
				onReadInstead={entryLock.readInstead}
				isTakingOver={entryLock.isTakingOver || coEditing.mode !== "single-editor"}
				takeOverFailed={entryLock.takeOverFailed}
				canJoin={coEditing.mode !== "single-editor" || coEditing.canJoin}
			/>
		);
	}

	const editor = (
		<ContentEditor
			collection={collection}
			collectionLabel={collectionConfig.labelSingular || collectionConfig.label}
			item={item}
			focusField={
				fieldLinkReady && typeof searchParams.field === "string" ? searchParams.field : undefined
			}
			onFieldFocused={handleFieldFocused}
			timezone={manifest.timezone ?? "UTC"}
			fields={(editorManifest?.collections[collection] ?? collectionConfig).fields}
			isSaving={
				updateMutation.isPending || publishedAtMutation.isPending || publishMutation.isPending
			}
			isSaveFeedbackActive={(editorSavePendingCounts.get(id) ?? 0) > 0}
			onDirtyChange={handleEditorDirtyChange}
			onItemApplied={handleEditorItemApplied}
			itemResetToken={editorItemReset.entryId === id ? editorItemReset.token : 0}
			itemResetDiscards={editorItemReset.entryId === id && editorItemReset.discarded}
			onSave={handleSave}
			onAutosave={handleAutosave}
			isAutosaving={autosaveMutation.isPending}
			isAutosaveFeedbackActive={
				autosaveMutation.isPending && autosaveMutation.variables?.targetId === id
			}
			autosaveCompletionToken={autosaveCompletion.entryId === id ? autosaveCompletion.token : 0}
			autosaveRejectionToken={autosaveRejection.entryId === id ? autosaveRejection.token : 0}
			hasAutosaveError={autosaveMutation.isError && autosaveMutation.variables?.targetId === id}
			hasSaveConflict={conflictedEntryId === id}
			saveError={editorSaveError?.entryId === id ? editorSaveError : undefined}
			isPublishRunning={publishingEntries.has(id)}
			onPublish={canPublish ? handlePublish : undefined}
			onUnpublish={canPublish ? handleUnpublish : undefined}
			onDiscardDraft={handleDiscardDraft}
			onRevisionRestored={handleRevisionRestored}
			onSchedule={canPublish ? handleSchedule : undefined}
			onUnschedule={canPublish ? handleUnschedule : undefined}
			isScheduling={scheduleMutation.isPending}
			isUnscheduling={unscheduleMutation.isPending}
			onPublishedAtChange={handlePublishedAtChange}
			isUpdatingPublishedAt={publishedAtMutation.isPending}
			onDelete={handleDelete}
			isDeleting={deleteMutation.isPending}
			supportsDrafts={collectionConfig.supports.includes("drafts")}
			supportsScheduling={!collectionConfig.supports.includes("no-scheduling")}
			supportsRevisions={collectionConfig.supports.includes("revisions")}
			supportsPreview={collectionConfig.supports.includes("preview")}
			currentUser={currentUser}
			adminLayout={adminLayout.editor}
			initialThreadId={searchParams.thread}
			users={usersData?.items}
			onAuthorChange={handleAuthorChange}
			i18n={i18n}
			translations={translationsData?.translations}
			onTranslate={handleTranslate}
			pluginBlocks={pluginBlocks}
			hasSeo={collectionConfig.hasSeo}
			onSeoChange={handleSeoChange}
			availableBylines={bylinesData?.items}
			availableBylinesLoaded={bylinesLoaded}
			onQuickCreateByline={handleQuickCreateByline}
			onQuickEditByline={handleQuickEditByline}
			manifest={editorManifest ?? null}
			onEntryRefresh={handlePluginEntryRefresh}
			readOnly={readOnly}
			notice={notice}
			room={roomView?.room ?? null}
			roomResetting={resetting}
			fieldsLoading={resetting || leavingRoom}
			roomSync={roomSync}
			unkeptEdits={unkeptEdits !== null}
			roomBlocked={roomBlocked}
			onSaveOutsideValues={saveOutsideValues}
			onPreviewNotSaved={handlePreviewNotSaved}
			readFormRef={readFormRef}
			sendReferencesRef={sendReferencesRef}
		/>
	);
	return (
		<RoomOperationsContext.Provider value={roomOperations}>{editor}</RoomOperationsContext.Provider>
	);
}

// Media library route
const mediaRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/media",
	component: MediaPage,
	staticData: { pageTitle: msg`Media` },
	validateSearch: (search: Record<string, unknown>) => ({
		folder:
			typeof search.folder === "string" && search.folder.length > 0 && search.folder.length <= 64
				? search.folder
				: undefined,
	}),
});

function MediaPage() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const { folder } = useSearch({ from: "/_admin/media" });
	const toastManager = useKumoToastManager();
	const { data: currentUser } = useCurrentUser();

	const [search, setSearch] = React.useState("");
	const [mimeFilter, setMimeFilter] = React.useState<string | string[] | undefined>(undefined);
	const [page, setPage] = React.useState(1);
	const [perPage, setPerPage] = React.useState(35);
	const [retainedTotalCount, setRetainedTotalCount] = React.useState(0);
	const [activeProvider, setActiveProvider] = React.useState("local");
	const mimeKey = Array.isArray(mimeFilter) ? mimeFilter.join(",") : (mimeFilter ?? "");
	const currentFolderQuery = useQuery({
		queryKey: ["media-folder", folder],
		queryFn: () => fetchMediaFolder(folder!),
		enabled: folder !== undefined,
		retry: (failureCount, queryError) =>
			!(queryError instanceof ApiResponseError && queryError.code === "NOT_FOUND") &&
			failureCount < 2,
	});
	const missingFolder =
		currentFolderQuery.error instanceof ApiResponseError &&
		currentFolderQuery.error.code === "NOT_FOUND";
	const recoveredFolderRef = React.useRef<string | null>(null);
	React.useEffect(() => {
		if (!folder || !missingFolder || recoveredFolderRef.current === folder) return;
		recoveredFolderRef.current = folder;
		void navigate({ to: "/media", search: { folder: undefined }, replace: true });
		toastManager.add({
			title: t`Folder no longer exists`,
			variant: "warning",
			timeout: 4000,
		});
	}, [folder, missingFolder, navigate, t, toastManager]);
	React.useEffect(() => {
		if (folder !== recoveredFolderRef.current) recoveredFolderRef.current = null;
	}, [folder]);
	const previousFolderRef = React.useRef(folder);
	const folderChanged = previousFolderRef.current !== folder;
	const requestedPage = folderChanged ? 1 : page;
	const folderListEnabled =
		activeProvider === "local" &&
		requestedPage === 1 &&
		mimeFilter === undefined &&
		(folder === undefined || search !== "");
	const folderListQuery = useInfiniteQuery({
		queryKey: ["media-folders", "page", { search }],
		queryFn: ({ pageParam }) =>
			fetchMediaFolders({
				limit: 100,
				cursor: pageParam,
				search: search || undefined,
			}),
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
		enabled: folderListEnabled,
		// Inside a folder, folders show only for a search, so an unsearched list was never on screen.
		placeholderData: (previous, previousQuery) =>
			folder !== undefined &&
			!(previousQuery?.queryKey[2] as { search: string } | undefined)?.search
				? undefined
				: previous,
	});
	const folders = React.useMemo(
		() => folderListQuery.data?.pages.flatMap((folderPage) => folderPage.items) ?? [],
		[folderListQuery.data?.pages],
	);

	const { data, isLoading, isFetching, error } = useQuery({
		queryKey: [
			"media",
			{ search, mime: mimeKey, folder: folder ?? "main", page: requestedPage, perPage },
		],
		queryFn: () =>
			fetchMediaList({
				page: requestedPage,
				limit: perPage,
				search: search || undefined,
				mimeType: mimeFilter,
				folderId: search ? undefined : (folder ?? null),
			}),
		placeholderData: keepPreviousData,
	});

	React.useEffect(() => {
		if (data?.totalCount !== undefined) setRetainedTotalCount(data.totalCount);
	}, [data?.totalCount]);
	React.useEffect(() => {
		if (previousFolderRef.current === folder) return;
		previousFolderRef.current = folder;
		setPage(1);
		setRetainedTotalCount(0);
	}, [folder]);

	const totalCount = data?.totalCount ?? retainedTotalCount;
	const lastPage = Math.max(1, Math.ceil((data?.totalCount ?? 0) / perPage));
	const isRecoveringPage = data?.totalCount !== undefined && requestedPage > lastPage;
	React.useEffect(() => {
		if (isRecoveringPage) setPage(lastPage);
	}, [isRecoveringPage, lastPage]);

	const pageCount = Math.max(1, Math.ceil(totalCount / perPage));
	const handlePageChange = React.useCallback(
		(nextPage: number) => {
			if (isFetching || !Number.isSafeInteger(nextPage) || nextPage < 1 || nextPage > pageCount) {
				return;
			}
			setPage(nextPage);
		},
		[isFetching, pageCount],
	);
	const handlePageSizeChange = React.useCallback(
		(nextPerPage: number) => {
			if (isFetching) return;
			setPerPage(nextPerPage);
			setPage(1);
			setRetainedTotalCount(0);
		},
		[isFetching],
	);
	const handleSearchChange = React.useCallback((nextSearch: string) => {
		setSearch(nextSearch);
		setPage(1);
		setRetainedTotalCount(0);
	}, []);
	const handleMimeFilterChange = React.useCallback(
		(nextMimeFilter: string | string[] | undefined) => {
			setMimeFilter(nextMimeFilter);
			setPage(1);
			setRetainedTotalCount(0);
		},
		[],
	);

	const paginationPending = isLoading || isFetching || isRecoveringPage;

	const uploadMutation = useMutation({
		mutationFn: ({ file, options }: { file: File; options?: MediaUploadOptions }) =>
			uploadMedia(file, options),
		onSuccess: () => {
			setPage(1);
			setRetainedTotalCount(0);
			void queryClient.invalidateQueries({ queryKey: ["media"] });
		},
	});
	const resetMediaPage = React.useCallback(() => {
		setPage(1);
		setRetainedTotalCount(0);
	}, []);
	const handleOpenFolder = React.useCallback(
		(nextFolder: { id: string }) => {
			resetMediaPage();
			void navigate({ to: "/media", search: { folder: nextFolder.id }, resetScroll: false });
		},
		[navigate, resetMediaPage],
	);
	const handleBackToMain = React.useCallback(() => {
		resetMediaPage();
		void navigate({ to: "/media", search: { folder: undefined }, resetScroll: false });
	}, [navigate, resetMediaPage]);
	const handleCreateFolder = React.useCallback(
		async (name: string) => {
			const created = await createMediaFolder(name);
			resetMediaPage();
			await queryClient.invalidateQueries({ queryKey: ["media-folders"] });
			return created;
		},
		[queryClient, resetMediaPage],
	);
	const handleRenameFolder = React.useCallback(
		async (targetFolder: { id: string }, name: string) => {
			const renamed = await renameMediaFolder(targetFolder.id, name);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["media-folders"] }),
				queryClient.invalidateQueries({ queryKey: ["media-folder", targetFolder.id] }),
			]);
			return renamed;
		},
		[queryClient],
	);
	const handleDeleteFolder = React.useCallback(
		async (targetFolder: { id: string }) => {
			await deleteMediaFolder(targetFolder.id);
			const deletingCurrentFolder = folder === targetFolder.id;
			if (deletingCurrentFolder) {
				resetMediaPage();
				await navigate({
					to: "/media",
					search: { folder: undefined },
					replace: true,
					resetScroll: false,
				});
			}
			queryClient.removeQueries({ queryKey: ["media-folder", targetFolder.id], exact: true });
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["media-folders"] }),
				queryClient.invalidateQueries({ queryKey: ["media"] }),
			]);
			if (!deletingCurrentFolder) resetMediaPage();
		},
		[folder, navigate, queryClient, resetMediaPage],
	);
	const handleMoveMedia = React.useCallback(
		async (item: { id: string }, destination: { id: string }) => {
			try {
				await updateMedia(item.id, { folderId: destination.id });
				await queryClient.invalidateQueries({ queryKey: ["media"] });
			} catch (moveError) {
				const recovery: Promise<unknown>[] = [
					queryClient.invalidateQueries({ queryKey: ["media"] }),
				];
				if (moveError instanceof ApiResponseError && moveError.code === "NOT_FOUND") {
					recovery.push(
						queryClient.invalidateQueries({ queryKey: ["media-folders"] }),
						queryClient.invalidateQueries({ queryKey: ["media-folder"] }),
					);
				}
				if (
					moveError instanceof ApiResponseError &&
					(moveError.status === 401 || moveError.status === 403)
				) {
					recovery.push(queryClient.resetQueries({ queryKey: ["currentUser"], exact: true }));
				}
				await Promise.allSettled(recovery);
				throw moveError;
			}
		},
		[queryClient],
	);
	const canMoveMedia = React.useCallback(
		(item: { authorId: string | null }) =>
			Boolean(
				currentUser &&
				(currentUser.role >= ROLE_EDITOR ||
					(currentUser.role >= ROLE_AUTHOR && item.authorId === currentUser.id)),
			),
		[currentUser],
	);

	const folderCrumb = folder !== undefined && (
		<NestedBreadcrumb
			label={
				currentFolderQuery.data?.name ?? (currentFolderQuery.isLoading ? undefined : t`Folder`)
			}
		/>
	);

	if (currentFolderQuery.error && !missingFolder) {
		return (
			<>
				{folderCrumb}
				<ErrorScreen error={currentFolderQuery.error.message} />
			</>
		);
	}

	if (error) {
		return (
			<>
				{folderCrumb}
				<ErrorScreen error={error.message} />
			</>
		);
	}

	return (
		<MediaLibrary
			focusHeadingOnMount={folderChanged}
			items={isRecoveringPage ? [] : (data?.items ?? [])}
			isLoading={paginationPending}
			initialLoading={isLoading}
			pagination={{
				page: isRecoveringPage ? lastPage : requestedPage,
				perPage,
				totalCount,
				isPending: paginationPending,
				onPageChange: handlePageChange,
				onPageSizeChange: handlePageSizeChange,
			}}
			onUpload={async (file, options) => {
				await uploadMutation.mutateAsync({ file, options });
			}}
			onLocalSearchChange={handleSearchChange}
			onLocalMimeFilterChange={handleMimeFilterChange}
			folders={folders}
			foldersLoading={folderListQuery.isLoading}
			foldersInitialLoading={folderListQuery.isLoading && folderListQuery.errorUpdateCount === 0}
			foldersStale={folderListQuery.isPlaceholderData}
			foldersError={folderListQuery.error}
			hasMoreFolders={folderListQuery.hasNextPage}
			isLoadingMoreFolders={folderListQuery.isFetchingNextPage}
			onLoadMoreFolders={() => void folderListQuery.fetchNextPage()}
			onActiveProviderChange={setActiveProvider}
			folderId={folder}
			currentFolder={currentFolderQuery.data ?? null}
			currentFolderLoading={currentFolderQuery.isLoading}
			canManageFolders={(currentUser?.role ?? 0) >= ROLE_EDITOR}
			onOpenFolder={handleOpenFolder}
			onBackToMain={handleBackToMain}
			onRetryFolders={() => void folderListQuery.refetch()}
			onCreateFolder={handleCreateFolder}
			onRenameFolder={handleRenameFolder}
			onDeleteFolder={handleDeleteFolder}
			canMoveMedia={canMoveMedia}
			onMoveMedia={handleMoveMedia}
		/>
	);
}

// Comments moderation inbox route
const commentsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/comments",
	component: CommentsPage,
	staticData: { pageTitle: msg`Comments` },
});

// Admin role level from @emdash-cms/auth
const ROLE_ADMIN = 50;

function CommentsPage() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();

	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});

	// Current user for ADMIN check (hard delete)
	const { data: currentUser } = useQuery({
		queryKey: ["currentUser"],
		queryFn: async (): Promise<{ id: string; role: number }> => {
			const response = await apiFetch(apiPath`/_emdash/api/auth/me`);
			return parseApiResponse<{ id: string; role: number }>(response, t`Failed to fetch user`);
		},
		staleTime: 5 * 60 * 1000,
	});

	// Filter state
	const [activeStatus, setActiveStatus] = React.useState<CommentStatus>("pending");
	const [collectionFilter, setCollectionFilter] = React.useState("");
	const [searchQuery, setSearchQuery] = React.useState("");
	const [debouncedSearch, setDebouncedSearch] = React.useState("");

	// Debounce search
	React.useEffect(() => {
		const timer = setTimeout(setDebouncedSearch, 300, searchQuery);
		return () => clearTimeout(timer);
	}, [searchQuery]);

	// Fetch comments
	const {
		data: commentsData,
		isLoading,
		fetchNextPage,
		hasNextPage,
	} = useInfiniteQuery({
		queryKey: ["comments", activeStatus, collectionFilter, debouncedSearch],
		queryFn: ({ pageParam }) =>
			fetchComments({
				status: activeStatus,
				collection: collectionFilter || undefined,
				search: debouncedSearch || undefined,
				cursor: pageParam,
				limit: 50,
			}),
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
	});

	// Fetch counts
	const { data: counts } = useQuery({
		queryKey: ["commentCounts"],
		queryFn: fetchCommentCounts,
	});

	// Status change mutation
	const statusMutation = useMutation({
		mutationFn: ({ id, status }: { id: string; status: CommentStatus }) =>
			updateCommentStatus(id, status),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["comments"] });
			void queryClient.invalidateQueries({ queryKey: ["commentCounts"] });
		},
		onError: (error) => {
			toastManager.add({
				title: t`Failed to update status`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	// Delete mutation
	const deleteMutation = useMutation({
		mutationFn: (id: string) => deleteComment(id),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["comments"] });
			void queryClient.invalidateQueries({ queryKey: ["commentCounts"] });
		},
	});

	// Bulk action mutation
	const bulkMutation = useMutation({
		mutationFn: ({
			ids,
			action,
		}: {
			ids: string[];
			action: "approve" | "spam" | "trash" | "delete";
		}) => bulkCommentAction(ids, action),
		onSuccess: (result) => {
			void queryClient.invalidateQueries({ queryKey: ["comments"] });
			void queryClient.invalidateQueries({ queryKey: ["commentCounts"] });
			toastManager.add({
				title: plural(result.affected, { one: "# comment updated", other: "# comments updated" }),
			});
		},
		onError: (error, { action }) => {
			// A failed delete shows in its confirmation.
			if (action === "delete") return;
			toastManager.add({
				title: t`Failed to perform bulk action`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const allComments = commentsData?.pages.flatMap((p) => p.items) ?? [];
	const lastPage = commentsData?.pages[commentsData.pages.length - 1];

	// Require EDITOR role for comment moderation
	if (currentUser && currentUser.role < ROLE_EDITOR) {
		return (
			<div className="flex items-center justify-center min-h-[50vh]">
				<div className="text-center">
					<h1 className="text-2xl font-semibold leading-tight">{t`Access Denied`}</h1>
					<p className="mt-2 text-sm text-kumo-subtle">{t`You need Editor permissions to moderate comments.`}</p>
				</div>
			</div>
		);
	}

	return (
		<CommentInbox
			comments={allComments}
			counts={counts ?? { pending: 0, approved: 0, spam: 0, trash: 0 }}
			isLoading={isLoading}
			nextCursor={lastPage?.nextCursor}
			collections={manifest?.collections ?? {}}
			activeStatus={activeStatus}
			onStatusChange={setActiveStatus}
			collectionFilter={collectionFilter}
			onCollectionFilterChange={setCollectionFilter}
			searchQuery={searchQuery}
			onSearchChange={setSearchQuery}
			onCommentStatusChange={(id, status) =>
				statusMutation.mutateAsync({ id, status }).catch(() => {})
			}
			onCommentDelete={(id) => deleteMutation.mutateAsync(id)}
			onBulkAction={(ids, action) => bulkMutation.mutateAsync({ ids, action })}
			onLoadMore={() => {
				if (hasNextPage) void fetchNextPage();
			}}
			isAdmin={(currentUser?.role ?? 0) >= ROLE_ADMIN}
			isStatusPending={
				statusMutation.isPending || deleteMutation.isPending || bulkMutation.isPending
			}
			deleteError={deleteMutation.error}
			onDeleteErrorReset={() => deleteMutation.reset()}
			bulkError={bulkMutation.error}
			onBulkErrorReset={() => bulkMutation.reset()}
		/>
	);
}

// Settings route
const settingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings",
	component: Settings,
	staticData: { pageTitle: msg`Settings` },
});

const mediaUsageSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/media-usage",
	component: MediaUsageSettings,
	staticData: {
		pageTitle: msg`Media Usage`,
		breadcrumb: { parent: "/settings", label: msg`Media usage tracking` },
	},
});

// Security settings route
const securitySettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/security",
	component: SecuritySettingsWrapper,
	staticData: {
		pageTitle: msg`Security Settings`,
		breadcrumb: { parent: "/settings", label: msg`Security` },
	},
	validateSearch: (search: Record<string, unknown>): { addPasskey?: boolean } =>
		search.addPasskey === true || search.addPasskey === 1 || search.addPasskey === "1"
			? { addPasskey: true }
			: {},
});

function SecuritySettingsWrapper() {
	const { addPasskey } = useSearch({ from: "/_admin/settings/security" });
	return <SecuritySettings addPasskey={addPasskey} />;
}

// Allowed domains settings route
const allowedDomainsSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/allowed-domains",
	component: () => (
		<RequireAdmin>
			<AllowedDomainsSettings />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`Allowed Domains`,
		breadcrumb: { parent: "/settings", label: msg`Self-Signup Domains` },
	},
});

// API tokens settings route
const apiTokenSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/api-tokens",
	component: () => (
		<RequireAdmin>
			<ApiTokenSettings />
		</RequireAdmin>
	),
	staticData: { pageTitle: msg`API Tokens`, breadcrumb: { parent: "/settings" } },
});

// Email settings route
const emailSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/email",
	component: () => (
		<RequireAdmin>
			<EmailSettings />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`Email Settings`,
		breadcrumb: { parent: "/settings", label: msg`Email` },
	},
});

// Backup settings route
const backupSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/backups",
	component: () => (
		<RequireAdmin>
			<BackupSettings />
		</RequireAdmin>
	),
	staticData: { pageTitle: msg`Backups`, breadcrumb: { parent: "/settings" } },
});

const transferSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/transfer",
	component: TransferSettingsPage,
	staticData: { pageTitle: msg`Transfer`, breadcrumb: { parent: "/settings" } },
	validateSearch: (search: Record<string, unknown>): { start?: "import" } =>
		search.start === "import" ? { start: "import" } : {},
});

function TransferSettingsPage() {
	const { start } = transferSettingsRoute.useSearch();
	return <TransferSettings focusImport={start === "import"} />;
}

const sidebarsSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/sidebars",
	component: SidebarsSettingsPage,
	staticData: { breadcrumb: { parent: "/settings", label: msg`Sidebars` } },
	validateSearch: (search: Record<string, unknown>): { tab?: "editor" } =>
		search.tab === "editor" ? { tab: "editor" } : {},
});

function SidebarsSettingsPage() {
	const { tab } = sidebarsSettingsRoute.useSearch();
	return <SidebarsSettings tab={tab ?? "navigation"} />;
}

// General settings route
const generalSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/general",
	component: () => (
		<RequireAdmin>
			<GeneralSettings />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`General Settings`,
		breadcrumb: { parent: "/settings", label: msg`General` },
	},
});

// Social settings route
const socialSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/social",
	component: () => (
		<RequireAdmin>
			<SocialSettings />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`Social Settings`,
		breadcrumb: { parent: "/settings", label: msg`Social Links` },
	},
});

// SEO settings route
const seoSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/seo",
	component: () => (
		<RequireAdmin>
			<SeoSettings />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`SEO Settings`,
		breadcrumb: { parent: "/settings", label: msg`SEO` },
	},
});

const cacheSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/settings/cache",
	component: () => (
		<RequireAdmin>
			<CacheSettings />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`Cache Settings`,
		breadcrumb: { parent: "/settings", label: msg`Cache` },
	},
});

// Plugin manager route
const pluginManagerRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins-manager",
	component: PluginManagerPage,
	staticData: { pageTitle: msg`Plugins` },
});

function PluginManagerPage() {
	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});
	return <PluginManager manifest={manifest} />;
}

const registryBrowseRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins/registry",
	component: RegistryBrowsePage,
	staticData: { pageTitle: msg`Plugin Registry`, breadcrumb: { label: msg`Registry` } },
});

function RegistryBrowsePage() {
	const { t } = useLingui();
	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});

	const { data: plugins } = useQuery({
		queryKey: ["plugins"],
		queryFn: async () => {
			const { fetchPlugins } = await import("./lib/api/plugins.js");
			return fetchPlugins();
		},
		refetchOnMount: "always",
		refetchOnWindowFocus: "always",
	});

	if (manifest?.registry) {
		// Map installed registry plugins to their AT URIs for the
		// "Installed" badge on browse cards.
		const installedRegistryUris = new Set<string>(
			(plugins ?? [])
				.filter((p) => p.source === "registry" && p.registryPublisherDid && p.registrySlug)
				.map(
					(p) =>
						`at://${p.registryPublisherDid}/com.emdashcms.experimental.package.profile/${p.registrySlug}`,
				),
		);
		return (
			<RegistryBrowse config={manifest.registry} installedRegistryUris={installedRegistryUris} />
		);
	}

	return <NotFoundPage message={t`Plugin registry is not configured.`} />;
}

const marketplaceBrowseRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins/marketplace",
	component: MarketplaceUnavailablePage,
	staticData: { pageTitle: msg`Plugin Marketplace` },
});

// Marketplace plugin detail route
const marketplaceDetailRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins/marketplace/$pluginId",
	component: MarketplaceDetailPage,
	staticData: { pageTitle: msg`Plugin Details` },
});

const registryDetailRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins/registry/$publisher/$slug",
	component: RegistryDetailPage,
	staticData: {
		pageTitle: msg`Plugin Details`,
		breadcrumb: { parent: "/plugins/registry", dynamic: true },
	},
});

function RegistryDetailPage() {
	const { t } = useLingui();
	const { publisher, slug } = useParams({
		from: "/_admin/plugins/registry/$publisher/$slug",
	});
	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});
	if (!manifest?.registry) return <NotFoundPage message={t`Plugin registry is not configured.`} />;
	return <RegistryPluginDetail pluginId={`${publisher}/${slug}`} config={manifest.registry} />;
}

function MarketplaceDetailPage() {
	const { t } = useLingui();

	return (
		<NotFoundPage
			message={t`Marketplace browsing is no longer available. Manage installed plugins from Plugins.`}
		/>
	);
}

// Theme marketplace browse route
const themeMarketplaceBrowseRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/themes/marketplace",
	component: MarketplaceUnavailablePage,
	staticData: { pageTitle: msg`Theme Marketplace` },
});

// Theme marketplace detail route
const themeMarketplaceDetailRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/themes/marketplace/$themeId",
	component: ThemeDetailPage,
	staticData: { pageTitle: msg`Theme Details` },
});

function ThemeDetailPage() {
	return <MarketplaceUnavailablePage />;
}

function MarketplaceUnavailablePage() {
	const { t } = useLingui();
	return <NotFoundPage message={t`Marketplace browsing is no longer available.`} />;
}

// WordPress import route
const wordpressImportRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/import/wordpress",
	component: () => (
		<RequireAdmin>
			<WordPressImport />
		</RequireAdmin>
	),
	staticData: { pageTitle: msg`Import from WordPress` },
});

// Menu routes
const menuListRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/menus",
	component: MenuList,
	staticData: { pageTitle: msg`Menus` },
});

const menuEditorRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/menus/$name",
	component: MenuEditor,
	staticData: { pageTitle: msg`Edit menu`, breadcrumb: { parent: "/menus", dynamic: true } },
	validateSearch: (search: Record<string, unknown>) => {
		return {
			locale: typeof search.locale === "string" ? search.locale : undefined,
		};
	},
});

// Taxonomy manager route
const taxonomyRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/taxonomies/$taxonomy",
	component: TaxonomyPage,
	staticData: { pageTitle: msg`Taxonomies` },
});

function TaxonomyPage() {
	const { taxonomy } = useParams({ from: "/_admin/taxonomies/$taxonomy" });
	const navigate = useNavigate();
	return <TaxonomyManager taxonomyName={taxonomy} onDeleted={() => void navigate({ to: "/" })} />;
}

// Widgets route
const widgetsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/widgets",
	component: Widgets,
	staticData: { pageTitle: msg`Widgets` },
});

// Sections routes
const redirectsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/redirects",
	component: Redirects,
	staticData: { pageTitle: msg`Redirects` },
});

const sectionsListRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/sections",
	component: Sections,
	staticData: { pageTitle: msg`Sections` },
});

const sectionEditRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/sections/$slug",
	component: SectionEditor,
	staticData: {
		pageTitle: msg`Edit section`,
		breadcrumb: { parent: "/sections", dynamic: true },
	},
});

// Users route
const usersRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/users",
	component: () => (
		<RequireAdmin>
			<UsersPage />
		</RequireAdmin>
	),
	staticData: { pageTitle: msg`Users` },
});

// Bylines route
//
// `validateSearch` rejects empty-string locale (`?locale=`) — left as `""`
// it would land in component state and silently drop the locale filter
// from `fetchBylines`, fetching every locale's rows while the UI thinks
// it's scoped to one.
export function parseBylinesLocaleSearch(search: Record<string, unknown>): {
	locale: string | undefined;
} {
	if (typeof search.locale === "string" && search.locale.length > 0) {
		return { locale: search.locale };
	}
	return { locale: undefined };
}

const bylinesRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/bylines",
	component: BylinesPage,
	staticData: { pageTitle: msg`Bylines` },
	validateSearch: parseBylinesLocaleSearch,
});

// Byline schema management route (Discussion #1174, Phase 5).
// `minRole: ROLE_ADMIN` is enforced both in the sidebar (entry hidden
// for non-admins) and inside `BylineSchemaPage` (URL-direct navigation).
const bylineSchemaRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/byline-schema",
	component: BylineSchemaPage,
	staticData: { pageTitle: msg`Byline Schema` },
});

// Content Types routes
const contentTypesListRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content-types",
	component: ContentTypesListPage,
	staticData: { pageTitle: msg`Content Types` },
});

function ContentTypesListPage() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();

	const {
		data: collections,
		isLoading: collectionsLoading,
		error: collectionsError,
	} = useQuery({
		queryKey: ["schema", "collections"],
		queryFn: fetchCollections,
	});

	const {
		data: orphanedTables,
		isLoading: orphansLoading,
		error: orphansError,
	} = useQuery({
		queryKey: ["schema", "orphans"],
		queryFn: fetchOrphanedTables,
	});
	const {
		data: blockTypes,
		isLoading: blockTypesLoading,
		error: blockTypesError,
	} = useQuery({
		queryKey: ["schema", "block-types"],
		queryFn: fetchBlockTypes,
	});
	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
		refetchOnMount: false,
	});

	const deleteMutation = useMutation({
		mutationFn: (slug: string) => deleteCollection(slug, true),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			// Every relationship the collection was an end of went with it, along
			// with the reference fields on the other collections.
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
		},
	});

	const registerOrphanMutation = useMutation({
		mutationFn: (slug: string) => registerOrphanedTable(slug),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["schema", "orphans"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
		},
		onError: (error, slug) => {
			toastManager.add({
				title: t`Failed to register ${slug}`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const reorderMutation = useMutation({
		mutationFn: (slugs: string[]) => reorderCollections(slugs),
		// The manifest drives the sidebar order, so it has to be refetched
		// alongside the collection list for the move to show up in the nav.
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
		},
	});

	const error = collectionsError || orphansError || blockTypesError;
	if (error) {
		return <ErrorScreen error={error.message} />;
	}

	return (
		<div className="space-y-6">
			<ContentTypeList
				collections={collections ?? []}
				orphanedTables={orphanedTables}
				isLoading={collectionsLoading || orphansLoading}
				loadingCollections={contentTypePlaceholders(manifest?.collections)}
				onDelete={(slug) => deleteMutation.mutateAsync(slug)}
				isDeleting={deleteMutation.isPending}
				deleteError={deleteMutation.error}
				onRegisterOrphan={(slug) => registerOrphanMutation.mutate(slug)}
				onReorder={(slugs) => reorderMutation.mutate(slugs)}
			/>
			<BlockTypeList blockTypes={blockTypes ?? []} isLoading={blockTypesLoading} />
		</div>
	);
}

const contentTypesNewRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content-types/new",
	component: ContentTypesNewPage,
	staticData: { pageTitle: msg`New content type`, breadcrumb: { parent: "/content-types" } },
});

function ContentTypesNewPage() {
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	const createMutation = useMutation({
		mutationFn: (input: CreateCollectionInput) => createCollection(input),
		onSuccess: (result) => {
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			void navigate({
				to: "/content-types/$slug",
				params: { slug: result.slug },
			});
		},
	});

	return (
		<ContentTypeEditor
			isNew
			isSaving={createMutation.isPending}
			onSave={(input) => {
				createMutation.mutate(input as CreateCollectionInput);
			}}
		/>
	);
}

// Relations: link definitions between two content types. Under /content-types
// because a relation is schema, like a collection.
const relationsListRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content-types/relations",
	component: RelationsListPage,
	staticData: { pageTitle: msg`Relations`, breadcrumb: { parent: "/content-types" } },
});

function RelationsListPage() {
	const { data: relations, isLoading, error } = useRelationsQuery();
	const { data: collections = [] } = useQuery({
		queryKey: ["schema", "collections"],
		queryFn: fetchCollections,
	});
	const queryClient = useQueryClient();

	// Deleting a relation takes the reference fields bound to it, on both of
	// the content types it joins.
	const invalidateRelations = () => {
		void queryClient.invalidateQueries({ queryKey: ["relations"] });
		void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
		void queryClient.invalidateQueries({ queryKey: ["manifest"] });
	};

	const createMutation = useMutation({
		mutationFn: (input: CreateRelationInput) => createRelation(input),
		onSuccess: invalidateRelations,
	});

	const updateMutation = useMutation({
		mutationFn: ({ id, input }: { id: string; input: UpdateRelationInput }) =>
			updateRelation(id, input),
		onSuccess: invalidateRelations,
	});

	const deleteMutation = useMutation({
		mutationFn: (id: string) => deleteRelation(id),
		onSuccess: invalidateRelations,
	});

	return (
		<RelationList
			relations={relations ?? []}
			collections={collections}
			isLoading={isLoading}
			error={error ? error.message : undefined}
			onCreateRelation={(input) => createMutation.mutateAsync(input)}
			onUpdateRelation={(id, input) => updateMutation.mutateAsync({ id, input })}
			onDeleteRelation={(id) => deleteMutation.mutateAsync(id)}
			isDeleting={deleteMutation.isPending}
			deleteError={deleteMutation.error}
		/>
	);
}

function useRelationsQuery() {
	return useQuery({
		queryKey: ["relations"],
		queryFn: () => fetchRelations(),
	});
}

const contentTypesEditRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/content-types/$slug",
	component: ContentTypesEditPage,
	staticData: {
		pageTitle: msg`Edit content type`,
		breadcrumb: { parent: "/content-types", dynamic: true },
	},
});

function ContentTypesEditPage() {
	const { slug } = useParams({ from: "/_admin/content-types/$slug" });
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const { t } = useLingui();

	const {
		data: collection,
		isLoading,
		error,
	} = useQuery({
		queryKey: ["schema", "collections", slug],
		queryFn: () => fetchCollection(slug),
	});
	useBreadcrumbLabel(collection?.label ?? (isLoading ? undefined : t`Edit content type`));

	const updateMutation = useMutation({
		mutationFn: async (input: UpdateCollectionInput) => {
			// Check if search support is being toggled
			const oldSupports = collection?.supports ?? [];
			const newSupports = input.supports ?? oldSupports;
			const hadSearch = oldSupports.includes("search");
			const hasSearch = newSupports.includes("search");

			// Update the collection first
			const result = await updateCollection(slug, input);

			// If search support changed, enable/disable search
			if (hadSearch !== hasSearch) {
				try {
					await setSearchEnabled(slug, hasSearch);
				} catch (err) {
					// Log but don't fail the mutation - search can be enabled manually
					console.error("Failed to toggle search:", err);
				}
			}

			return result;
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ["schema", "collections", slug],
			});
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
		},
		onError: (mutationError) => {
			toastManager.add({
				title: t`Failed to save`,
				description: mutationError instanceof Error ? mutationError.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const addFieldMutation = useMutation({
		mutationFn: (input: CreateFieldInput) => createField(slug, input),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ["schema", "collections", slug],
			});
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			// A reference field creates a relationship server-side, so the list the
			// next dialog computes its free sides from is stale without this.
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
		},
	});

	const updateFieldMutation = useMutation({
		mutationFn: ({ fieldSlug, input }: { fieldSlug: string; input: CreateFieldInput }) =>
			updateField(slug, fieldSlug, input),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ["schema", "collections", slug],
			});
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			// Binding a field creates a relationship, and a relabel renames a role
			// on one.
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
		},
	});

	const deleteFieldMutation = useMutation({
		mutationFn: ({
			fieldSlug,
			alsoDeleteRelation,
		}: {
			fieldSlug: string;
			alsoDeleteRelation?: boolean;
		}) => deleteField(slug, fieldSlug, { deleteRelation: alsoDeleteRelation }),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ["schema", "collections", slug],
			});
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			// Deleting the relationship takes the field on its other end with it,
			// so every collection's field list and the relations list can change.
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
		},
	});

	const createRelationMutation = useMutation({
		mutationFn: (input: CreateRelationInput) => createRelation(input),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
		},
	});

	const updateRelationMutation = useMutation({
		mutationFn: ({ id, input }: { id: string; input: UpdateRelationInput }) =>
			updateRelation(id, input),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
			// The relation's limits are what the manifest reports as a bound
			// field's `multiple`, so the entry editor's picker is stale without
			// this.
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
		},
	});

	const deleteRelationMutation = useMutation({
		mutationFn: (id: string) => deleteRelation(id),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["relations"] });
			// The fields bound to the relation went with it, on both of the
			// content types it joined.
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections"] });
			void queryClient.invalidateQueries({ queryKey: ["schema", "collections", slug] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
		},
	});

	const reorderFieldsMutation = useMutation({
		mutationFn: (fieldSlugs: string[]) => reorderFields(slug, fieldSlugs),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ["schema", "collections", slug],
			});
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
		},
	});

	if (error) {
		return <ErrorScreen error={error.message} />;
	}

	if (isLoading) {
		return <LoadingScreen />;
	}

	return (
		<ContentTypeEditor
			collection={collection}
			isSaving={updateMutation.isPending}
			onSave={(input) => updateMutation.mutate(input)}
			onAddField={(input) => addFieldMutation.mutateAsync(input)}
			onUpdateField={(fieldSlug, input) => updateFieldMutation.mutateAsync({ fieldSlug, input })}
			onDeleteField={(fieldSlug, options) =>
				deleteFieldMutation.mutateAsync({ fieldSlug, alsoDeleteRelation: options?.deleteRelation })
			}
			onReorderFields={(fieldSlugs) => reorderFieldsMutation.mutate(fieldSlugs)}
			onCreateRelation={(input) => createRelationMutation.mutateAsync(input)}
			onUpdateRelation={(id, input) => updateRelationMutation.mutateAsync({ id, input })}
			onDeleteRelation={(id) => deleteRelationMutation.mutateAsync(id)}
			isDeletingRelation={deleteRelationMutation.isPending}
			deleteRelationError={deleteRelationMutation.error}
		/>
	);
}

// Auto-generated plugin settings route (from admin.settingsSchema).
// Lives under /plugins-manager so it can never shadow a plugin's own
// admin pages (which own the /plugins/$pluginId/* namespace).
const pluginSettingsRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins-manager/$pluginId/settings",
	component: () => (
		<RequireAdmin>
			<PluginSettingsPage />
		</RequireAdmin>
	),
	staticData: {
		pageTitle: msg`Plugin Settings`,
		breadcrumb: { parent: "/plugins-manager", dynamic: true },
	},
});

function PluginSettingsPage() {
	const { pluginId } = useParams({ from: "/_admin/plugins-manager/$pluginId/settings" });
	return <PluginSettings pluginId={pluginId} />;
}

// Plugin page route
const pluginRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "/plugins/$pluginId/$",
	component: PluginPage,
	staticData: { pageTitle: msg`Plugin` },
});

function PluginPage() {
	const { pluginId } = useParams({ from: "/_admin/plugins/$pluginId/$" });
	const { _splat } = useParams({ from: "/_admin/plugins/$pluginId/$" });
	const pagePath = "/" + (_splat || "");

	// Get plugin page component from context (trusted plugins with React)
	const PluginComponent = usePluginPage(pluginId, pagePath);

	if (PluginComponent) {
		return <PluginComponent />;
	}

	// No React component — fall back to Block Kit rendering
	return <SandboxedPluginPage pluginId={pluginId} page={pagePath} />;
}

// Catch-all 404 route
const notFoundRoute = createRoute({
	getParentRoute: () => adminLayoutRoute,
	path: "$",
	component: () => <NotFoundPage />,
	staticData: { pageTitle: msg`Page not found` },
});

// Create route tree with admin routes under layout and setup route separate
const adminRoutes = adminLayoutRoute.addChildren([
	dashboardRoute,
	calendarRoute,
	contentListRoute,
	contentNewRoute,
	contentEditRoute,
	contentTypesListRoute,
	contentTypesNewRoute,
	relationsListRoute,
	contentTypesEditRoute,
	mediaRoute,
	commentsRoute,
	menuListRoute,
	menuEditorRoute,
	pluginManagerRoute,
	pluginSettingsRoute,
	marketplaceDetailRoute,
	registryBrowseRoute,
	registryDetailRoute,
	marketplaceBrowseRoute,
	themeMarketplaceBrowseRoute,
	themeMarketplaceDetailRoute,
	pluginRoute,
	redirectsRoute,
	sectionsListRoute,
	sectionEditRoute,
	taxonomyRoute,
	usersRoute,
	bylinesRoute,
	bylineSchemaRoute,
	widgetsRoute,
	settingsRoute,
	mediaUsageSettingsRoute,
	generalSettingsRoute,
	socialSettingsRoute,
	seoSettingsRoute,
	cacheSettingsRoute,
	securitySettingsRoute,
	allowedDomainsSettingsRoute,
	apiTokenSettingsRoute,
	emailSettingsRoute,
	backupSettingsRoute,
	transferSettingsRoute,
	sidebarsSettingsRoute,
	wordpressImportRoute,
	notFoundRoute,
]);

const routeTree = baseRootRoute.addChildren([
	setupRoute,
	loginRoute,
	magicLinkConfirmRoute,
	signupRoute,
	inviteAcceptRoute,
	deviceRoute,
	adminRoutes,
]);

// Create router
export function createAdminRouter(queryClient: QueryClient) {
	return createRouter({
		routeTree,
		context: { queryClient },
		basepath: "/_emdash/admin",
		defaultPreload: "intent",
	});
}

// Declare router type
declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAdminRouter>;
	}
}

// Shared components

export function ConfigurationLoadingScreen() {
	const { t } = useLingui();
	return (
		<div className="emdash-configuration-loader">
			<div className="loader-inner">
				<div
					className="spinner emdash-configuration-spinner"
					role="status"
					aria-label={t`Loading`}
				/>
				<p className="emdash-configuration-label">{t`Loading configuration...`}</p>
			</div>
		</div>
	);
}

function LoadingScreen() {
	const { t } = useLingui();
	return (
		<div className="flex items-center justify-center min-h-screen">
			<div className="flex flex-col items-center text-center">
				<Loader />
				<p className="mt-4 text-kumo-subtle">{t`Loading configuration...`}</p>
			</div>
		</div>
	);
}

function ErrorScreen({ error }: { error: string }) {
	const { t } = useLingui();
	return (
		<div className="flex items-center justify-center min-h-screen">
			<div className="flex flex-col items-center text-center">
				<h1 className="text-2xl font-semibold leading-tight text-kumo-danger">{t`Error`}</h1>
				<p className="mt-2 text-sm text-kumo-subtle">{error}</p>
				<Button onClick={() => window.location.reload()} className="mt-4">
					{t`Retry`}
				</Button>
			</div>
		</div>
	);
}

function NotFoundPage({ message }: { message?: string }) {
	const { t } = useLingui();
	return (
		<div className="flex items-center justify-center min-h-[50vh]">
			<div className="text-center">
				<h1 className="text-2xl font-semibold leading-tight">{t`Page Not Found`}</h1>
				<p className="mt-2 text-sm text-kumo-subtle">
					{message ?? t`The page you're looking for doesn't exist.`}
				</p>
				<Link to="/" className="mt-4 inline-block text-kumo-link">
					{t`Go to Dashboard`}
				</Link>
			</div>
		</div>
	);
}

export { Link, useNavigate, useParams };
