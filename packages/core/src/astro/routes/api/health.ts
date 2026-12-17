import type { APIRoute } from "astro";
import { env } from "virtual:emdash/env";

import { apiSuccess } from "#api/error.js";

import { getRegistryConfigInput } from "../../../registry/config.js";
import { VERSION } from "../../../version.js";

export const prerender = false;

/**
 * On Cloudflare, the Worker version ID from the version metadata binding
 * `CF_VERSION_METADATA`. Elsewhere, the `EMDASH_DEPLOYMENT_ID` environment
 * variable.
 */
function deploymentId(): string | undefined {
	if (env) {
		const metadata = env["CF_VERSION_METADATA"];
		const id =
			typeof metadata === "object" && metadata !== null && "id" in metadata
				? metadata.id
				: undefined;
		return typeof id === "string" && id !== "" ? id : undefined;
	}
	return (typeof process !== "undefined" && process.env["EMDASH_DEPLOYMENT_ID"]) || undefined;
}

export const GET: APIRoute = ({ locals }) => {
	const response = apiSuccess({
		product: "emdash",
		version: VERSION,
		registry: Boolean(getRegistryConfigInput(locals.emdash?.config.registry)),
		deploymentId: deploymentId(),
	});
	response.headers.set("Access-Control-Allow-Origin", "*");
	return response;
};
