import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	findOwnUpdate,
	hasOwnUpdate,
	isDesignPullRequest,
	isProposalPath,
	notFoundData,
	parseProposal,
	statusTransition,
} from "./proposal-discussions.mjs";

const REPO = "emdash-cms/emdash";

function proposal({ status, discussion = "null", discussions, initiative = "null" }) {
	const links = discussions
		? `discussions:\n${discussions.map((url) => `  - ${url}`).join("\n")}`
		: `discussion: ${discussion}`;
	return `---\ntitle: Example\ntype: feature-plan\nstatus: ${status}\n${links}\ninitiative: ${initiative}\ncreated: 2026-10-06\n---\n\n# Example\n\nSee https://github.com/${REPO}/discussions/999 and https://github.com/${REPO}/issues/998 for background.\n`;
}

describe("parseProposal", () => {
	it("reads the status and a single discussion link", () => {
		const parsed = parseProposal(
			proposal({ status: "accepted", discussion: `https://github.com/${REPO}/discussions/12` }),
			REPO,
		);

		assert.deepEqual(parsed, { status: "accepted", discussions: [12], initiative: null });
	});

	it("reads the linked initiative", () => {
		const parsed = parseProposal(
			proposal({ status: "proposed", initiative: `https://github.com/${REPO}/issues/56` }),
			REPO,
		);

		assert.equal(parsed.initiative, 56);
	});

	it("ignores an initiative in another repository", () => {
		const parsed = parseProposal(
			proposal({ status: "proposed", initiative: "https://github.com/someone/else/issues/56" }),
			REPO,
		);

		assert.equal(parsed.initiative, null);
	});

	it("reads a list of discussion links", () => {
		const parsed = parseProposal(
			proposal({
				status: "implemented",
				discussions: [
					`https://github.com/${REPO}/discussions/12`,
					`https://github.com/${REPO}/discussions/34`,
				],
			}),
			REPO,
		);

		assert.deepEqual(parsed.discussions, [12, 34]);
	});

	it("ignores discussion links outside the front matter and in other repositories", () => {
		const parsed = parseProposal(
			proposal({
				status: "implemented",
				discussions: ["https://github.com/someone/else/discussions/5"],
			}),
			REPO,
		);

		assert.deepEqual(parsed.discussions, []);
	});

	it("returns null for a file without front matter", () => {
		assert.equal(parseProposal("# Not a proposal\n", REPO), null);
	});
});

describe("isProposalPath", () => {
	it("accepts proposal documents and rejects the index and templates", () => {
		assert.equal(isProposalPath("proposals/content-locking.md"), true);
		assert.equal(isProposalPath("proposals/README.md"), false);
		assert.equal(isProposalPath("proposals/rfc-template.md"), false);
		assert.equal(isProposalPath("proposals/nested/thing.md"), false);
		assert.equal(isProposalPath("rfcs/0001-plugin-registry.md"), false);
	});
});

describe("isDesignPullRequest", () => {
	it("recognises the design template marker or a design: title", () => {
		assert.equal(isDesignPullRequest({ title: "design: content locking", body: "" }), true);
		assert.equal(isDesignPullRequest({ title: "Locking", body: "<!-- design-pr -->\n" }), true);
		assert.equal(isDesignPullRequest({ title: "feat: content locking", body: null }), false);
	});
});

