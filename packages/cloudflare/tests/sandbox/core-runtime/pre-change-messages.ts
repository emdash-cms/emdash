/**
 * The message each generated refusal reported before the operations declared
 * their input, keyed by the generated case label. `media/delete` refused a
 * non-string `invocationId` only after deleting route-cached media, and ignored
 * it otherwise; its entry is the message it reported then.
 */
export const PRE_CHANGE_MESSAGES: Record<
	string,
	{ message: string; code?: string; type?: "TypeError" }
> = {
	"kv/get: missing key": { message: "Missing required string parameter: key" },
	"kv/get: key 12345": { message: "Missing required string parameter: key" },
	"kv/set: missing key": { message: "Missing required string parameter: key" },
	"kv/set: key 12345": { message: "Missing required string parameter: key" },
	"kv/getVersioned: missing key": { message: "Missing required string parameter: key" },
	"kv/getVersioned: key 12345": { message: "Missing required string parameter: key" },
	"kv/compareAndSet: missing key": { message: "Missing required string parameter: key" },
	"kv/compareAndSet: key 12345": { message: "Missing required string parameter: key" },
	"kv/compareAndSet: missing expectedRevision": {
		message: "expectedRevision must be a string or null",
	},
	"kv/compareAndSet: expectedRevision 12345": {
		message: "expectedRevision must be a string or null",
	},
	"kv/compareAndDelete: missing key": { message: "Missing required string parameter: key" },
	"kv/compareAndDelete: key 12345": { message: "Missing required string parameter: key" },
	"kv/compareAndDelete: missing expectedRevision": {
		message: "Missing required string parameter: expectedRevision",
	},
	"kv/compareAndDelete: expectedRevision 12345": {
		message: "Missing required string parameter: expectedRevision",
	},
	"kv/delete: missing key": { message: "Missing required string parameter: key" },
	"kv/delete: key 12345": { message: "Missing required string parameter: key" },
	"kv/list: prefix 12345": { message: "Parameter prefix must be a string when provided" },
	"settings/get: missing key": { message: "Missing required string parameter: key" },
	"settings/get: key 12345": { message: "Missing required string parameter: key" },
	"settings/set: missing key": { message: "Missing required string parameter: key" },
	"settings/set: key 12345": { message: "Missing required string parameter: key" },
	"settings/getVersioned: missing key": { message: "Missing required string parameter: key" },
	"settings/getVersioned: key 12345": { message: "Missing required string parameter: key" },
	"settings/compareAndSet: missing key": { message: "Missing required string parameter: key" },
	"settings/compareAndSet: key 12345": { message: "Missing required string parameter: key" },
	"settings/compareAndSet: missing expectedRevision": {
		message: "expectedRevision must be a string or null",
	},
	"settings/compareAndSet: expectedRevision 12345": {
		message: "expectedRevision must be a string or null",
	},
	"settings/compareAndDelete: missing key": { message: "Missing required string parameter: key" },
	"settings/compareAndDelete: key 12345": { message: "Missing required string parameter: key" },
	"settings/compareAndDelete: missing expectedRevision": {
		message: "Missing required string parameter: expectedRevision",
	},
	"settings/compareAndDelete: expectedRevision 12345": {
		message: "Missing required string parameter: expectedRevision",
	},
	"settings/delete: missing key": { message: "Missing required string parameter: key" },
	"settings/delete: key 12345": { message: "Missing required string parameter: key" },
	"settings/list: prefix 12345": { message: "Parameter prefix must be a string when provided" },
	"storage/get: missing collection": { message: "Missing required string parameter: collection" },
	"storage/get: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/get: missing id": { message: "Missing required string parameter: id" },
	"storage/get: id 12345": { message: "Missing required string parameter: id" },
	"storage/getVersioned: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/getVersioned: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"storage/getVersioned: missing id": { message: "Missing required string parameter: id" },
	"storage/getVersioned: id 12345": { message: "Missing required string parameter: id" },
	"storage/compareAndSet: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/compareAndSet: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"storage/compareAndSet: missing id": { message: "Missing required string parameter: id" },
	"storage/compareAndSet: id 12345": { message: "Missing required string parameter: id" },
	"storage/compareAndSet: missing expectedRevision": {
		message: "expectedRevision must be a string or null",
	},
	"storage/compareAndSet: expectedRevision 12345": {
		message: "expectedRevision must be a string or null",
	},
	"storage/compareAndDelete: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/compareAndDelete: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"storage/compareAndDelete: missing id": { message: "Missing required string parameter: id" },
	"storage/compareAndDelete: id 12345": { message: "Missing required string parameter: id" },
	"storage/compareAndDelete: missing expectedRevision": {
		message: "Missing required string parameter: expectedRevision",
	},
	"storage/compareAndDelete: expectedRevision 12345": {
		message: "Missing required string parameter: expectedRevision",
	},
	"storage/updateIf: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/updateIf: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"storage/updateIf: missing id": { message: "Missing required string parameter: id" },
	"storage/updateIf: id 12345": { message: "Missing required string parameter: id" },
	"storage/put: missing collection": { message: "Missing required string parameter: collection" },
	"storage/put: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/put: missing id": { message: "Missing required string parameter: id" },
	"storage/put: id 12345": { message: "Missing required string parameter: id" },
	"storage/delete: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/delete: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/delete: missing id": { message: "Missing required string parameter: id" },
	"storage/delete: id 12345": { message: "Missing required string parameter: id" },
	"storage/query: missing collection": { message: "Missing required string parameter: collection" },
	"storage/query: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/query: where 12345": { message: "Parameter where must be an object when provided" },
	'storage/query: where "wrong"': { message: "Parameter where must be an object when provided" },
	"storage/query: orderBy 12345": {
		message: 'Parameter orderBy must be an object mapping field to "asc"|"desc"',
	},
	'storage/query: orderBy "wrong"': {
		message: 'Parameter orderBy must be an object mapping field to "asc"|"desc"',
	},
	"storage/count: missing collection": { message: "Missing required string parameter: collection" },
	"storage/count: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/count: where 12345": { message: "Parameter where must be an object when provided" },
	'storage/count: where "wrong"': { message: "Parameter where must be an object when provided" },
	"storage/getMany: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/getMany: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/getMany: missing ids": { message: "Parameter ids must be an array of strings" },
	'storage/getMany: ids "not-an-object"': { message: "Parameter ids must be an array of strings" },
	"storage/putMany: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/putMany: collection 12345": { message: "Missing required string parameter: collection" },
	"storage/putMany: missing items": {
		message: "Parameter items must be an array of { id: string, data } items",
	},
	'storage/putMany: items "not-an-object"': {
		message: "Parameter items must be an array of { id: string, data } items",
	},
	"storage/deleteMany: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"storage/deleteMany: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"storage/deleteMany: missing ids": { message: "Parameter ids must be an array of strings" },
	'storage/deleteMany: ids "not-an-object"': {
		message: "Parameter ids must be an array of strings",
	},
	"content/get: missing collection": { message: "Missing required string parameter: collection" },
	"content/get: collection 12345": { message: "Missing required string parameter: collection" },
	"content/get: missing id": { message: "Missing required string parameter: id" },
	"content/get: id 12345": { message: "Missing required string parameter: id" },
	"content/list: missing collection": { message: "Missing required string parameter: collection" },
	"content/list: collection 12345": { message: "Missing required string parameter: collection" },
	"content/list: where 12345": { message: "Parameter where must be an object when provided" },
	'content/list: where "wrong"': { message: "Parameter where must be an object when provided" },
	"content/list: cursor 12345": { message: "Parameter cursor must be a string when provided" },
	'content/list: orderBy "not-an-object"': {
		message: 'Parameter orderBy must be an object mapping field to "asc"|"desc"',
	},
	"content/list: orderBy.title 12345": {
		message: 'Parameter orderBy must be an object mapping field to "asc"|"desc"',
	},
	"content/list: where.status 12345": {
		message: "Parameter status must be a string when provided",
	},
	"content/list: where.locale 12345": {
		message: "Parameter locale must be a string when provided",
	},
	"content/translations: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/translations: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/translations: missing id": { message: "Missing required string parameter: id" },
	"content/translations: id 12345": { message: "Missing required string parameter: id" },
	"content/publicUrl: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/publicUrl: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/publicUrl: missing id": { message: "Missing required string parameter: id" },
	"content/publicUrl: id 12345": { message: "Missing required string parameter: id" },
	"content/listRevisions: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/listRevisions: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/listRevisions: missing id": { message: "Missing required string parameter: id" },
	"content/listRevisions: id 12345": { message: "Missing required string parameter: id" },
	'content/listRevisions: options "not-an-object"': {
		message: "Parameter options must be an object when provided",
	},
	"content/getRevision: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/getRevision: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/getRevision: missing id": { message: "Missing required string parameter: id" },
	"content/getRevision: id 12345": { message: "Missing required string parameter: id" },
	"content/getRevision: missing revisionId": {
		message: "Missing required string parameter: revisionId",
	},
	"content/getRevision: revisionId 12345": {
		message: "Missing required string parameter: revisionId",
	},
	"content/create: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/create: collection 12345": { message: "Missing required string parameter: collection" },
	"content/create: missing data": { message: "Missing required object parameter: data" },
	'content/create: data "not-an-object"': { message: "Missing required object parameter: data" },
	"content/create: options 12345": { message: "Parameter options must be an object when provided" },
	'content/create: options "wrong"': {
		message: "Parameter options must be an object when provided",
	},
	"content/create: options.locale 12345": {
		message: "Parameter locale must be a string when provided",
	},
	"content/create: options.translationOf 12345": {
		message: "Parameter translationOf must be a string when provided",
	},
	"content/create: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/update: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/update: collection 12345": { message: "Missing required string parameter: collection" },
	"content/update: missing id": { message: "Missing required string parameter: id" },
	"content/update: id 12345": { message: "Missing required string parameter: id" },
	"content/update: missing data": { message: "Missing required object parameter: data" },
	'content/update: data "not-an-object"': { message: "Missing required object parameter: data" },
	"content/delete: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/delete: collection 12345": { message: "Missing required string parameter: collection" },
	"content/delete: missing id": { message: "Missing required string parameter: id" },
	"content/delete: id 12345": { message: "Missing required string parameter: id" },
	"content/delete: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/getVersioned: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/getVersioned: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/getVersioned: missing id": { message: "Missing required string parameter: id" },
	"content/getVersioned: id 12345": { message: "Missing required string parameter: id" },
	"content/getVersioned: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/publish: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/publish: collection 12345": { message: "Missing required string parameter: collection" },
	"content/publish: missing id": { message: "Missing required string parameter: id" },
	"content/publish: id 12345": { message: "Missing required string parameter: id" },
	"content/publish: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/publish: missing revision": { message: "Missing required string parameter: revision" },
	"content/publish: revision 12345": { message: "Missing required string parameter: revision" },
	"content/unpublish: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/unpublish: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/unpublish: missing id": { message: "Missing required string parameter: id" },
	"content/unpublish: id 12345": { message: "Missing required string parameter: id" },
	"content/unpublish: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/unpublish: missing revision": { message: "Missing required string parameter: revision" },
	"content/unpublish: revision 12345": { message: "Missing required string parameter: revision" },
	"content/schedule: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/schedule: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/schedule: missing id": { message: "Missing required string parameter: id" },
	"content/schedule: id 12345": { message: "Missing required string parameter: id" },
	"content/schedule: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/schedule: missing scheduledAt": {
		message: "Missing required string parameter: scheduledAt",
	},
	"content/schedule: scheduledAt 12345": {
		message: "Missing required string parameter: scheduledAt",
	},
	"content/schedule: missing revision": { message: "Missing required string parameter: revision" },
	"content/schedule: revision 12345": { message: "Missing required string parameter: revision" },
	"content/unschedule: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/unschedule: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/unschedule: missing id": { message: "Missing required string parameter: id" },
	"content/unschedule: id 12345": { message: "Missing required string parameter: id" },
	"content/unschedule: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/unschedule: missing revision": {
		message: "Missing required string parameter: revision",
	},
	"content/unschedule: revision 12345": { message: "Missing required string parameter: revision" },
	"content/getTrashedVersioned: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/getTrashedVersioned: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"content/getTrashedVersioned: missing id": { message: "Missing required string parameter: id" },
	"content/getTrashedVersioned: id 12345": { message: "Missing required string parameter: id" },
	"content/getTrashedVersioned: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/restore: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"content/restore: collection 12345": { message: "Missing required string parameter: collection" },
	"content/restore: missing id": { message: "Missing required string parameter: id" },
	"content/restore: id 12345": { message: "Missing required string parameter: id" },
	"content/restore: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"content/restore: missing revision": { message: "Missing required string parameter: revision" },
	"content/restore: revision 12345": { message: "Missing required string parameter: revision" },
	"schema/getCollection: missing slug": { message: "Missing required string parameter: slug" },
	"schema/getCollection: slug 12345": { message: "Missing required string parameter: slug" },
	"comments/get: missing id": { message: "Missing required string parameter: id" },
	"comments/get: id 12345": { message: "Missing required string parameter: id" },
	"comments/list: status 12345": { message: "Parameter status must be a string when provided" },
	"comments/list: collection 12345": {
		message: "Parameter collection must be a string when provided",
	},
	"comments/list: contentId 12345": {
		message: "Parameter contentId must be a string when provided",
	},
	"comments/list: limit 12345": { message: "Parameter limit must be an integer between 1 and 100" },
	'comments/list: limit "wrong"': {
		message: "Parameter limit must be an integer between 1 and 100",
	},
	"comments/list: limit 0": { message: "Parameter limit must be an integer between 1 and 100" },
	"comments/list: limit 101": { message: "Parameter limit must be an integer between 1 and 100" },
	"comments/list: limit 1.5": { message: "Parameter limit must be an integer between 1 and 100" },
	"comments/list: cursor 12345": { message: "Parameter cursor must be a string when provided" },
	"comments/count: status 12345": { message: "Parameter status must be a string when provided" },
	'comments/count: status "wrong"': {
		message: "status must be one of: approved, pending, spam",
		code: "COMMENT_STATUS_INVALID",
	},
	"comments/count: collection 12345": {
		message: "Parameter collection must be a string when provided",
	},
	"comments/count: contentId 12345": {
		message: "Parameter contentId must be a string when provided",
	},
	"comments/setStatus: missing id": { message: "Missing required string parameter: id" },
	"comments/setStatus: id 12345": { message: "Missing required string parameter: id" },
	"comments/setStatus: missing status": {
		message: "status must be one of: approved, pending, spam",
		code: "COMMENT_STATUS_INVALID",
	},
	"comments/setStatus: status 12345": {
		message: "status must be one of: approved, pending, spam",
		code: "COMMENT_STATUS_INVALID",
	},
	"comments/setStatus: missing expectedStatus": {
		message: "expectedStatus must be one of: approved, pending, spam",
		code: "COMMENT_STATUS_INVALID",
	},
	"comments/setStatus: expectedStatus 12345": {
		message: "expectedStatus must be one of: approved, pending, spam",
		code: "COMMENT_STATUS_INVALID",
	},
	"taxonomy/list: locale 12345": { message: "Parameter locale must be a string when provided" },
	"taxonomy/terms: missing taxonomy": { message: "Missing required string parameter: taxonomy" },
	"taxonomy/terms: taxonomy 12345": { message: "Missing required string parameter: taxonomy" },
	"taxonomy/terms: locale 12345": { message: "Parameter locale must be a string when provided" },
	"taxonomy/entryTerms: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"taxonomy/entryTerms: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"taxonomy/entryTerms: missing entryId": { message: "Missing required string parameter: entryId" },
	"taxonomy/entryTerms: entryId 12345": { message: "Missing required string parameter: entryId" },
	"taxonomy/entryTerms: taxonomy 12345": {
		message: "Parameter taxonomy must be a string when provided",
	},
	"taxonomy/entryTerms: locale 12345": {
		message: "Parameter locale must be a string when provided",
	},
	"taxonomy/createTerm: missing taxonomy": {
		message: "Missing required string parameter: taxonomy",
	},
	"taxonomy/createTerm: taxonomy 12345": { message: "Missing required string parameter: taxonomy" },
	"taxonomy/createTerm: missing input": { message: "Missing required object parameter: input" },
	'taxonomy/createTerm: input "not-an-object"': {
		message: "Missing required object parameter: input",
	},
	"taxonomy/createTerm: input.label 12345": { message: "Missing required string parameter: label" },
	"taxonomy/addEntryTerms: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"taxonomy/addEntryTerms: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"taxonomy/addEntryTerms: missing entryId": {
		message: "Missing required string parameter: entryId",
	},
	"taxonomy/addEntryTerms: entryId 12345": {
		message: "Missing required string parameter: entryId",
	},
	"taxonomy/addEntryTerms: missing taxonomy": {
		message: "Missing required string parameter: taxonomy",
	},
	"taxonomy/addEntryTerms: taxonomy 12345": {
		message: "Missing required string parameter: taxonomy",
	},
	"taxonomy/addEntryTerms: missing termIds": {
		message: "Parameter termIds must be an array of strings",
	},
	'taxonomy/addEntryTerms: termIds "not-an-object"': {
		message: "Parameter termIds must be an array of strings",
	},
	"taxonomy/removeEntryTerms: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"taxonomy/removeEntryTerms: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"taxonomy/removeEntryTerms: missing entryId": {
		message: "Missing required string parameter: entryId",
	},
	"taxonomy/removeEntryTerms: entryId 12345": {
		message: "Missing required string parameter: entryId",
	},
	"taxonomy/removeEntryTerms: missing taxonomy": {
		message: "Missing required string parameter: taxonomy",
	},
	"taxonomy/removeEntryTerms: taxonomy 12345": {
		message: "Missing required string parameter: taxonomy",
	},
	"taxonomy/removeEntryTerms: missing termIds": {
		message: "Parameter termIds must be an array of strings",
	},
	'taxonomy/removeEntryTerms: termIds "not-an-object"': {
		message: "Parameter termIds must be an array of strings",
	},
	"bylines/get: missing id": { message: "Missing required string parameter: id" },
	"bylines/get: id 12345": { message: "Missing required string parameter: id" },
	"bylines/list: locale 12345": { message: "Parameter locale must be a string when provided" },
	'bylines/list: limit "12"': { message: "Parameter limit must be an integer between 1 and 100" },
	"bylines/list: limit 0": { message: "Parameter limit must be an integer between 1 and 100" },
	"bylines/list: limit 101": { message: "Parameter limit must be an integer between 1 and 100" },
	"bylines/list: limit 1.5": { message: "Parameter limit must be an integer between 1 and 100" },
	"bylines/list: cursor 12345": { message: "Parameter cursor must be a string when provided" },
	"bylines/entriesBylines: missing collection": {
		message: "Missing required string parameter: collection",
	},
	"bylines/entriesBylines: collection 12345": {
		message: "Missing required string parameter: collection",
	},
	"bylines/entriesBylines: missing entryIds": { message: "entryIds must be an array of strings" },
	'bylines/entriesBylines: entryIds "not-an-object"': {
		message: "entryIds must be an array of strings",
	},
	'redirect/list: limit "12"': { message: "Invalid redirect list options" },
	"redirect/list: cursor 12345": { message: "Invalid redirect list options" },
	"redirect/list: search 12345": { message: "Invalid redirect list options" },
	"redirect/list: group 12345": { message: "Invalid redirect list options" },
	"redirect/list: enabled 12345": { message: "Invalid redirect list options" },
	'redirect/list: enabled "wrong"': { message: "Invalid redirect list options" },
	"redirect/list: auto 12345": { message: "Invalid redirect list options" },
	'redirect/list: auto "wrong"': { message: "Invalid redirect list options" },
	"redirect/get: missing id": { message: "Missing required string parameter: id" },
	"redirect/get: id 12345": { message: "Missing required string parameter: id" },
	"redirect/create: missing input": { message: "Invalid redirect create input" },
	'redirect/create: input "not-an-object"': { message: "Invalid redirect create input" },
	"redirect/create: input.source 12345": { message: "Invalid redirect create input" },
	"redirect/create: input.destination 12345": { message: "Invalid redirect create input" },
	"redirect/update: missing id": { message: "Missing required string parameter: id" },
	"redirect/update: id 12345": { message: "Missing required string parameter: id" },
	"redirect/update: missing input": { message: "Invalid redirect update input" },
	'redirect/update: input "not-an-object"': { message: "Invalid redirect update input" },
	"redirect/update: input.destination 12345": { message: "Invalid redirect update input" },
	"redirect/update: input._rev 12345": { message: "Invalid redirect update input" },
	"redirect/delete: missing id": { message: "Missing required string parameter: id" },
	"redirect/delete: id 12345": { message: "Missing required string parameter: id" },
	"redirect/delete: missing revision": { message: "Missing required string parameter: revision" },
	"redirect/delete: revision 12345": { message: "Missing required string parameter: revision" },
	"media/get: missing id": { message: "Missing required string parameter: id" },
	"media/get: id 12345": { message: "Missing required string parameter: id" },
	"media/list: cursor 12345": { message: "Parameter cursor must be a string when provided" },
	"media/list: mimeType 12345": { message: "Parameter mimeType must be a string when provided" },
	'media/readBytes: maxBytes "wrong"': {
		message: "media/readBytes: maxBytes must be a number",
		type: "TypeError",
	},
	"media/readBytes: missing id": { message: "Missing required string parameter: id" },
	"media/readBytes: id 12345": { message: "Missing required string parameter: id" },
	"media/updateMetadata: missing id": { message: "Missing required string parameter: id" },
	"media/updateMetadata: id 12345": { message: "Missing required string parameter: id" },
	"media/updateMetadata: missing patch": {
		message: "media.updateMetadata patch must be an object",
		type: "TypeError",
	},
	'media/updateMetadata: patch "not-an-object"': {
		message: "media.updateMetadata patch must be an object",
		type: "TypeError",
	},
	"media/updateMetadata: patch.alt 12345": {
		message: "media.updateMetadata alt must be a string or null",
		type: "TypeError",
	},
	"media/upload: missing filename": { message: "Missing required string parameter: filename" },
	"media/upload: filename 12345": { message: "Missing required string parameter: filename" },
	"media/upload: missing contentType": {
		message: "Missing required string parameter: contentType",
	},
	"media/upload: contentType 12345": { message: "Missing required string parameter: contentType" },
	"media/upload: missing bytes": {
		message: "media/upload: bytes must be a base64-encoded string or an array of bytes",
	},
	'media/upload: bytes "not-an-object"': {
		message: "media/upload: bytes must be a base64-encoded string or an array of bytes",
	},
	"media/delete: missing id": { message: "Missing required string parameter: id" },
	"media/delete: id 12345": { message: "Missing required string parameter: id" },
	"media/delete: invocationId 12345": {
		message: "Parameter invocationId must be a string when provided",
	},
	"http/fetch: missing url": { message: "Missing required string parameter: url" },
	"http/fetch: url 12345": { message: "Missing required string parameter: url" },
	"email/send: missing message": {
		message:
			"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
	},
	'email/send: message "not-an-object"': {
		message:
			"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
	},
	"email/send: message.to 12345": {
		message:
			"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
	},
	"email/send: message.subject 12345": {
		message:
			"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
	},
	"email/send: message.text 12345": {
		message:
			"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
	},
	"users/get: missing id": { message: "Missing required string parameter: id" },
	"users/get: id 12345": { message: "Missing required string parameter: id" },
	"users/getByEmail: missing email": { message: "Missing required string parameter: email" },
	"users/getByEmail: email 12345": { message: "Missing required string parameter: email" },
	"cron/schedule: missing name": { message: "Missing required string parameter: name" },
	"cron/schedule: name 12345": { message: "Missing required string parameter: name" },
	"cron/schedule: missing schedule": { message: "Missing required string parameter: schedule" },
	"cron/schedule: schedule 12345": { message: "Missing required string parameter: schedule" },
	'cron/schedule: data "not-an-object"': {
		message: "Parameter data must be an object when provided",
	},
	"cron/cancel: missing name": { message: "Missing required string parameter: name" },
	"cron/cancel: name 12345": { message: "Missing required string parameter: name" },
	"log: missing level": { message: "Parameter level must be one of: debug, info, warn, error" },
	"log: level 12345": { message: "Parameter level must be one of: debug, info, warn, error" },
	"log: missing msg": { message: "Missing required string parameter: msg" },
	"log: msg 12345": { message: "Missing required string parameter: msg" },
};
