import adminInternalFetch from "./rules/admin-internal-fetch.mjs";
import noApiPathCast from "./rules/no-api-path-cast.mjs";
import noBarrelImports from "./rules/no-barrel-imports.mjs";
import noDirectRequestBody from "./rules/no-direct-request-body.mjs";
import noEntryLookupOutsideResolver from "./rules/no-entry-lookup-outside-resolver.mjs";
import noRawUrlPath from "./rules/no-raw-url-path.mjs";
import noRequestOrigin from "./rules/no-request-origin.mjs";
import noRoleComparison from "./rules/no-role-comparison.mjs";

export default {
	meta: { name: "emdash" },
	rules: {
		"admin-internal-fetch": adminInternalFetch,
		"no-api-path-cast": noApiPathCast,
		"no-barrel-imports": noBarrelImports,
		"no-direct-request-body": noDirectRequestBody,
		"no-entry-lookup-outside-resolver": noEntryLookupOutsideResolver,
		"no-raw-url-path": noRawUrlPath,
		"no-request-origin": noRequestOrigin,
		"no-role-comparison": noRoleComparison,
	},
};
