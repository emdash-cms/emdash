import noDirectRequestBody from "./rules/no-direct-request-body.mjs";
import noRoleComparison from "./rules/no-role-comparison.mjs";

export default {
	meta: { name: "emdash" },
	rules: {
		"no-direct-request-body": noDirectRequestBody,
		"no-role-comparison": noRoleComparison,
	},
};
