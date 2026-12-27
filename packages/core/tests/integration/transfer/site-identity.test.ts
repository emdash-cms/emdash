import { afterEach, expect, it } from "vitest";

import { setI18nConfig } from "../../../src/i18n/config.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";
import { createMemoryStorage } from "../../utils/transfer/memory-storage.js";
import { buildOriginSite } from "../../utils/transfer/origin-site.js";
import { packageRecords, runExport } from "./export/helpers.js";
import {
	analyze,
	executePlan,
	phase,
	runImport,
	seedTarget,
	TARGET_BOB,
	uploadPackage,
} from "./pipeline.js";

const identity = {
	type: "Organization",
	name: "Origin Site",
	url: "https://origin.example",
	logo: { mediaId: "" },
	links: [
		{ id: "gh", platform: "github", label: "GitHub", value: "origin", sameAs: true, relMe: true },
	],
};

const bylineLinks = [
	{
		id: "guest-mastodon",
		platform: "mastodon",
		label: "Mastodon",
		value: "https://mastodon.social/@guest",
		sameAs: true,
		relMe: true,
	},
];

const aliceLinks = [
	{
		id: "alice-gh",
		platform: "github",
		label: "GitHub",
		value: "alice",
		sameAs: true,
		relMe: false,
	},
];

const bobLinks = [
	{
		id: "bob-bsky",
		platform: "bluesky",
		label: "Bluesky",
		value: "bob.bsky.social",
		sameAs: true,
		relMe: false,
	},
];

const existingBobLinks = [
	{
		id: "existing",
		platform: "github",
		label: "GitHub",
		value: "target-bob",
		sameAs: true,
		relMe: false,
	},
];

const TARGET_ALICE = "target_alice";

