---
title: A clearer schema builder for content types and block types
type: feature-plan
status: proposed
authors:
  - Noah Pham (@khoinguyenpham04)
discussion: null
initiative: null
created: 2026-12-11
---

# A clearer schema builder for content types and block types

## Problem and user case

Admins define a site's content in the admin's schema builder: content types, their fields, the references between them, and the block types that blocks fields offer. A design review of the builder found these problems:

- **Settings come before fields.** A content type's page puts a Settings card before its Fields card. At 200% zoom or on a phone, the first field starts below the whole settings column. **New Content Type** shows the same Settings card on a page that's two-thirds empty, with no fields and no title field. A type's title field can be set through the API, the MCP server or a seed, but not in the admin.
- **The builder shows storage terms.** Rows show relation slugs such as `topics_posts topics → posts`, raw type names such as `PortableText`, feature flags such as `drafts revisions seo`, free-text Phosphor icon names, and full sha256 fingerprints.
- **The field dialog is a flat form.** It shows 17 equal type cards, then Required, Unique, Searchable and Indexed as a row of switches with no explanation. It has no input for a default value, a Long Text field's height or the type's title field, though the API supports all three.
- **Field reorder looks broken.** After a drop, the row snaps back to its old place until the save returns. A failed save leaves the old order with no message.
- **References are relation-first.** Adding a Reference field asks for a relationship before anything else: an existing one, or a new one made in a second dialog. The type page repeats each relation in a Relations card with its slug. In the entry editor, references are added through a modal and reordered with up and down buttons.
- **Block types are a footnote.** They're a table at the bottom of Content Types, with no way to create or edit one, though the [block type editor plan](./block-type-editor.md) is accepted. In a blocks field's settings, each block type is a tall card, there's no way to offer every type at once, and a site with no block types gets "Create a block type before adding a blocks field." with nowhere to do that.

## Proposed behavior

The builder keeps its routes for content types and adds routes for block types. Every screen uses the admin's existing components: the shared data table, settings cards, dialogs and toasts.

### The content types list

The table keeps its drag handles, Source column, row menu and delete confirmation. Each row's Name cell shows the type's sidebar icon, its label, and a second line with its sidebar group and description, cut to two lines. The Features column, the **Relations** button in the header and the Block types section go away; block types move to their own page.

When there are more than 12 content types, a search field filters the rows by label, slug, group and description. Dragging is off while the list is filtered. When nothing matches, the table reads "No content types match “{query}”."

### New content type

**New Content Type** opens a dialog over the list. `/content-types/new` opens the same dialog, and closing it goes back to `/content-types`. At that address the breadcrumb trail stays "Content Types › New content type", behind the dialog. The dialog has:

- **Name**, which has focus when the dialog opens.
- A line under Name with the slug generated from it and **Edit**, which shows the slug input. The slug follows the name until it's edited.
- **One entry is called**, filled from Name ("Events" gives "Event") when Name is one or two words, until it's edited.
- **Icon**, a picker of Phosphor icons with search. It also accepts any other icon name typed in kebab case, as today's icon input does.
- A preview of the type's row in the admin sidebar.

**Create Content Type** sends three requests, one after the other:

1. `POST /_emdash/api/schema/collections` with the slug, label, singular label, icon and the same default features as today's form, Drafts and Revisions.
2. `POST /_emdash/api/schema/collections/{slug}/fields` with a required, searchable Short Text field, `title`, labeled "Title" in the admin's language.
3. `PUT /_emdash/api/schema/collections/{slug}` with `titleField: "title"`.

The admin then opens the new type's page. The description, URL pattern and other settings are set there.

### Content type page

The page header shows the type's icon and label. Under it are two tabs, **Fields** and **Settings**. The header's action follows the tab: **Add Field** on Fields, and **Save** on Settings. While Settings has unsaved changes, its tab reads "Settings (unsaved)".

When the type has fields and admin lists would fall back to each entry's slug, a notice above the tabs reads "No title field, so lists show each entry's slug." with a button that sets the first Short Text field as the title field.

#### Fields

The fields are one table with the columns used by the admin's other lists:

