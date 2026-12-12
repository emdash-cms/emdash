import { describe } from "vitest";

import { registerRequestBodyCases } from "../utils/request-body-cases.js";

describe("bounded request body reader in workerd", () => {
	registerRequestBodyCases();
});