describeEachDialect("site identity transfer", (dialect) => {
	let source: DialectTestContext | undefined;
	let target: DialectTestContext | undefined;

	afterEach(async () => {
		setI18nConfig(null);
		await teardownForDialect(source);
		await teardownForDialect(target);
	});

	async function buildIdentityOrigin() {
		source = await setupForDialect(dialect);
		const storage = createMemoryStorage();
		const site = await buildOriginSite(source.db, storage);
		await source.db
			.insertInto("options")
			.values({
				name: "site:identity",
				value: JSON.stringify({ ...identity, logo: { mediaId: site.ids.logoMedia, alt: "Logo" } }),
			})
			.execute();
		await source.db
			.updateTable("_emdash_bylines")
			.set({ job_title: "Guest Writer", profile_links: JSON.stringify(bylineLinks) })
			.where("id", "=", site.ids.guest)
			.execute();
		await source.db
			.updateTable("users")
			.set({ profile_links: JSON.stringify(aliceLinks) })
			.where("id", "=", site.ids.alice)
			.execute();
		await source.db
			.updateTable("users")
			.set({ profile_links: JSON.stringify(bobLinks) })
			.where("id", "=", site.ids.bob)
			.execute();
		return { site, storage };
	}

	it("omits empty byline identity fields from exports", async () => {
		source = await setupForDialect(dialect);
		const storage = createMemoryStorage();
		const site = await buildOriginSite(source.db, storage);
		await source.db
			.updateTable("_emdash_bylines")
			.set({ job_title: "", profile_links: "[]" })
			.where("id", "=", site.ids.guest)
			.execute();

		const exported = await runExport(source.db, storage);
		const manifest = await exported.reader.manifest();
		const records = await packageRecords(exported.reader);
		const guest = (records.get("byline") ?? []).find(
			(record) => record.kind === "byline" && record.id === site.ids.guest,
		);

		expect(manifest.features).not.toContain("site_identity");
		expect(guest).not.toHaveProperty("jobTitle");
		expect(guest).not.toHaveProperty("profileLinks");
	});

	it("exports and imports identity settings, byline fields, and principal links", async () => {
		const { site, storage } = await buildIdentityOrigin();
		const exported = await runExport(source!.db, storage);
		expect(exported.result.outcome).toBe("complete");
		expect(exported.result.operation.errorDetail).toBeNull();
		const manifest = await exported.reader.manifest();
		expect(manifest.features).toContain("site_identity");
		expect(manifest.requiredFeatures).toContain("site_identity");

		const records = await packageRecords(exported.reader);
		const settings = new Map((records.get("setting") ?? []).map((record) => [record.id, record]));
		expect(settings.get("site:identity")).toEqual({
			kind: "setting",
			id: "site:identity",
			value: {
				...identity,
				logo: { mediaId: site.ids.logoMedia, alt: "Logo" },
			},
		});
		expect(settings.has("site:socialLinks")).toBe(false);

		const guestByline = (records.get("byline") ?? []).find(
			(record) => record.kind === "byline" && record.id === site.ids.guest,
		);
		expect(guestByline).toMatchObject({
			kind: "byline",
			id: site.ids.guest,
			jobTitle: "Guest Writer",
			profileLinks: bylineLinks,
		});

		const principals = new Map(
			(records.get("principal") ?? []).flatMap((record) =>
				record.kind === "principal" ? [[record.id, record] as const] : [],
			),
		);
		expect(principals.get(site.ids.alice)).toMatchObject({ profileLinks: aliceLinks });
		expect(principals.get(site.ids.bob)).toMatchObject({ profileLinks: bobLinks });

		target = await setupForDialect(dialect);
		await seedTarget(target.db);
		await target.db
			.insertInto("users")
			.values({
				id: TARGET_ALICE,
				email: "target-alice@example.com",
				name: "Target Alice",
				avatar_url: null,
				role: 30,
				email_verified: 1,
				data: null,
				profile_links: null,
			})
			.execute();
		await target.db
			.updateTable("users")
			.set({ profile_links: JSON.stringify(existingBobLinks) })
			.where("id", "=", TARGET_BOB)
			.execute();
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });

		const targetStorage = createMemoryStorage();
		const operationId = await uploadPackage(target.db, targetStorage, exported.reader);
		const analysis = await analyze(phase(target.db), targetStorage, operationId);
		expect(analysis.plan?.blockers).toEqual([]);
		await executePlan(target.db, targetStorage, operationId, {
			[site.ids.alice]: TARGET_ALICE,
			[site.ids.bob]: TARGET_BOB,
		});
		const imported = await runImport(phase(target.db), targetStorage, operationId);
		expect(imported.operation.errorDetail).toBeNull();
		expect(imported.operation.state).toBe("complete");

		const targetIdentity = await target.db
			.selectFrom("options")
			.select("value")
			.where("name", "=", "site:identity")
			.executeTakeFirstOrThrow();
		expect(JSON.parse(targetIdentity.value)).toEqual({
			...identity,
			logo: { mediaId: site.ids.logoMedia, alt: "Logo" },
		});

		const importedGuest = await target.db
			.selectFrom("_emdash_bylines")
			.select(["job_title", "profile_links"])
			.where("id", "=", site.ids.guest)
			.executeTakeFirstOrThrow();
		expect(importedGuest.job_title).toBe("Guest Writer");
		expect(JSON.parse(importedGuest.profile_links ?? "null")).toEqual(bylineLinks);

		const alice = await target.db
			.selectFrom("users")
			.select("profile_links")
			.where("id", "=", TARGET_ALICE)
			.executeTakeFirstOrThrow();
		expect(JSON.parse(alice.profile_links ?? "null")).toEqual(aliceLinks);

		const bob = await target.db
			.selectFrom("users")
			.select("profile_links")
			.where("id", "=", TARGET_BOB)
			.executeTakeFirstOrThrow();
		expect(JSON.parse(bob.profile_links ?? "null")).toEqual(existingBobLinks);
	});
});
