/**
 * API client for EmDash admin
 *
 * Re-exports all API modules for backwards compatibility.
 */

// Base client and shared types
export { apiPath, pathSegments, withQuery, type ApiPath } from "../../api-path.js";
export {
	API_BASE,
	ApiResponseError,
	publicApiFetch as apiFetch,
	isListConflict,
	isTerminalRequestError,
	parseApiResponse,
	throwResponseError,
	type FindManyResult,
	type AdminManifest,
	fetchManifest,
	fetchAuthMode,
} from "./client.js";

// Content CRUD and revisions
export {
	type ContentSeo,
	type ContentSeoInput,
	type ContentItem,
	type CreateContentInput,
	type UpdateContentInput,
	type TrashedContentItem,
	type PreviewUrlResponse,
	type Revision,
	type RevisionAuthor,
	type RevisionListItem,
	type RevisionListResponse,
	type TranslationSummary,
	type TranslationsResponse,
	getDraftStatus,
	fetchContentList,
	fetchContentAuthors,
	type ContentAuthor,
	type ContentDateField,
	fetchContent,
	fetchTranslations,
	createContent,
	updateContent,
	deleteContent,
	fetchTrashedContent,
	restoreContent,
	permanentDeleteContent,
	duplicateContent,
	scheduleContent,
	unscheduleContent,
	getPreviewUrl,
	requestPreviewUrl,
	publishContent,
	unpublishContent,
	discardDraft,
	compareRevisions,
	fetchRevisions,
	fetchRevisionEditors,
	fetchRevision,
	restoreRevision,
} from "./content.js";

// Media
export {
	type MediaItem,
	type LocalMediaItem,
	type MediaFolder,
	type MediaFolderListResult,
	type MediaUpdateInput,
	type MediaUploadOptions,
	type MediaUsageCoverageStatus,
	type MediaUsageCoverage,
	type MediaUsageOccurrenceDetail,
	type MediaUsageSourceDetail,
	type MediaUsageEntryDetail,
	type MediaUsageSiteSettingDetail,
	type MediaUsageDetailsResponse,
	type MediaProviderCapabilities,
	type MediaProviderInfo,
	type MediaProviderItem,
	type UploadMediaOptions,
	MEDIA_SEARCH_MAX_LENGTH,
	fetchMediaList,
	fetchMediaItem,
	fetchMediaUsageDetails,
	MediaUsageAccessDeniedError,
	fetchMediaFolders,
	fetchMediaFolder,
	createMediaFolder,
	renameMediaFolder,
	deleteMediaFolder,
	uploadMedia,
	replaceMediaImage,
	deleteMedia,
	updateMedia,
	fetchMediaProviders,
	fetchProviderMedia,
	uploadToProvider,
	deleteFromProvider,
} from "./media.js";

// Schema (Content Type Builder)
export {
	type FieldType,
	type SchemaCollection,
	type SchemaField,
	type SchemaCollectionWithFields,
	type CreateCollectionInput,
	type UpdateCollectionInput,
	type CreateFieldInput,
	type UpdateFieldInput,
	type BlockType,
	type OrphanedTable,
	fetchCollections,
	fetchCollection,
	createCollection,
	updateCollection,
	deleteCollection,
	fetchFields,
	createField,
	updateField,
	deleteField,
	reorderFields,
	reorderCollections,
	fetchOrphanedTables,
	registerOrphanedTable,
	fetchBlockTypes,
} from "./schema.js";

// Plugins
export {
	type PluginInfo,
	type SettingField,
	fetchPlugins,
	fetchPlugin,
	fetchPluginSettings,
	updatePluginSettings,
	enablePlugin,
	disablePlugin,
	setPluginMcpEnabled,
} from "./plugins.js";

// Settings
export type {
	SiteSettings,
	SiteSettingsUpdate,
	SiteDomain,
	CacheInvalidateRequest,
	CacheInvalidateResult,
	CacheRouteLayerStatus,
	CacheObjectLayerStatus,
} from "./settings.js";
export {
	fetchSettings,
	updateSettings,
	fetchSiteDomain,
	changeSiteDomain,
	createSignInHandover,
	notifyUsersOfDomain,
	invalidateCache,
} from "./settings.js";

