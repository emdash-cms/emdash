import { z } from "zod";

export const readOnlyBody = z
	.object({
		message: z.string().nullish().meta({
			description:
				"Shown to signed-in users while the mode is on. Trimmed, with line breaks stored as `\\n`; empty or null means no message. At most 500 UTF-16 code units, with no control characters other than line breaks and no bidirectional formatting characters.",
		}),
	})
	.meta({ id: "ReadOnlyBody" });

export const readOnlyActiveEditorSchema = z
	.object({
		collection: z.string(),
		entryId: z.string(),
		locale: z.string(),
		title: z.string().nullable(),
		userId: z.string(),
		userName: z.string().meta({ description: "The user's name, or their email address" }),
		acquiredAt: z.string(),
	})
	.meta({ id: "ReadOnlyActiveEditor" });

export const readOnlyStatusSchema = z
	.object({
		enabled: z.boolean(),
		message: z.string().nullable(),
		enabledAt: z.string().nullable().meta({ description: "ISO 8601 timestamp in UTC" }),
		enabledBy: z
			.object({
				id: z.string(),
				name: z.string().meta({ description: "The user's name, or their email address" }),
			})
			.nullable(),
		settled: z.boolean().meta({
			description:
				"Whether every write transaction that started before the mode turned on has ended. Always true when the mode is off, and on every database except PostgreSQL.",
		}),
		activeEditors: z.array(readOnlyActiveEditorSchema).meta({
			description:
				"Live entry edit locks, oldest first. Entries that were deleted or trashed are left out.",
		}),
	})
	.meta({ id: "ReadOnlyStatus" });
