import { Badge, Button, Checkbox, Input, InputArea, Label, Select, Switch } from "@cloudflare/kumo";
import {
	DndContext,
	closestCenter,
	type DragEndEvent,
	KeyboardSensor,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Plus, DotsSixVertical, Pencil, Trash, Database, FileText } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as React from "react";

import { fetchCollections, fetchRelations } from "../lib/api";
import type {
	CollectionSeoSchemaType,
	SchemaCollectionWithFields,
	SchemaField,
	CreateFieldInput,
	CreateCollectionInput,
	UpdateCollectionInput,
} from "../lib/api";
import type {
	CreateRelationInput,
	RelationDef,
	UpdateRelationInput,
} from "../lib/api/relations.js";
import { useConfirmedRequest } from "../lib/dialog-form.js";
import { cn, slugifyIdentifier } from "../lib/utils";
import { ConfirmDialog } from "./ConfirmDialog";
import { EditorHeader } from "./EditorHeader";
import { FieldEditor } from "./FieldEditor";
import { RelationImpact } from "./RelationImpact.js";
import { RelationsPanel } from "./RelationsPanel.js";
import { SaveButton } from "./SaveButton";

const MULTIPLE_PLACEHOLDERS_IN_SEGMENT = /\{\w+\}[^/]*\{\w+\}/;

export interface ContentTypeEditorProps {
	collection?: SchemaCollectionWithFields;
	isNew?: boolean;
	isSaving?: boolean;
	onSave: (input: CreateCollectionInput | UpdateCollectionInput) => void;
	/** Resolves once the field is saved; rejects with the server's message. */
	onAddField?: (input: CreateFieldInput) => Promise<unknown>;
	/** Resolves once the field is saved; rejects with the server's message. */
	onUpdateField?: (fieldSlug: string, input: CreateFieldInput) => Promise<unknown>;
	/** `deleteRelation` also removes the relationship a reference field views,
	 * its links, and the field on the other end. Return the request's promise to
	 * keep the confirmation open, showing its progress and any failure. */
	onDeleteField?: (
		fieldSlug: string,
		options?: { deleteRelation?: boolean },
	) => void | Promise<unknown>;
	onReorderFields?: (fieldSlugs: string[]) => void;
	/** Resolves with the new relation; rejects with the server's message. */
	onCreateRelation?: (input: CreateRelationInput) => Promise<RelationDef>;
	/** Resolves once the relation is saved; rejects with the server's message. */
	onUpdateRelation?: (id: string, input: UpdateRelationInput) => Promise<unknown>;
	/** Also removes the relation's links and the reference fields bound to it. */
	onDeleteRelation?: (id: string) => Promise<unknown>;
	isDeletingRelation?: boolean;
	deleteRelationError?: unknown;
}

interface SupportOptionDef {
	value: string;
	label: MessageDescriptor;
	description: MessageDescriptor;
}

const MODERATION_OPTIONS: Record<"all" | "first_time" | "none", MessageDescriptor> = {
	all: msg`All comments require approval`,
	first_time: msg`First-time commenters only`,
	none: msg`No moderation (auto-approve all)`,
};

const SUPPORT_OPTIONS: SupportOptionDef[] = [
	{
		value: "drafts",
		label: msg`Drafts`,
		description: msg`Save content as draft before publishing`,
	},
	{
		value: "revisions",
		label: msg`Revisions`,
		description: msg`Track content history`,
	},
	{
		value: "preview",
		label: msg`Preview`,
		description: msg`Preview content before publishing`,
	},
	{
		value: "search",
		label: msg`Search`,
		description: msg`Enable full-text search on this collection`,
	},
];

/**
 * System fields that exist on every collection
 * These are created automatically and cannot be modified
 */
interface SystemFieldDef {
	slug: string;
	label: MessageDescriptor;
	type: string;
	description: MessageDescriptor;
}

const SYSTEM_FIELDS: SystemFieldDef[] = [
	{
		slug: "id",
		label: msg`ID`,
		type: "text",
		description: msg`Unique identifier (ULID)`,
	},
	{
		slug: "slug",
		label: msg`Slug`,
		type: "text",
		description: msg`URL-friendly identifier`,
	},
	{
		slug: "status",
		label: msg`Status`,
		type: "text",
		description: msg`draft, published, or archived`,
	},
	{
		slug: "created_at",
		label: msg`Created At`,
		type: "datetime",
		description: msg`When the entry was created`,
	},
	{
		slug: "updated_at",
		label: msg`Updated At`,
		type: "datetime",
		description: msg`When the entry was last modified`,
	},
	{
		slug: "published_at",
		label: msg`Published At`,
		type: "datetime",
		description: msg`When the entry was published`,
	},
];