// Users, passkeys, allowed domains
export {
	type UserListItem,
	type UserDetail,
	type UpdateUserInput,
	type PasskeyInfo,
	type AllowedDomain,
	type CreateAllowedDomainInput,
	type UpdateAllowedDomainInput,
	type SignupVerifyResult,
	type InviteVerifyResult,
	fetchUsers,
	fetchUser,
	updateUser,
	sendRecoveryLink,
	disableUser,
	enableUser,
	inviteUser,
	validateInviteToken,
	fetchPasskeys,
	renamePasskey,
	deletePasskey,
	fetchAllowedDomains,
	createAllowedDomain,
	updateAllowedDomain,
	deleteAllowedDomain,
	requestSignup,
	verifySignupToken,
	completeSignup,
	hasAllowedDomains,
} from "./users.js";

// Bylines
export {
	type BylineSummary,
	type BylineInput,
	type BylineTranslationInput,
	type BylineCreditInput,
	type BylineCustomFieldValue,
	fetchBylines,
	fetchByline,
	createByline,
	updateByline,
	deleteByline,
	fetchBylineTranslations,
	createBylineTranslation,
} from "./bylines.js";

// Byline custom-field schema (Discussion #1174)
export {
	type BylineFieldType,
	type BylineFieldValidation,
	type BylineFieldDefinition,
	type BylineFieldUsage,
	type CreateBylineFieldInput,
	type UpdateBylineFieldInput,
	listBylineFields,
	getBylineFieldUsage,
	createBylineField,
	updateBylineField,
	deleteBylineField,
	reorderBylineFields,
} from "./byline-fields.js";

// Menus
export {
	type Menu,
	type MenuItem,
	type MenuWithItems,
	type MenuTranslation,
	type MenuTranslationsResponse,
	type CreateMenuInput,
	type UpdateMenuInput,
	type CreateMenuItemInput,
	type UpdateMenuItemInput,
	type ReorderMenuItemsInput,
	type LocaleOptions as MenuLocaleOptions,
	fetchMenus,
	fetchMenu,
	createMenu,
	updateMenu,
	deleteMenu,
	createMenuItem,
	updateMenuItem,
	deleteMenuItem,
	reorderMenuItems,
	fetchMenuTranslations,
	createMenuTranslation,
} from "./menus.js";

// Widget areas
export {
	type WidgetArea,
	type Widget,
	type WidgetComponent,
	type CreateWidgetAreaInput,
	type CreateWidgetInput,
	type UpdateWidgetInput,
	fetchWidgetAreas,
	fetchWidgetArea,
	createWidgetArea,
	deleteWidgetArea,
	createWidget,
	updateWidget,
	deleteWidget,
	reorderWidgets,
	fetchWidgetComponents,
} from "./widgets.js";

// Sections
export {
	type SectionSource,
	type Section,
	type SectionsResult,
	type CreateSectionInput,
	type UpdateSectionInput,
	type GetSectionsOptions,
	fetchSections,
	fetchSection,
	createSection,
	updateSection,
	deleteSection,
} from "./sections.js";

// Taxonomies
export {
	type TaxonomyTerm,
	type TaxonomyDef,
	type TermTranslation,
	type TermTranslationsResponse,
	type CreateTaxonomyInput,
	type CreateTermInput,
	type UpdateTermInput,
	fetchTaxonomyDefs,
	fetchTaxonomyDef,
	fetchTerms,
	createTaxonomy,
	createTerm,
	updateTerm,
	deleteTerm,
	fetchTermTranslations,
	createTermTranslation,
} from "./taxonomies.js";

// WordPress import
export {
	type FieldCompatibility,
	type ImportFieldDef,
	type CollectionSchemaStatus,
	type PostTypeAnalysis,
	type AttachmentInfo,
	type NavMenu,
	type CustomTaxonomy,
	type WpAuthorInfo,
	type WxrAnalysis,
	type PrepareRequest,
	type PrepareResult,
	type AuthorMapping,
	type ImportConfig,
	type ImportResult,
	type MediaImportResult,
	type MediaImportProgress,
	type WpImportProgress,
	type RewriteUrlsResult,
	type SourceCapabilities,
	type SourceAuth,
	type SuggestedAction,
	type SourceProbeResult,
	type ProbeResult,
	type WpPluginAnalysis,
	analyzeWxr,
	prepareWxrImport,
	executeWxrImport,
	importWxrMedia,
	importWxrMediaBatched,
	probeImportUrl,
	rewriteContentUrls,
	analyzeWpPluginSite,
	executeWpPluginImport,
} from "./import.js";