- a drag handle;
- **Name**: the field type's icon, the label, and a line of notes such as "Entry title · Required · Links to Posts";
- **Type**, such as "Short Text";
- **Slug**, in code style;
- a "⋯" menu with **Edit**, **Use as title** (for Short Text and Slug fields that aren't the title field), **Move up**, **Move down**, **Move to top**, **Move to bottom** and **Delete**.

Clicking a field's name opens the field dialog. On narrow screens, Type and Slug move under the name.

The six built-in fields (`id`, `slug`, `status`, `created_at`, `updated_at` and `published_at`) fold into one row at the end, "6 built-in fields", which expands to list them with a description each.

**Reorder.** The handle moves a field by pointer, touch or keyboard, and screen readers hear each move. The table shows the new order at once and sends the existing reorder request. If the request fails, the table goes back to the previous order and an error toast reads "Couldn’t save the new order" with the server's message.

#### Linked from

When another content type has a Reference field to this type and this type has no field for the same relation, a second table, **Linked from**, lists it. References from a type to itself aren't listed. Each row shows the other type's icon and label as a link to its page, "Through {field label}", and **Show here**. **Show here** adds a Reference field to this type, bound to the other side of that relation, labeled with the relation's label for this side and with a slug that's unique among this type's fields.

#### Settings

Settings is one column of the admin's settings cards, with the save button in the page header:

1. **Names**: Name, One entry is called, Description.
2. **Entries**: **Title field** and **Date in lists** (the default, Published, Created, Updated, or any Date & Time field). Title field offers "Automatic" and every Short Text or Slug field; a Long Text field that's already the title field stays in the list. Its help reads "Names entries in lists and search results, fills new entries' slugs, and is the SEO title when an entry has none."
3. **URLs**: Routable and URL pattern, with an example path built from the pattern as its description.
4. **Sidebar**: a preview of the type's sidebar row, inside its folder when it has a group, then **Icon** (the picker from the New content type dialog), **Group** (a combobox of the groups other types use, which accepts a new name; "Types in one group share a folder"), **Hide from navigation** and **Quick action on the dashboard**.
5. **Features**: Drafts, Revisions, Preview, Search, SEO and Edit locking, as switches.
6. **Comments**: Enable comments, Moderation, Close comments after (days), and Auto-approve authenticated users.
7. **Developer**: the slug, the database table (`ec_{slug}`), the REST path (`/_emdash/api/content/{slug}`) and where the type is defined, each with a copy button; the relations the type takes part in, by slug and the other type's label, with **Manage**, which opens the Relations page; and a copyable snippet that loads the type's entries with `getEmDashCollection` and `getEmDashEntry`.

Save sends one `PUT /_emdash/api/schema/collections/{slug}` with the same keys as today, plus `titleField` when it changed (`null` for Automatic).

### Field dialog

The dialog has two steps and keeps one size between them.

**Choose a type.** A search field, focused when the dialog opens, filters a list of types grouped as Text (Short Text, Long Text, Rich Text, URL, Slug), Numbers (Number, Integer), Choices (Boolean, Select, Multi Select), Date (Date & Time), Media (Image, File), Links (Reference) and Structure (Repeater, Blocks, JSON). Each type shows its icon and a one-line description. A field type has one icon wherever it appears: here, in the field table and in the dialog's header. The arrow keys move between types and Enter picks one; Enter in the search field picks the first match.

**Configure the field.** The chosen type sits at the top as **Editors see**: the type's name, **Change** (on new fields), and a still preview of the input as it renders in the entry editor. The preview follows the label, the required marker, a Long Text field's height, a select's options and the default value. Under it:

- Settings specific to a type: the Reference settings (below), a Select's options, a Blocks field's allowed block types and item limits, a Repeater's sub-fields, an Image or File field's allowed file types, and an Image field's dark mode variant. If the [Portable Text image dark variant plan](./portable-text-image-dark-variant.md) lands, Rich Text fields get its switch here too, and the [repeater image dark variant plan](./repeater-image-dark-variant.md) puts its switch in a repeater's image sub-field settings.
- **Label**, with the slug on a line under it. On a new field, **Edit** shows the slug input. On a saved field, the slug is read-only with "Can't change after the field is added."
- **Required**, with one line of help, for every type except Blocks, which the server refuses to make required. On a saved content type field it's disabled with the same note, because the server refuses to change it.
- **Height** for Long Text content type fields, from 2 to 40 rows, stored as `options.rows`. Its placeholder is the entry editor's height when the option is unset.
- **Default value** for Short Text, Long Text, URL, Slug, Number, Integer, Boolean (an "On by default" switch) and Select (a select of its options, with "No default").
- Three sections that fold away:
  - **Validation**: minimum and maximum characters for Short Text, Long Text and Slug, a pattern for Short Text, and minimum and maximum values for Number and Integer. While closed, it shows a summary such as "Up to 30 characters" or "No limits".
  - **Search and filters**: Searchable and Indexed, each with one line of help ("Needed to sort or filter by this field"), for the types that support each, as today. While closed, it shows which are on. Not shown for block type fields, or for Blocks fields until the [searchable blocks fields plan](./searchable-blocks-fields.md) lands; its Searchable switch and note then go here.
  - **Developer**: the slug, the stored type, and for a Reference field its relation. While closed, it shows the slug.

Unique isn't offered on new fields. A field that already has it shows it, read-only, under Validation.

Saving sends the existing create or update request. `validation` is rebuilt for the field's type, and keys the dialog doesn't edit, such as extra keys on a repeater's sub-fields, are kept. `options` is sent only for the types whose options the dialog edits (Long Text and Image, and Rich Text once its dark variant exists), merged over the field's existing options so other keys stay. Turning off "On by default" saves `false`.

**Default values on saved content type fields.** The field update request can set or change a default but can't remove one: a `null` default is stored as a default of `null`. So once a content type field is saved with a default, the dialog lets the admin change it but not empty it. An empty input shows "A saved default can be changed but not removed." and Save stays disabled, and a Select field doesn't offer "No default". Block type fields don't have this limit, because a block type save sends every field whole.

The dialog that block types use offers the 13 types a block field supports and leaves out Search and filters, as the block type editor plan specifies. Its Required switch stays enabled on saved fields: making a field required is a breaking change and making it optional a compatible one, under that plan's rules. A changed default value is a compatible change.

### Reference fields

A Reference field's settings are:

- **Links to**: the content type the field links to.
- **How many**: "One {Post}" or "Several {Posts}", using the target type's labels.
- **Show on {Target} too**, on new fields that link to another type, with **Field name on {Target}**, which defaults to this type's label.
- A sentence that states the result: "Each Topic links to several Posts. Posts list the Topics that link to them." or "Posts don't show the link."

On a saved field, Links to and How many are read-only, because they belong to the field's relation. A saved Reference field that isn't bound to a relation, from before relations existed, keeps today's note: "Saving a collection here turns this field into an entry picker. Its stored entry IDs move to the relationship, and the field can no longer be searched or filtered on."

A new field sends `validation: { targetCollection, multiple }`, and the server creates the field and its relation in one transaction, as it does today. With **Show on {Target} too** on, the admin then adds a Reference field to the target type, bound to the other side of the new relation, with a slug that's unique among the target's fields.

The relation's slug appears only in the field's Developer section. There, a new Reference field can also use an existing relation instead of creating one. The Relations card leaves the content type page. The Relations page stays at `/content-types/relations`, reached from the Developer card.

### Picking references in the entry editor

A Reference field lists its entries as rows with a drag handle (when the field holds several, there's more than one, and the field isn't the reverse side of its relation, whose links have no order), the entry's title and slug, **Open** in a new tab, and **Remove**.

Under the rows, a search field ("Search {Posts}…") finds entries to add. It shows when the field holds several entries, or holds one and is empty. A single field that has an entry shows **Replace** instead, which opens the existing picker modal. The search:

- sends `GET /_emdash/api/content/{collection}` with the query and a limit of 50, 200 ms after typing stops. It sends no locale, as the picker modal doesn't, so an entry with no translation in the editor's locale can still be found;
- shows up to 8 results, one per translation group, in the editor's locale when that translation exists;
- labels each result with its status, includes drafts, and marks entries the field already links to as "Linked";
- ends with **Browse all {Posts}…**, which opens the existing picker modal.

The up and down arrow keys move through the results, Enter adds the highlighted entry, and Escape closes the list. In a field that holds several, adding an entry clears the search and keeps the list open for the next one. Enter never submits the entry form. Picked entries save as they do today: with the entry, or at once in a collaborative editing room.

### Block types page

**Block Types** gets its own page at `/block-types`, with an entry after **Content Types** in the admin-only part of the navigation and in the command palette. Its icon is a cube, the editor's default block type icon. The page header reads "Block Types", "Reusable sections for blocks fields.", with **New Block Type**. The breadcrumb trail on a block type's page is "Block Types › {block type}", and on a new one "Block Types › New block type".

The table lists block types by label:

- **Name**: the type's icon, its label as a link to its page, a "v{n}" badge past version 1, a "From seed" badge for block types a seed created, and the description cut to two lines;
- **Category**;
- **Offered in**: "Not offered yet", one or two blocks fields as "Pages › Layout", or "3 fields", with the full list on hover and keyboard focus;
- a "⋯" menu with **Edit**.

Offered in comes from the manifest the admin already loads, so the page adds no request. With no block types, the page reads "No block types yet", "Make one, then allow it in a blocks field." with **New Block Type**.

### Block type page

`/block-types/new` and `/block-types/{slug}` open a block type's page. It keeps the save, version and activation behavior of the [block type editor plan](./block-type-editor.md), in the content type page's layout:

- The header shows the label, a "v{n}" badge past version 1, **Add Field** on the Fields tab, and **Save** (**Create Block Type** on a new block type).
- **Fields** is the same table and field dialog as a content type's, without built-in fields. Adding, editing, removing and reordering fields changes the page's draft; nothing is sent until Save. The field dialog refuses a slug the block type already uses. When the editor will put some fields in the block's settings row, a note says "In the editor, switches, choices, numbers, dates, files and links go in the block's settings row."
- **Settings** has four cards:
  1. **Block picker**: a preview of the block's option in the editor's block picker, then Name, Slug (on a new block type only, "Can't change after the first save"), Description, Icon (the picker) and **Category**, a combobox of the categories other block types use, which accepts a new one ("Groups block types in the picker").
  2. **Offered in**: each blocks field that offers the type, with its content type's icon and a link, and a "⋯" menu with **Open {content type}** and **Stop offering here**. With more than one field, the card header has **Stop offering everywhere**. With none, it reads "Not offered in any blocks field yet."
  3. **Versions**: every version, newest first, with its number, an "Active" badge, its creation date and what changed from the version before it ("Added Button link", "Removed Subheading", "Changed Title"; "First version"; "No field changes"). Each version opens to show its fields, read-only, and inactive versions have **Activate**.
  4. **Developer**: the slug, the stored form (`"_type": "{slug}"`), the REST path and the active version's fingerprint, shortened with the full value on hover and focus, each with a copy button; and whether the type is defined by a seed or in the dashboard. Seed-defined types repeat the block type editor plan's note about applying the seed again.

A new block type opens on Settings, and **Create Block Type** is enabled once it has a name and a valid slug. The form refuses `new` as a slug, since `/block-types/new` is the new block type page. A block type slugged `new` through the API or a seed has no page in the admin and is managed through the API.

**Stop offering.** Both actions confirm first: "Stop offering Hero? Existing Hero blocks stay and can be edited. Editors can't add new ones in this field." For each blocks field, one at a time, the admin loads the field's current `validation` with `GET /_emdash/api/schema/collections/{collection}?includeFields=true`, then sends `PUT /_emdash/api/schema/collections/{collection}/fields/{field}` with that whole `validation`, without the type in `allowedTypes`. The server moves the type to the field's `retiredTypes`, so existing blocks keep rendering and stay editable.

### Allowed block types in a blocks field

A blocks field's settings list block types as one checklist:

- a header with "{n} of {total} offered", **Select all** and **Select none**;
- a search field, when there are more than 8 block types;
- one row per type with a drag handle, a checkbox, its icon and label, a "Retired" badge when the field has retired it, and its category.

Offered types come first in their saved order, followed by the rest by label. Dragging changes the saved order. The editor's block picker groups block types by category and keeps this order within each category. Dragging is off while the list is filtered. Checking a type doesn't change a row's height. **Select all** leaves out retired types. A retired type can be checked again, which offers it again: the server removes it from `retiredTypes` when it's back in `allowedTypes`.

**Create a block type** opens `/block-types/new` in a new tab. When the admin comes back, the list reloads and new block types appear at the end. With no block types, the section reads "No block types yet." with the same link.

Saving sends `validation.allowedTypes` in the list's order with the item limits. The server keeps owning `retiredTypes`.

### Small screens, long names and right-to-left

- Tables move secondary columns under the name when the table is narrow, as the admin's other lists do. At 320px wide every row keeps its "⋯" menu on screen.
- Settings rows put the control under its label on narrow screens. The sidebar and block picker previews shrink with the card.
- Labels keep their own text direction, so a Latin label in an Arabic admin keeps its word order. Slugs, table names, paths and code stay left to right.
- Long labels wrap in tables and cut off with the full text on hover in previews.

## Goals

- Put a content type's fields first and its settings one tab away.
- Create a content type with a title field from one short dialog.
- Set a field's default value, a Long Text field's height and the type's title field from the admin.
- Describe fields, references and block types by label, with slugs, relations and fingerprints in Developer sections.
- Make field reorder show its result at once and report a failure.
- Create a two-way reference from one field dialog, and pick references by searching inline.
- Give block types their own page and editor, and let an admin see and change where each one is offered.
- Support phone widths, right-to-left languages, screen readers and keyboard users.

## Non-goals

- Changes to the server, the MCP server, stored data, configuration or site rendering. Every screen uses existing routes and request fields.
- A date field without a time. It needs a new `date` field type, which has to ship over two releases because older runtimes refuse to save entries in a collection with a field type they don't know.
- An input for field help text. The [content field help text plan](https://github.com/emdash-cms/emdash/pull/4384) leaves editing it in the schema builder out too.
- Deleting a block type. The API has no delete operation for block types.
- A library of starter block types, and import and export of block types.
- Creating a two-way reference in one request. The admin sends two, and **Linked from** recovers from a failure between them.
- Enforcing `unique`. The server stores the flag but doesn't enforce it, which needs its own fix.
- Removing a saved content type field's default value, which needs the field update request to accept a removal.
- Changes to the Relations page, which stays as it is.
- The shared data table's header height. It affects every admin table, so it's its own change.

## Interfaces and compatibility

None. No server route, request body, stored data, configuration or permission changes. The admin's API client already has a function for every request the screens send. Anonymous page renders don't change, so the logged-out query count doesn't change.

**Routes.** The admin adds `/block-types`, `/block-types/new` and `/block-types/{slug}`. `/content-types/new` keeps working and opens the dialog over the list.

**Requests.** All are on logged-in admin routes:

- **New content type**: three requests in a row (create the collection, add the title field, set `titleField`).
- **Show on {Target} too** and **Show here**: one field create each.
- **Stop offering**: per blocks field, one collection read and one field update.
- **Picking references**: one content list request per search.

The Block Types page reads usage from the manifest the admin already loads, so it sends only the block type list request.

**Breadcrumbs.** The [breadcrumbs plan](./admin-breadcrumbs.md) gains rows for the block type pages, amended in this pull request.

**Permissions.** The screens use today's permissions. Viewing needs `schema:read` and changes need `schema:manage`, as the routes already check. The Block Types entry sits in the admin-only part of the navigation, next to Content Types. The [customizable admin sidebars](./customizable-admin-sidebars.md) rules apply to it: on a site with a saved navigation order, it appears after the saved entries in its group.

**Removed controls.**

- The Content Types list loses its Features column, **Relations** button and Block types section.
- The content type page loses its Relations card and its System fields and Custom fields headings.
- The field dialog loses its Unique switch on new fields.
- The reference field in the entry editor loses **Add reference**, the "No references selected." text and its up and down buttons.

**Translations.** New strings come from the dialogs, tabs, settings cards, previews, Developer cards and drag announcements. Strings for the removed controls become unused in the catalogs.

**Tests.** The content types browser tests, the admin component tests for the content type editor, field dialog, content types list and reference field, and the breadcrumb and navigation tests target controls this plan changes, and move to the new ones.

## Errors and edge cases

- **New content type, partial failure.** If the collection request fails, the dialog stays open with the error, shown under the slug for `COLLECTION_EXISTS` and `RESERVED_SLUG`. If the title field or `titleField` request fails, the type still opens, and an error toast says the Title field wasn't added, with the server's message.
- **Reverse field fails.** If the field on the target type fails after the first field saved, the first field stays and an error toast reads "{Label} wasn’t added to {Target}", "Open {Target} and choose Show here under Linked from to try again."
- **Show here fails.** An error toast shows the server's message, and the row stays.
- **Reorder fails.** The table goes back to the previous order with an error toast.
- **Unknown field types.** A field whose type this release doesn't know shows a warning icon and its raw type name. It can be deleted but not opened. A block type whose active version has one opens read-only, as the block type editor plan specifies.
- **Block type changed elsewhere.** A save or activation refused with `CONFLICT` keeps the draft and offers to reload. A background reload of the block type never replaces unsaved edits.
- **Breaking block type change.** The confirmation lists each change by the field's label, in the admin's language, and confirming creates an inactive version as the block type editor plan specifies. The page then names that version and points to its **Activate** button.
- **Activation fails.** The confirmation stays open with the server's error.
- **Stop offering partly fails.** Updates stop at the first failure, the confirmation shows the error, and the Offered in card reloads to show the fields that still offer the type.
- **Allowed types without a block type.** The server refuses to save a blocks field whose `allowedTypes` or `retiredTypes` names a slug with no block type, with `BLOCK_TYPE_NOT_FOUND`. The field dialog shows that error with the slug.
- **Without `schema:manage`.** A user who can read schema sees the screens, and a save shows the server's 403 as an error toast.
- **Many items.** Content Types searches past 12 types and the allowed block types checklist past 8. Offered in shows "3 fields" past two.

## Verification

Admin component tests:

- **New content type**: creating sends the collection, title field and `titleField` requests in order and opens the new type. A failed title field shows the toast and still opens the type.
- **Reorder**: a drop reorders the table at once. A failed reorder puts the previous order back with a toast.
- **Linked from**: **Show here** adds a field bound to the other side of the relation, with a unique slug.
- **Settings**: Save sends `titleField` only when it changed, and `null` for Automatic.
- **Field dialog**: Height saves `options.rows` merged into the existing options. A saved content type field's default can be changed but not emptied, and turning off "On by default" saves `false`. A field that's unique shows Unique read-only. The type search picks the first match on Enter.
- **Reference fields**: **Show on {Target} too** sends the second field to the target with a slug unique among its fields. A failure keeps the first field and shows the toast.
- **Reference search**: rows on the reverse side of a relation have no drag handle. The request sends no locale, and an entry with no translation in the editor's locale is found. Enter adds a result and keeps the list open in a field that holds several. Linked entries are marked, and Enter never submits the form.
- **Block types**: **Stop offering** reads each field's current `validation`, sends one field update per field with the type left out of `allowedTypes`, and stops at a failure. The breaking-change, conflict, activation and unknown-type cases of the block type editor plan pass on the new page.
- **Allowed block types**: the saved `allowedTypes` follows the list's order. **Select all** leaves out retired types, and checking a retired type puts it back in `allowedTypes`. A `BLOCK_TYPE_NOT_FOUND` refusal shows its slug.

Browser test: create a content type, add a Reference field with **Show on {Target} too**, and check both types' field tables. Create a block type, offer it in a blocks field, add a block to an entry, then stop offering it and check that the block stays editable and can't be added again.

Manual: every screen on desktop and at 375px wide, in English and Arabic, light and dark.

## Changes to the block type editor plan

This plan amends the accepted [block type editor plan](./block-type-editor.md), and that plan's text is updated in this pull request:

- Block types move from a section of Content Types to their own page and navigation entry, with **New Block Type** there. The blocks field settings change as [Allowed block types in a blocks field](#allowed-block-types-in-a-blocks-field) describes, which that plan had left out of scope.
- A block type's page is `/block-types/{slug}`, and a new one's is `/block-types/new`. The form refuses `new` as a slug, the form-only check that plan recommended, and its Open questions section is removed.
- The page has Fields and Settings tabs. Label is called Name. The icon is chosen from a picker instead of typed, and the category from a combobox of existing categories. The page previews the block's option in the block picker instead of only its icon. A new block type's save button reads **Create Block Type**.
- The Versions section lists versions newest first and shows what changed in each version instead of its number of fields.
- Block fields get a default value input. A changed default is a compatible change, so it saves into the active version.
- The page adds the Offered in card and **Stop offering**, which use the collection read and field update routes.

Its save, breaking-change, activation, conflict, unknown-type, seed and unsaved-changes behavior stays as written.