/**
 * Content Type editor for creating/editing collections
 */
export function ContentTypeEditor({
	collection,
	isNew,
	isSaving,
	onSave,
	onAddField,
	onUpdateField,
	onDeleteField,
	onReorderFields,
	onCreateRelation,
	onUpdateRelation,
	onDeleteRelation,
	isDeletingRelation,
	deleteRelationError,
}: ContentTypeEditorProps) {
	const { t } = useLingui();
	const _navigate = useNavigate();

	// Form state
	const [slug, setSlug] = React.useState(collection?.slug ?? "");
	const [label, setLabel] = React.useState(collection?.label ?? "");
	const [labelSingular, setLabelSingular] = React.useState(collection?.labelSingular ?? "");
	const [description, setDescription] = React.useState(collection?.description ?? "");
	const [urlPattern, setUrlPattern] = React.useState(collection?.urlPattern ?? "");
	const [dateField, setDateField] = React.useState(collection?.dateField ?? "");
	const [routable, setRoutable] = React.useState(collection?.routable ?? true);
	const [editLocking, setEditLocking] = React.useState(collection?.editLocking ?? true);
	const [icon, setIcon] = React.useState(collection?.icon ?? "");
	const [group, setGroup] = React.useState(collection?.group ?? "");
	const [hidden, setHidden] = React.useState(collection?.hidden ?? false);
	const [quickCreate, setQuickCreate] = React.useState(collection?.admin?.quickCreate ?? true);
	// SEO is managed via the separate `hasSeo` field; strip any legacy "seo" entry
	// so it isn't sent back on save (the API enum rejects it).
	const [supports, setSupports] = React.useState<string[]>(
		(collection?.supports ?? ["drafts", "revisions"]).filter((s) => s !== "seo"),
	);

	// SEO state
	const [hasSeo, setHasSeo] = React.useState(collection?.hasSeo ?? false);
	const [seoSchemaType, setSeoSchemaType] = React.useState<CollectionSeoSchemaType | "">(
		collection?.admin?.seo?.schemaType ?? "",
	);

	// Comment settings state
	const [commentsEnabled, setCommentsEnabled] = React.useState(
		collection?.commentsEnabled ?? false,
	);
	const [commentsModeration, setCommentsModeration] = React.useState<"all" | "first_time" | "none">(
		collection?.commentsModeration ?? "first_time",
	);
	const [commentsClosedAfterDays, setCommentsClosedAfterDays] = React.useState(
		collection?.commentsClosedAfterDays ?? 90,
	);
	const [commentsAutoApproveUsers, setCommentsAutoApproveUsers] = React.useState(
		collection?.commentsAutoApproveUsers ?? true,
	);

	// Field editor state
	const [fieldEditorOpen, setFieldEditorOpen] = React.useState(false);
	const [editingField, setEditingField] = React.useState<SchemaField | undefined>();
	const [fieldSaving, setFieldSaving] = React.useState(false);
	const [fieldSaveError, setFieldSaveError] = React.useState<unknown>(null);
	const [deleteFieldTarget, setDeleteFieldTarget] = React.useState<SchemaField | null>(null);
	// Checked by default: deleting a reference field almost always means the
	// relationship it views is finished too.
	const [deleteFieldRelation, setDeleteFieldRelation] = React.useState(true);

	const urlPatternChanged = urlPattern !== (collection?.urlPattern ?? "");
	const urlPatternSharesSegment =
		urlPatternChanged && MULTIPLE_PLACEHOLDERS_IN_SEGMENT.test(urlPattern);
	const urlPatternValid =
		!urlPattern || (urlPattern.includes("{slug}") && !urlPatternSharesSegment);

	const slugError =
		isNew && !slug && label.trim().length > 0
			? t`A slug cannot be generated from this label. Type one manually using lowercase letters, numbers, and underscores.`
			: undefined;

	// Track whether form has unsaved changes
	const hasChanges = React.useMemo(() => {
		if (isNew) return slug && label;
		if (!collection) return false;
		return (
			label !== collection.label ||
			labelSingular !== (collection.labelSingular ?? "") ||
			description !== (collection.description ?? "") ||
			urlPattern !== (collection.urlPattern ?? "") ||
			dateField !== (collection.dateField ?? "") ||
			routable !== (collection.routable ?? true) ||
			editLocking !== (collection.editLocking ?? true) ||
			icon !== (collection.icon ?? "") ||
			group !== (collection.group ?? "") ||
			hidden !== (collection.hidden ?? false) ||
			quickCreate !== (collection.admin?.quickCreate ?? true) ||
			seoSchemaType !== (collection.admin?.seo?.schemaType ?? "") ||
			JSON.stringify([...supports].toSorted()) !==
				JSON.stringify(collection.supports.filter((s) => s !== "seo").toSorted()) ||
			hasSeo !== collection.hasSeo ||
			commentsEnabled !== collection.commentsEnabled ||
			commentsModeration !== collection.commentsModeration ||
			commentsClosedAfterDays !== collection.commentsClosedAfterDays ||
			commentsAutoApproveUsers !== collection.commentsAutoApproveUsers
		);
	}, [
		isNew,
		collection,
		slug,
		label,
		labelSingular,
		description,
		urlPattern,
		dateField,
		routable,
		editLocking,
		icon,
		group,
		hidden,
		quickCreate,
		seoSchemaType,
		supports,
		hasSeo,
		commentsEnabled,
		commentsModeration,
		commentsClosedAfterDays,
		commentsAutoApproveUsers,
	]);

	// Auto-generate slug from plural label
	const handleLabelChange = (value: string) => {
		setLabel(value);
		if (isNew) {
			setSlug(slugifyIdentifier(value));
		}
	};

	// Auto-generate plural label (and slug) from singular label
	const handleSingularLabelChange = (value: string) => {
		setLabelSingular(value);
		if (isNew) {
			const pluralLabel = value ? `${value}s` : "";
			handleLabelChange(pluralLabel);
		}
	};

	const handleSupportToggle = (value: string) => {
		setSupports((prev) =>
			prev.includes(value) ? prev.filter((s) => s !== value) : [...prev, value],
		);
	};

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const nextAdminConfig = () => {
			const nextSeo = seoSchemaType ? { schemaType: seoSchemaType } : undefined;
			const nextQuickCreate = quickCreate ? undefined : false;
			if (isNew) {
				if (nextQuickCreate === undefined && !nextSeo) return undefined;
				return {
					...(nextQuickCreate === false ? { quickCreate: false } : {}),
					...(nextSeo ? { seo: nextSeo } : {}),
				};
			}
			const quickCreateChanged = quickCreate !== (collection?.admin?.quickCreate ?? true);
			const schemaTypeChanged = seoSchemaType !== (collection?.admin?.seo?.schemaType ?? "");
			if (!quickCreateChanged && !schemaTypeChanged) return undefined;
			return {
				...collection?.admin,
				quickCreate: nextQuickCreate,
				seo: nextSeo,
			};
		};

		if (isNew) {
			onSave({
				slug,
				label,
				labelSingular: labelSingular || undefined,
				description: description || undefined,
				urlPattern: urlPattern || undefined,
				routable,
				editLocking,
				icon: icon.trim() || undefined,
				group: group.trim() || undefined,
				hidden,
				admin: nextAdminConfig(),
				supports,
				hasSeo,
			});
		} else {
			onSave({
				label,
				labelSingular: labelSingular || undefined,
				description: description || undefined,
				urlPattern: urlPattern || undefined,
				...(dateField !== (collection?.dateField ?? "") ? { dateField: dateField || null } : {}),
				routable,
				editLocking,
				icon: icon.trim(),
				group: group.trim() || null,
				hidden,
				admin: nextAdminConfig(),
				supports,
				hasSeo,
				commentsEnabled,
				commentsModeration,
				commentsClosedAfterDays,
				commentsAutoApproveUsers,
			});
		}
	};

	const handleFieldSave = async (input: CreateFieldInput) => {
		setFieldSaving(true);
		setFieldSaveError(null);
		try {
			if (editingField) {
				await onUpdateField?.(editingField.slug, input);
			} else {
				await onAddField?.(input);
			}
			setFieldEditorOpen(false);
			setEditingField(undefined);
		} catch (err) {
			setFieldSaveError(err);
		} finally {
			setFieldSaving(false);
		}
	};

	const handleEditField = (field: SchemaField) => {
		if (field.unsupportedType) return;
		setEditingField(field);
		setFieldSaveError(null);
		setFieldEditorOpen(true);
	};

	const handleAddField = () => {
		setEditingField(undefined);
		setFieldSaveError(null);
		setFieldEditorOpen(true);
	};

	const isFromCode = collection?.source === "code";
	const fields = collection?.fields ?? [];

	React.useEffect(() => {
		if (
			dateField &&
			dateField !== "publishedAt" &&
			dateField !== "createdAt" &&
			dateField !== "updatedAt" &&
			!fields.some((field) => field.slug === dateField && field.type === "datetime")
		) {
			setDateField(collection?.dateField ?? "");
		}
	}, [dateField, fields, collection?.dateField]);

	const { data: relations = [], isLoading: relationsLoading } = useQuery({
		queryKey: ["relations"],
		queryFn: () => fetchRelations(),
	});
	const { data: allCollections = [] } = useQuery({
		queryKey: ["schema", "collections"],
		queryFn: fetchCollections,
	});
	const targetRelationSlug = deleteFieldTarget?.validation?.relation;
	const targetRelation = relations.find((rel) => rel.slug === targetRelationSlug);
	const deleteField = useConfirmedRequest(
		deleteFieldTarget
			? () =>
					onDeleteField?.(
						deleteFieldTarget.slug,
						targetRelation ? { deleteRelation: deleteFieldRelation } : undefined,
					)
			: undefined,
	);
	const requestDeleteField = (field: SchemaField) => {
		setDeleteFieldRelation(true);
		setDeleteFieldTarget(field);
		deleteField.show();
	};

	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

	const handleDragEnd = (event: DragEndEvent) => {
		const { active, over } = event;
		if (!over || active.id === over.id) return;
		const oldIndex = fields.findIndex((f) => f.id === active.id);
		const newIndex = fields.findIndex((f) => f.id === over.id);
		if (oldIndex === -1 || newIndex === -1) return;
		const reordered = arrayMove(fields, oldIndex, newIndex);
		onReorderFields?.(reordered.map((f) => f.slug));
	};

	return (
		<div className="space-y-6">
			<EditorHeader
				actions={
					!isFromCode && !isNew ? (
						<SaveButton
							type="submit"
							form="content-type-editor-form"
							isDirty={!!hasChanges}
							isSaving={!!isSaving}
							disabled={!urlPatternValid}
						/>
					) : null
				}
			>
				<h1 className="truncate text-2xl font-semibold">
					{isNew ? t`New Content Type` : collection?.label}
				</h1>
				{!isNew && (
					<p className="text-kumo-subtle text-sm">
						<code dir="ltr" className="bg-kumo-tint px-1.5 py-0.5 rounded">
							{collection?.slug}
						</code>
						{isFromCode && <span className="ms-2 text-kumo-info">{t`Defined in code`}</span>}
					</p>
				)}
			</EditorHeader>

			{isFromCode && (
				<div className="rounded-lg border border-kumo-info/50 bg-kumo-info-tint p-4">
					<div className="flex items-center space-x-2">
						<FileText className="h-5 w-5 text-kumo-info" />
						<p className="text-sm text-kumo-subtle">
							{t`This collection is defined in code. Some settings cannot be changed here. Edit your live.config.ts file to modify the schema.`}
						</p>
					</div>
				</div>
			)}

			<div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
				{/* Settings form */}
				<div className="lg:col-span-1">
					<form id="content-type-editor-form" onSubmit={handleSubmit} className="space-y-4">
						<div className="rounded-lg border bg-kumo-base p-4 space-y-4">
							<h2 className="font-semibold">{t`Settings`}</h2>

							<Input
								label={t`Label (Singular)`}
								value={labelSingular}
								onChange={(e) => handleSingularLabelChange(e.target.value)}
								placeholder={t`Post`}
								disabled={isFromCode}
							/>

							<Input
								label={t`Label (Plural)`}
								value={label}
								onChange={(e) => handleLabelChange(e.target.value)}
								placeholder={t`Posts`}
								disabled={isFromCode}
							/>

							{isNew && (
								<div>
									<Input
										dir="ltr"
										label={t`Slug`}
										value={slug}
										onChange={(e) => setSlug(e.target.value)}
										placeholder="posts"
										disabled={!isNew}
										error={slugError}
									/>
									<p className="text-xs text-kumo-subtle mt-2">{t`Used in URLs and API endpoints`}</p>
								</div>
							)}

							<InputArea
								label={t`Description`}
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								placeholder={t`A brief description of this content type`}
								rows={3}
								disabled={isFromCode}
							/>

							<Switch
								checked={routable}
								onCheckedChange={setRoutable}
								disabled={isFromCode}
								label={
									<div>
										<span className="text-sm font-medium">{t`Routable`}</span>
										<p className="text-xs text-kumo-subtle">
											{t`Require a slug before content can be published`}
										</p>
									</div>
								}
							/>

							<Switch
								checked={editLocking}
								onCheckedChange={setEditLocking}
								disabled={isFromCode}
								label={
									<div>
										<span className="text-sm font-medium">{t`Edit locking`}</span>
										<p className="text-xs text-kumo-subtle">
											{t`Hold an entry while someone is editing it, and refuse other writers`}
										</p>
									</div>
								}
							/>

							<div>
								<Input
									dir="ltr"
									label={t`URL Pattern`}
									value={urlPattern}
									onChange={(e) => setUrlPattern(e.target.value)}
									placeholder={`/${slug === "pages" ? "" : `${slug}/`}{slug}`}
									disabled={isFromCode}
								/>
								{urlPattern && !urlPattern.includes("{slug}") && (
									<p className="text-xs text-kumo-danger mt-2">
										{t`Pattern must include a ${"{slug}"} placeholder`}
									</p>
								)}
								{urlPatternSharesSegment && (
									<p className="text-xs text-kumo-danger mt-2">
										{t`Each path segment can contain at most one placeholder, e.g. ${"/{year}/{slug}"}`}
									</p>
								)}
								<p className="text-xs text-kumo-subtle mt-1">
									{t`Pattern for generating URLs, e.g. /blog/${"{slug}"}. Tokens: ${"{slug}"}, ${"{id}"}, and date tokens ${"{year}"}/${"{month}"}/${"{day}"} (also ${"{hour}"}/${"{minute}"}/${"{second}"}) from the publish date — e.g. ${"/{year}/{month}/{day}/{slug}.html"} for WordPress-style permalinks.`}
								</p>
							</div>

							<div className="space-y-3">
								<Label>{t`Navigation`}</Label>
								<div>
									<Input
										label={t`Group`}
										value={group}
										onChange={(e) => setGroup(e.target.value)}
										placeholder={t`Calendar`}
										disabled={isFromCode}
									/>
									<p className="text-xs text-kumo-subtle mt-1">
										{t`Content types with the same group share a collapsible folder in the sidebar`}
									</p>
								</div>
								<div>
									<Input
										dir="ltr"
										label={t`Icon`}
										value={icon}
										onChange={(e) => setIcon(e.target.value)}
										disabled={isFromCode}
									/>
									<p className="text-xs text-kumo-subtle mt-1">
										{t`Phosphor icon name, e.g. calendar-blank or trophy`}
									</p>
								</div>
								<Switch
									checked={hidden}
									onCheckedChange={setHidden}
									disabled={isFromCode}
									label={
										<div>
											<span className="text-sm font-medium">{t`Hide from navigation`}</span>
											<p className="text-xs text-kumo-subtle">
												{t`Removes the sidebar entry, command palette link, dashboard quick action, and dashboard Content card row; entries stay reachable by URL, API, and plugins`}
											</p>
										</div>
									}
								/>
								<Switch
									checked={quickCreate}
									onCheckedChange={setQuickCreate}
									disabled={isFromCode}
									label={
										<div>
											<span className="text-sm font-medium">{t`Quick action on the dashboard`}</span>
											<p className="text-xs text-kumo-subtle">
												{t`Shows a button for creating a new entry`}
											</p>
										</div>
									}
								/>
							</div>

							<div className="space-y-3">
								<Label>{t`Features`}</Label>
								{SUPPORT_OPTIONS.map((option) => (
									<div
										key={option.value}
										className={cn(
											"p-2 rounded-md hover:bg-kumo-tint/50",
											isFromCode && "opacity-60",
										)}
									>
										<Checkbox
											checked={supports.includes(option.value)}
											onCheckedChange={() => handleSupportToggle(option.value)}
											disabled={isFromCode}
											label={
												<div>
													<span className="text-sm font-medium">{t(option.label)}</span>
													<p className="text-xs text-kumo-subtle">{t(option.description)}</p>
												</div>
											}
										/>
									</div>
								))}
							</div>

							{!isNew && (
								<div className="space-y-2">
									<Select
										label={t`Date column source`}
										value={dateField}
										onValueChange={(value) => setDateField(value ?? "")}
										items={Object.fromEntries([
											["", t`Last updated (default)`],
											["publishedAt", t`Published`],
											["createdAt", t`Created`],
											["updatedAt", t`Updated`],
											...fields
												.filter((field) => field.type === "datetime")
												.map((field) => [field.slug, field.label]),
										])}
										disabled={isFromCode}
									/>
									<p className="text-xs text-kumo-subtle">
										{t`Choose which date appears in the content list.`}
									</p>
								</div>
							)}

							{/* SEO toggle */}
							<div className="pt-2 border-t space-y-4">
								<Switch
									checked={hasSeo}
									onCheckedChange={(checked) => setHasSeo(checked)}
									disabled={isFromCode}
									label={
										<div>
											<span className="text-sm font-medium">{t`SEO`}</span>
											<p className="text-xs text-kumo-subtle">
												{t`Add SEO metadata fields (title, description, image) and include in sitemap`}
											</p>
										</div>
									}
								/>
								<div className="space-y-2">
									<Select
										label={t`Structured data type`}
										value={seoSchemaType}
										onValueChange={(value) => {
											if (
												value === "BlogPosting" ||
												value === "Article" ||
												value === "NewsArticle" ||
												value === "WebPage"
											) {
												setSeoSchemaType(value);
											} else {
												setSeoSchemaType("");
											}
										}}
										items={{
											"": t`BlogPosting (default)`,
											BlogPosting: t`BlogPosting`,
											Article: t`Article`,
											NewsArticle: t`NewsArticle`,
											WebPage: t`WebPage (no article node)`,
										}}
										disabled={isFromCode}
									/>
									<p className="text-xs text-kumo-subtle">
										{t`Applies when the template sets the page type to article. Choose WebPage to omit the article from structured data.`}
									</p>
								</div>
							</div>
						</div>

						{/* Comments settings — only for existing collections */}
						{!isNew && (
							<div className="rounded-lg border bg-kumo-base p-4 space-y-4">
								<h2 className="font-semibold">{t`Comments`}</h2>

								<Switch
									checked={commentsEnabled}
									onCheckedChange={(checked) => setCommentsEnabled(checked)}
									disabled={isFromCode}
									label={
										<div>
											<span className="text-sm font-medium">{t`Enable comments`}</span>
											<p className="text-xs text-kumo-subtle">
												{t`Allow visitors to leave comments on this collection's content`}
											</p>
										</div>
									}
								/>

								{commentsEnabled && (
									<>
										<Select
											label={t`Moderation`}
											value={commentsModeration}
											onValueChange={(v) =>
												setCommentsModeration((v as "all" | "first_time" | "none") ?? "first_time")
											}
											items={{
												all: t(MODERATION_OPTIONS.all),
												first_time: t(MODERATION_OPTIONS.first_time),
												none: t(MODERATION_OPTIONS.none),
											}}
											disabled={isFromCode}
										/>

										<Input
											label={t`Close comments after (days)`}
											type="number"
											min={0}
											value={String(commentsClosedAfterDays)}
											onChange={(e) => {
												const parsed = Number.parseInt(e.target.value, 10);
												setCommentsClosedAfterDays(Number.isNaN(parsed) ? 0 : Math.max(0, parsed));
											}}
											disabled={isFromCode}
										/>
										<p className="text-xs text-kumo-subtle -mt-2">
											{t`Set to 0 to never close comments automatically.`}
										</p>

										<Switch
											checked={commentsAutoApproveUsers}
											onCheckedChange={(checked) => setCommentsAutoApproveUsers(checked)}
											disabled={isFromCode}
											label={
												<div>
													<span className="text-sm font-medium">
														{t`Auto-approve authenticated users`}
													</span>
													<p className="text-xs text-kumo-subtle">
														{t`Comments from logged-in CMS users are approved automatically`}
													</p>
												</div>
											}
										/>
									</>
								)}
							</div>
						)}

						{!isFromCode &&
							(isNew ? (
								<Button
									type="submit"
									disabled={!hasChanges || !urlPatternValid}
									loading={isSaving}
									className="w-full justify-center"
								>
									{t`Create Content Type`}
								</Button>
							) : (
								<SaveButton
									type="submit"
									isDirty={!!hasChanges}
									isSaving={!!isSaving}
									announce={false}
									disabled={!urlPatternValid}
									className="w-full justify-center"
								/>
							))}
					</form>
				</div>

				{/* Fields and relations - only shown for existing collections */}
				{!isNew && (
					<div className="lg:col-span-2 space-y-6">
						<div className="rounded-lg border bg-kumo-base">
							<div className="flex items-center justify-between p-4 border-b">
								<div>
									<h2 className="font-semibold">{t`Fields`}</h2>
									<p className="text-sm text-kumo-subtle">
										<Trans>
											{SYSTEM_FIELDS.length} system + {fields.length} custom{" "}
											{plural(fields.length, { one: "field", other: "fields" })}
										</Trans>
									</p>
								</div>
								{!isFromCode && (
									<Button icon={<Plus />} onClick={handleAddField}>
										{t`Add Field`}
									</Button>
								)}
							</div>

							{/* System fields - always shown */}
							<div>
								<div className="px-4 py-2 text-xs font-medium text-kumo-subtle uppercase tracking-wider bg-kumo-tint/50 border-b">
									{t`System Fields`}
								</div>
								<div className="divide-y divide-kumo-line/50 border-b">
									{SYSTEM_FIELDS.map((field) => (
										<SystemFieldRow key={field.slug} field={field} />
									))}
								</div>
							</div>

							{/* Custom fields */}
							{fields.length === 0 ? (
								<div className="p-8 text-center text-kumo-subtle">
									<Database className="mx-auto h-12 w-12 mb-4 opacity-50" />
									<p className="font-medium">{t`No custom fields yet`}</p>
									<p className="text-sm">{t`Add fields to define the structure of your content`}</p>
									{!isFromCode && (
										<Button className="mt-4" icon={<Plus />} onClick={handleAddField}>
											{t`Add First Field`}
										</Button>
									)}
								</div>
							) : (
								<>
									<div className="px-4 py-2 text-xs font-medium text-kumo-subtle uppercase tracking-wider bg-kumo-tint/50 border-b">
										{t`Custom Fields`}
									</div>
									<DndContext
										sensors={sensors}
										collisionDetection={closestCenter}
										onDragEnd={handleDragEnd}
									>
										<SortableContext
											items={fields.map((f) => f.id)}
											strategy={verticalListSortingStrategy}
										>
											<div className="divide-y">
												{fields.map((field) => (
													<FieldRow
														key={field.id}
														field={field}
														isFromCode={isFromCode}
														onEdit={() => handleEditField(field)}
														onDelete={() => requestDeleteField(field)}
													/>
												))}
											</div>
										</SortableContext>
									</DndContext>
								</>
							)}
						</div>

						{collection && (
							<RelationsPanel
								collectionSlug={collection.slug}
								relations={relations}
								collections={allCollections}
								isLoading={relationsLoading}
								onCreateRelation={onCreateRelation}
								onUpdateRelation={onUpdateRelation}
								onDeleteRelation={onDeleteRelation}
								isDeletingRelation={isDeletingRelation}
								deleteRelationError={deleteRelationError}
							/>
						)}
					</div>
				)}
			</div>

			{/* Field editor dialog */}
			<FieldEditor
				open={fieldEditorOpen}
				onOpenChange={(nextOpen) => {
					setFieldEditorOpen(nextOpen);
					if (!nextOpen) setFieldSaveError(null);
				}}
				field={editingField}
				onSave={handleFieldSave}
				isSaving={fieldSaving}
				saveError={fieldSaveError}
				collectionSlug={collection?.slug}
				onCreateRelation={onCreateRelation}
			/>

			<ConfirmDialog
				{...deleteField.dialog}
				title={t`Delete Field?`}
				description={
					deleteFieldTarget
						? t`Are you sure you want to delete the "${deleteFieldTarget.label}" field?`
						: ""
				}
				confirmLabel={t`Delete`}
				pendingLabel={t`Deleting...`}
			>
				{targetRelation && (
					<div className="space-y-3">
						<Checkbox
							checked={deleteFieldRelation}
							onCheckedChange={(checked) => setDeleteFieldRelation(checked === true)}
							disabled={deleteField.dialog.isPending}
							label={t`Also delete the relationship this field uses`}
						/>
						{deleteFieldRelation && collection && (
							<div className="space-y-3 rounded-md border border-kumo-danger/50 bg-kumo-danger-tint p-3">
								<p className="text-sm font-medium">{t`This also removes:`}</p>
								<RelationImpact
									relations={[targetRelation]}
									excludeField={{
										collectionSlug: collection.slug,
										fieldSlug: deleteFieldTarget?.slug ?? "",
									}}
								/>
							</div>
						)}
					</div>
				)}
			</ConfirmDialog>
		</div>
	);
}