// API Tokens
export {
	type ApiTokenInfo,
	type ApiTokenCreateResult,
	type CreateApiTokenInput,
	type ApiTokenScopeValue,
	API_TOKEN_SCOPES,
	fetchApiTokens,
	createApiToken,
	revokeApiToken,
} from "./api-tokens.js";

// Comments
export {
	type AdminComment,
	type CommentStatus,
	type CommentCounts,
	type BulkAction,
	fetchComments,
	fetchCommentCounts,
	fetchComment,
	updateCommentStatus,
	deleteComment,
	bulkCommentAction,
} from "./comments.js";

// Dashboard
export {
	type CollectionStats,
	type RecentItem,
	type DashboardStats,
	fetchDashboardStats,
} from "./dashboard.js";

// Search
export { type SearchEnableResult, setSearchEnabled } from "./search.js";

// Marketplace
export {
	type MarketplaceAuthor,
	type MarketplaceAuditSummary,
	type MarketplaceImageAuditSummary,
	type MarketplaceVersion,
	type MarketplacePluginSummary,
	type MarketplacePluginDetail,
	type MarketplaceSearchResult,
	type MarketplaceSearchOpts,
	type PluginUpdateInfo,
	type InstallPluginOpts,
	type UpdatePluginOpts,
	type UninstallPluginOpts,
	searchMarketplace,
	fetchMarketplacePlugin,
	installMarketplacePlugin,
	updateMarketplacePlugin,
	uninstallMarketplacePlugin,
	checkPluginUpdates,
	CAPABILITY_LABELS,
	describeCapability,
} from "./marketplace.js";

// Email settings
export {
	type EmailProvider,
	type EmailSettings,
	fetchEmailSettings,
	sendTestEmail,
} from "./email-settings.js";

// Theme marketplace
export {
	type ThemeAuthor,
	type ThemeAuthorDetail,
	type ThemeSummary,
	type ThemeDetail,
	type ThemeSearchResult,
	type ThemeSearchOpts,
	searchThemes,
	fetchTheme,
	generatePreviewUrl,
} from "./theme-marketplace.js";

// Redirects
export {
	type Redirect,
	type NotFoundSummary,
	type CreateRedirectInput,
	type UpdateRedirectInput,
	type RedirectListOptions,
	type RedirectListResult,
	fetchRedirects,
	createRedirect,
	updateRedirect,
	deleteRedirect,
	fetch404Summary,
} from "./redirects.js";

// Current user
export { type CurrentUser, useCurrentUser } from "./current-user.js";

// Relations (reference fields)
export {
	type BoundField,
	type CreateRelationInput,
	type EntryRef,
	type ReferencePageOptions,
	type RelationDef,
	type RelationSide,
	type RelationWithUsage,
	type UpdateRelationInput,
	createRelation,
	deleteRelation,
	fetchReferenceChildren,
	fetchReferenceParents,
	fetchRelation,
	fetchRelations,
	updateRelation,
} from "./relations.js";

// Entry edit locks
export {
	type EntryLockHolder,
	type EntryLockStatus,
	acquireEntryLock,
	releaseEntryLock,
	entryLockRefusal,
} from "./entry-lock.js";

// Editorial comment threads
export {
	type EditorialAnchorUpdate,
	type EditorialComment,
	type EditorialEntry,
	type EditorialPerson,
	type EditorialThread,
	type EditorialThreadStatus,
	createEditorialThread,
	deleteEditorialComment,
	deleteEditorialThread,
	editEditorialComment,
	fetchEditorialMentionable,
	fetchEditorialThreads,
	replyToEditorialThread,
	setEditorialThreadStatus,
	updateEditorialAnchors,
} from "./editorial-threads.js";

// Share links
export {
	PREVIEW_LINK_LIFETIMES,
	createPreviewLink,
	extendPreviewLink,
	fetchPreviewLinks,
	fetchPreviewLinkSettings,
	fetchSitePreviewLinks,
	revokeAllPreviewLinks,
	revokeEntryPreviewLinks,
	revokePreviewLink,
	updatePreviewLinkSettings,
	type PreviewLink,
	type PreviewLinkSettings,
	type SitePreviewLink,
} from "./preview-links.js";
