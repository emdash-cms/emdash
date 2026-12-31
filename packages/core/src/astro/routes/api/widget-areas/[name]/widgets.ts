/**
 * Widgets CRUD endpoints
 *
 * POST /_emdash/api/widget-areas/:name/widgets - Add widget
 */

import type { APIRoute } from "astro";
import { sql } from "kysely";
import { ulid } from "ulidx";

import { requirePerm } from "#api/authorize.js";
import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";
import { createWidgetBody } from "#api/schemas.js";
import { widgetAreaTag } from "#cache/chrome-tags.js";
import { invalidateRouteCache } from "#cache/route-cache.js";
import { isPostgres } from "#db/dialect-helpers.js";
import { withTransaction } from "#db/transaction.js";
import { invalidateWidgetObjectCache, rowToWidget } from "#widgets/index.js";
import type { WidgetRow } from "#widgets/types.js";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, locals, cache }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const db = emdash.db;
	const { name } = params;

	const denied = requirePerm(user, "widgets:manage");
	if (denied) return denied;

	if (!name) {
		return apiError("VALIDATION_ERROR", "name is required", 400);
	}

	try {
		// Get the area
		const area = await db
			.selectFrom("_emdash_widget_areas")
			.select("id")
			.where("name", "=", name)
			.executeTakeFirst();

		if (!area) {
			return apiError("NOT_FOUND", `Widget area "${name}" not found`, 404);
		}

		const body = await parseBody(request, createWidgetBody);
		if (isParseError(body)) return body;

		const id = ulid();
		const positions = db
			.selectFrom("_emdash_widgets")
			.select(({ fn }) => fn.max("sort_order").as("max"))
			.where("area_id", "=", area.id);
		const append = (target: typeof db) =>
			target
				.insertInto("_emdash_widgets")
				.values({
					id,
					area_id: area.id,
					sort_order: sql<number>`coalesce((${positions}), -1) + 1`,
					type: body.type,
					title: body.title ?? null,
					content: body.content ? JSON.stringify(body.content) : null,
					menu_name: body.menuName ?? null,
					component_id: body.componentId ?? null,
					component_props: body.componentProps ? JSON.stringify(body.componentProps) : null,
				})
				.execute();
		if (isPostgres(db)) {
			// Under READ COMMITTED, take the area lock before the insert gets its snapshot.
			const inserted = await withTransaction(db, async (trx) => {
				const locked = await trx
					.selectFrom("_emdash_widget_areas")
					.select("id")
					.where("id", "=", area.id)
					.forNoKeyUpdate()
					.executeTakeFirst();
				if (!locked) return false;
				await append(trx);
				return true;
			});
			if (!inserted) {
				return apiError("NOT_FOUND", `Widget area "${name}" not found`, 404);
			}
		} else {
			await append(db);
		}
		await invalidateWidgetObjectCache({ waitForPersist: true });

		const widget = await db
			.selectFrom("_emdash_widgets")
			.selectAll()
			.$castTo<WidgetRow>()
			.where("id", "=", id)
			.executeTakeFirstOrThrow();

		await invalidateRouteCache(cache, [widgetAreaTag(name)]);
		return apiSuccess(rowToWidget(widget), 201);
	} catch (error) {
		return handleError(error, "Failed to create widget", "WIDGET_CREATE_ERROR");
	}
};