interface FieldRowProps {
	field: SchemaField;
	isFromCode?: boolean;
	onEdit: () => void;
	onDelete: () => void;
}

function FieldRow({ field, isFromCode, onEdit, onDelete }: FieldRowProps) {
	const { t } = useLingui();
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: field.id,
		disabled: isFromCode,
	});
	const style = { transform: CSS.Transform.toString(transform), transition };

	return (
		<div
			ref={setNodeRef}
			style={style}
			className={cn(
				"flex items-center px-4 py-3 hover:bg-kumo-tint/25",
				isDragging && "opacity-50",
			)}
		>
			{!isFromCode && (
				<button
					{...attributes}
					{...listeners}
					className="cursor-grab active:cursor-grabbing me-3"
					aria-label={t`Drag to reorder ${field.label}`}
				>
					<DotsSixVertical className="h-5 w-5 text-kumo-subtle" />
				</button>
			)}
			<div className="flex-1 min-w-0">
				<div className="flex items-center space-x-2">
					<span className="font-medium">{field.label}</span>
					<code dir="ltr" className="text-xs bg-kumo-tint px-1.5 py-0.5 rounded text-kumo-subtle">
						{field.slug}
					</code>
				</div>
				<div className="flex items-center space-x-2 mt-1">
					<span className={cn("text-xs text-kumo-subtle", !field.unsupportedType && "capitalize")}>
						{field.unsupportedType?.type ?? field.type}
					</span>
					{field.unsupportedType && <Badge variant="secondary">{t`Unsupported`}</Badge>}
					{field.required && <Badge variant="secondary">{t`Required`}</Badge>}
					{field.unique && <Badge variant="secondary">{t`Unique`}</Badge>}
					{field.searchable && <Badge variant="secondary">{t`Searchable`}</Badge>}
				</div>
			</div>
			{!isFromCode && (
				<div className="flex items-center space-x-1">
					<Button
						variant="ghost"
						shape="square"
						onClick={onEdit}
						disabled={Boolean(field.unsupportedType)}
						aria-label={t`Edit ${field.label} field`}
					>
						<Pencil className="h-4 w-4" />
					</Button>
					<Button
						variant="ghost"
						shape="square"
						onClick={onDelete}
						aria-label={t`Delete ${field.label} field`}
					>
						<Trash className="h-4 w-4 text-kumo-danger" />
					</Button>
				</div>
			)}
		</div>
	);
}

interface SystemFieldInfo {
	slug: string;
	label: MessageDescriptor;
	type: string;
	description: MessageDescriptor;
}

function SystemFieldRow({ field }: { field: SystemFieldInfo }) {
	const { t } = useLingui();
	return (
		<div className="flex items-center px-4 py-2 opacity-75">
			<div className="w-8" /> {/* Spacer for alignment with draggable fields */}
			<div className="flex-1 min-w-0">
				<div className="flex items-center space-x-2">
					<span className="font-medium text-sm">{t(field.label)}</span>
					<code dir="ltr" className="text-xs bg-kumo-tint px-1.5 py-0.5 rounded text-kumo-subtle">
						{field.slug}
					</code>
					<Badge variant="secondary">{t`System`}</Badge>
				</div>
				<p className="text-xs text-kumo-subtle mt-0.5">{t(field.description)}</p>
			</div>
		</div>
	);
}
