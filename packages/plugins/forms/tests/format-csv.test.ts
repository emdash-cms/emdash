import { describe, expect, it } from "vitest";

import { formatCsv } from "../src/format.js";
import type { FormDefinition, Submission } from "../src/types.js";

const form = {
	name: "Contact",
	slug: "contact",
	pages: [
		{
			fields: [
				{
					id: "f1",
					name: "message",
					label: "Message",
					type: "text",
					required: false,
					width: "full",
				},
			],
		},
	],
} as unknown as FormDefinition;

function submission(message: string): { id: string; data: Submission } {
	return {
		id: "s1",
		data: {
			formId: "contact",
			data: { message },
			status: "new",
			starred: false,
			createdAt: "2026-01-01T00:00:00.000Z",
			meta: {} as Submission["meta"],
		},
	};
}

describe("formatCsv", () => {
	it("quotes a value containing a carriage return so it stays in one cell", () => {
		const csv = formatCsv(form, [submission("ok\r=1+1")]);
		const row = csv.split("\n")[1];

		expect(row).toBe('s1,2026-01-01T00:00:00.000Z,new,"ok\r=1+1"');
	});

	it("prefixes a value beginning with a formula character", () => {
		const csv = formatCsv(form, [submission("=1+1")]);

		expect(csv.split("\n")[1]).toBe("s1,2026-01-01T00:00:00.000Z,new,'=1+1");
	});
});
