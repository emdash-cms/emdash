import noDirectRequestBody from "./rules/no-direct-request-body.mjs";
import noRequestOrigin from "./rules/no-request-origin.mjs";
import noRoleComparison from "./rules/no-role-comparison.mjs";

export default {
	meta: { name: "emdash" },
	rules: {
		"no-direct-request-body": noDirectRequestBody,
		"no-request-origin": noRequestOrigin,
		"no-role-comparison": noRoleComparison,
	},
};