describe("statusTransition", () => {
	const url = `https://github.com/${REPO}/discussions/12`;

	it("reports acceptance without closing the Discussion", () => {
		const before = proposal({ status: "proposed", discussion: url });
		const after = proposal({ status: "accepted", discussion: url });

		assert.deepEqual(statusTransition(before, after, REPO), {
			status: "accepted",
			discussions: [12],
			initiative: null,
			close: false,
		});
	});

	it("reports acceptance for a proposal added as accepted", () => {
		const after = proposal({ status: "accepted", discussion: url });

		assert.deepEqual(statusTransition(null, after, REPO), {
			status: "accepted",
			discussions: [12],
			initiative: null,
			close: false,
		});
	});

	it("reports implementation and closes the Discussion", () => {
		const before = proposal({ status: "accepted", discussion: url });
		const after = proposal({ status: "implemented", discussion: url });

		assert.deepEqual(statusTransition(before, after, REPO), {
			status: "implemented",
			discussions: [12],
			initiative: null,
			close: true,
		});
	});

	it("carries the linked initiative with the transition", () => {
		const initiative = `https://github.com/${REPO}/issues/56`;
		const before = proposal({ status: "proposed", initiative });
		const after = proposal({ status: "accepted", initiative });

		assert.equal(statusTransition(before, after, REPO).initiative, 56);
	});

	it("does nothing when the status is unchanged", () => {
		const before = proposal({ status: "accepted", discussion: url });
		const after = proposal({ status: "accepted", discussion: url }).replace(
			"# Example",
			"# Edited",
		);

		assert.equal(statusTransition(before, after, REPO), null);
	});

	it("does nothing when an implemented proposal is edited again", () => {
		const before = proposal({ status: "implemented", discussion: url });
		const after = proposal({ status: "implemented", discussion: url }).replace(
			"# Example",
			"# Edited",
		);

		assert.equal(statusTransition(before, after, REPO), null);
	});

	it("does nothing for a proposed status or a deleted proposal", () => {
		assert.equal(
			statusTransition(null, proposal({ status: "proposed", discussion: url }), REPO),
			null,
		);
		assert.equal(
			statusTransition(proposal({ status: "accepted", discussion: url }), null, REPO),
			null,
		);
	});
});

describe("hasOwnUpdate", () => {
	const marker = "<!-- proposal-discussions:accepted:proposals/example.md -->";
	const update = `${marker}\nAccepted in #12.`;

	it("recognises an update this workflow posted", () => {
		assert.equal(hasOwnUpdate([{ body: update, viewerDidAuthor: true }], marker), true);
	});

	it("ignores the marker in someone else's comment", () => {
		assert.equal(hasOwnUpdate([{ body: update, viewerDidAuthor: false }], marker), false);
	});

	it("ignores the marker when it does not open the comment", () => {
		assert.equal(hasOwnUpdate([{ body: `> ${update}`, viewerDidAuthor: true }], marker), false);
	});
});

function filler(count) {
	return Array.from({ length: count }, (_, index) => ({
		body: `Comment ${index}`,
		viewerDidAuthor: false,
	}));
}

// Serves comment pages newest first; page N after the first is fetched with cursor `cN`.
function pages(...connections) {
	const requested = [];
	const byCursor = new Map(
		connections.map((connection, index) => [index === 0 ? null : `c${index}`, connection]),
	);
	const fetchPage = (before) => {
		requested.push(before);
		return byCursor.get(before);
	};
	return { fetchPage, requested };
}

describe("findOwnUpdate", () => {
	const marker = "<!-- proposal-discussions:design-pr:proposals/example.md -->";

	it("finds an update older than the latest 100 comments", () => {
		const { fetchPage, requested } = pages(
			{ nodes: filler(100), pageInfo: { hasPreviousPage: true, startCursor: "c1" } },
			{
				nodes: [{ body: `${marker}\nProposed in #7.`, viewerDidAuthor: true }, ...filler(99)],
				pageInfo: { hasPreviousPage: true, startCursor: "c2" },
			},
			{ nodes: filler(100), pageInfo: { hasPreviousPage: false, startCursor: "c3" } },
		);
		assert.equal(findOwnUpdate(fetchPage, marker), true);
		assert.deepEqual(requested, [null, "c1"]);
	});

	it("reads every page before reporting no update", () => {
		const { fetchPage, requested } = pages(
			{ nodes: filler(100), pageInfo: { hasPreviousPage: true, startCursor: "c1" } },
			{ nodes: filler(3), pageInfo: { hasPreviousPage: false, startCursor: "c2" } },
		);
		assert.equal(findOwnUpdate(fetchPage, marker), false);
		assert.deepEqual(requested, [null, "c1"]);
	});
});

describe("notFoundData", () => {
	it("returns the data when the only error is NOT_FOUND", () => {
		const stdout = JSON.stringify({
			data: { repository: { issue: null } },
			errors: [
				{ type: "NOT_FOUND", message: "Could not resolve to an Issue with the number of 9." },
			],
		});
		assert.deepEqual(notFoundData(stdout), { repository: { issue: null } });
	});

	it("returns nothing for other errors or output that is not JSON", () => {
		const stdout = JSON.stringify({
			data: { repository: null },
			errors: [{ type: "NOT_FOUND" }, { type: "FORBIDDEN" }],
		});
		assert.equal(notFoundData(stdout), null);
		assert.equal(notFoundData("gh: HTTP 502"), null);
		assert.equal(notFoundData(undefined), null);
	});
});
