/**
 * Site setup: the work behind the setup wizard's two steps.
 *
 * The wizard's routes call one step per request. `runSetup` runs both for a
 * caller that holds a database connection and no running site.
 */

import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";

import { OptionsRepository } from "../database/repositories/options.js";
import type { Database } from "../database/types.js";
import { getI18nConfig, setI18nConfig, type I18nConfig } from "../i18n/config.js";
import { activateMediaUsageCapture } from "../media/usage/activation.js";
import {
	applySeed,
	applySeedThrowingMediaStoreErrors,
	applySeedWithinBudget,
	type SeedApplyBudget,
	type SeedApplyProgress,
} from "../seed/apply.js";
import { AUTO_SEED_COMPLETE_OPTION, claimExplicitSeedOwnership } from "../seed/ownership.js";
import type { SeedApplyOptions, SeedApplyResult, SeedFile } from "../seed/types.js";
import { validateSeed } from "../seed/validate.js";
import { invalidateSiteSettingsCache, setSiteSettings } from "../settings/index.js";
import type { Storage } from "../storage/types.js";
import { createFirstAdmin, type FirstAdmin } from "./setup-complete.js";

const SETUP_COMPLETE_OPTION = "emdash:setup_complete";
const SETUP_STATE_OPTION = "emdash:setup_state";

export interface SiteSetupInput {
	seed: SeedFile;
	/** Directory the seed's `$media` file paths are relative to. */
	mediaBasePath?: string;
	/** The seed's `$media` files, base64-encoded by path, for a runtime without a file system. */
	mediaFiles?: Record<string, string>;
	/** Where the seed's media are written. */
	storage?: Storage | null;
	/** Stored as the site's URL unless one is stored already. */
	siteUrl: string;
	title: string;
	tagline?: string;
	/** Apply the seed's sample content, bylines and taxonomy terms too. */
	includeContent: boolean;
	/** The site signs users in through an external provider, so this step completes setup. */
	externalAuth: boolean;
	/** Stops the seed once spent, with `seedComplete: false`; the next call continues it. */
	seedBudget?: SeedApplyBudget;
	/**
	 * Fail with `seed_failed` when a seed media file that was read or downloaded
	 * can't be stored, where the default skips the file. Not applied together
	 * with `seedBudget`.
	 */
	failOnMediaStoreError?: boolean;
}

export type SiteSetupResult =
	| { status: "invalid_seed"; errors: string[] }
	| { status: "seed_failed"; error: unknown }
	| {
			status: "applied";
			seed: SeedApplyResult;
			seedComplete: boolean;
			seedProgress?: SeedApplyProgress;
			/** Storing the site URL, the staging flag or the setup state failed; the seed is applied. */
			stateFailure?: { error: unknown };
	  };

export interface AdminSetupInput {
	email: string;
	name?: string | null;
	/**
	 * Runs once the Admin exists and before setup is marked complete. If it
	 * throws, setup stays incomplete.
	 */
	onCreated?: (admin: FirstAdmin) => Promise<unknown>;
}

export type AdminSetupResult =
	| { status: "complete"; admin: FirstAdmin }
	| { status: "admin_exists" };

export interface SetupInput {
	site: Omit<SiteSetupInput, "seedBudget" | "failOnMediaStoreError"> & {
		/**
		 * The project's locales, which a request gets from the site's middleware;
		 * `null` for a project without any. Set for the whole process while the
		 * call runs.
		 */
		i18n?: I18nConfig | null;
	};
	admin: Omit<AdminSetupInput, "onCreated">;
}

export type SetupResult =
	| {
			status: "complete";
			admin: FirstAdmin;
			/** False when an earlier run created the Admin and this one only completed setup. */
			adminCreated: boolean;
			/** Absent when the site step had already completed setup. */
			seed?: SeedApplyResult;
	  }
	| { status: "already_complete" }
	| { status: "invalid_seed"; errors: string[] }
	| { status: "admin_exists" };

function isComplete(value: unknown): boolean {
	return value === true || value === "true";
}

function seedWithSiteSettings(input: Pick<SiteSetupInput, "seed" | "title" | "tagline">): SeedFile {
	return {
		...input.seed,
		settings: { ...input.seed.settings, title: input.title, tagline: input.tagline },
	};
}

/**
 * The wizard's site step: applies the seed with the given title and tagline,
 * and stores the site URL, the staging flag and where setup stands.
 *
 * Does not check whether setup is already complete.
 */
export async function applySiteSetup(
	db: Kysely<Database>,
	input: SiteSetupInput,
): Promise<SiteSetupResult> {
	const seed = seedWithSiteSettings(input);
	const validation = validateSeed(seed, { validateContent: false });
	if (!validation.valid) return { status: "invalid_seed", errors: validation.errors };

	const seedOptions: SeedApplyOptions = {
		includeContent: input.includeContent,
		onConflict: "skip",
		mediaBasePath: input.mediaBasePath,
		mediaFiles: input.mediaFiles,
		storage: input.storage ?? undefined,
	};
	const applyWhole = input.failOnMediaStoreError ? applySeedThrowingMediaStoreErrors : applySeed;
	let seeded: { result: SeedApplyResult; complete: boolean; progress?: SeedApplyProgress };
	try {
		seeded = input.seedBudget
			? await applySeedWithinBudget(db, seed, seedOptions, input.seedBudget)
			: { result: await applyWhole(db, seed, seedOptions), complete: true };
	} catch (error) {
		return { status: "seed_failed", error };
	}

	if (seeded.complete) {
		// The seed only fills settings that are still unset, and the runtime
		// has usually auto-seeded the template's title and tagline already.
		await setSiteSettings({ title: input.title, tagline: input.tagline }, db);
	}

	let stateFailure: { error: unknown } | undefined;
	try {
		const options = new OptionsRepository(db);
		// Write-once at the database level: concurrent calls can't both see an
		// empty value, and a later request with a spoofed Host header can't
		// replace the first URL.
		await options.setIfAbsent("emdash:site_url", input.siteUrl);
		if (await options.setIfAbsent("site:staging", true)) invalidateSiteSettingsCache();

		if (seeded.complete) {
			if (input.externalAuth) {
				await options.set(SETUP_COMPLETE_OPTION, true);
				await options.set("emdash:site_title", input.title);
				if (input.tagline) {
					await options.set("emdash:site_tagline", input.tagline);
				}
			} else {
				await options.set(SETUP_STATE_OPTION, {
					step: "site_complete",
					title: input.title,
					tagline: input.tagline,
				});
			}
		}
	} catch (error) {
		stateFailure = { error };
	}

	return {
		status: "applied",
		seed: seeded.result,
		seedComplete: seeded.complete,
		seedProgress: seeded.progress,
		stateFailure,
	};
}

/**
 * The wizard's admin step: creates the first Admin while the users table is
 * empty, with its email stored as verified, then marks setup complete and
 * removes the setup state.
 */
export async function completeAdminSetup(
	db: Kysely<Database>,
	input: AdminSetupInput,
): Promise<AdminSetupResult> {
	const admin = await createFirstAdmin(db, {
		email: input.email,
		name: input.name ?? null,
		emailVerified: true,
	});
	if (!admin) return { status: "admin_exists" };

	await input.onCreated?.(admin);

	const options = new OptionsRepository(db);
	await options.set(SETUP_COMPLETE_OPTION, true);
	await options.delete(SETUP_STATE_OPTION);
	return { status: "complete", admin };
}

/** The requested Admin when it is the only user, and whether the database holds any other user. */
async function findRequestedAdmin(
	db: Kysely<Database>,
	email: string,
): Promise<{ admin: FirstAdmin | null; otherUsers: boolean }> {
	const users = await db
		.selectFrom("users")
		.select(["id", "email", "name", "role"])
		.limit(2)
		.execute();
	const [user] = users;
	const admin: FirstAdmin | null =
		users.length === 1 && user.role === Role.ADMIN && user.email === email.toLowerCase()
			? { id: user.id, email: user.email, name: user.name, role: Role.ADMIN }
			: null;
	return { admin, otherUsers: users.length > 0 && !admin };
}

/**
 * Runs both setup steps on a migrated database: applies the seed, stores the
 * site URL, title, tagline and staging flag, creates the first Admin and marks
 * setup complete. Without a tagline, the seed's own is kept.
 *
 * Safe to run again after a run that stopped: the seed skips what exists, and
 * an Admin the earlier run created is kept. A site whose setup is complete is
 * left as it is (`already_complete`), unless it has no user at all, in which
 * case the Admin is created, as the wizard's admin step would. `admin_exists`
 * means setup wasn't complete and the database holds a user other than the
 * requested Admin. Nothing is written when that user was there before the
 * call; a user created while it runs leaves the site step's writes in place.
 *
 * With `externalAuth`, the site step marks setup complete before the Admin
 * exists, as it does in the wizard, so run this before the site is reachable.
 *
 * Errors from the database are thrown, and so is the seed's own error for
 * content that its collections' fields don't accept. A seed media file that
 * was read or downloaded and can't be stored throws that error before the
 * content that uses the file is written, so a run after the cause is gone
 * stores both. A file that can't be read or downloaded is skipped and counted
 * in `seed.media.skipped` and `seed.media.failed`. Without a storage, every
 * file is counted in `skipped` alone. A later run doesn't add those files.
 *
 * Two calls in one process must not overlap when they pass `i18n`: the first
 * to finish takes the locales away from the other.
 */
export async function runSetup(db: Kysely<Database>, input: SetupInput): Promise<SetupResult> {
	const { i18n } = input.site;
	if (i18n === undefined) return runSetupSteps(db, input);

	const previousI18n = getI18nConfig();
	setI18nConfig(i18n);
	try {
		return await runSetupSteps(db, input);
	} finally {
		setI18nConfig(previousI18n);
	}
}

async function runSetupSteps(db: Kysely<Database>, input: SetupInput): Promise<SetupResult> {
	const options = new OptionsRepository(db);
	const stored = await options.getMany([SETUP_COMPLETE_OPTION, AUTO_SEED_COMPLETE_OPTION]);
	const completeBefore = isComplete(stored.get(SETUP_COMPLETE_OPTION));

	let seed: SeedApplyResult | undefined;
	if (!completeBefore) {
		if ((await findRequestedAdmin(db, input.admin.email)).otherUsers) {
			return { status: "admin_exists" };
		}

		const validation = validateSeed(seedWithSiteSettings(input.site), { validateContent: false });
		if (!validation.valid) return { status: "invalid_seed", errors: validation.errors };

		// The runtime activates media usage capture ahead of its first-request
		// seed, on a database nothing has seeded yet. That seed never runs
		// once setup is complete, so the same happens here.
		if (stored.get(AUTO_SEED_COMPLETE_OPTION) !== true) {
			const activation = await activateMediaUsageCapture(db, { writersDrained: true });
			if (activation.outcome !== "active") {
				throw new Error("Media usage activation did not complete");
			}
		}

		// A site's first request seeds the template's tagline before the
		// wizard runs, so the wizard keeps it when none is submitted. Both
		// writes come ahead of the site step: with external auth it marks
		// setup complete, and a run that stops after that skips this block
		// when it runs again.
		const seedTagline = input.site.seed.settings?.tagline;
		if (input.site.tagline === undefined && seedTagline !== undefined) {
			if (await options.setIfAbsent("site:tagline", seedTagline)) invalidateSiteSettingsCache();
		}
		await claimExplicitSeedOwnership(db, input.site.seed);

		const site = await applySiteSetup(db, { ...input.site, failOnMediaStoreError: true });
		if (site.status === "invalid_seed") return site;
		if (site.status === "seed_failed") throw site.error;
		if (site.stateFailure) throw site.stateFailure.error;
		seed = site.seed;
	}

	const created = await completeAdminSetup(db, input.admin);
	if (created.status === "complete") {
		return { status: "complete", admin: created.admin, adminCreated: true, seed };
	}
	if (completeBefore) return { status: "already_complete" };

	const { admin } = await findRequestedAdmin(db, input.admin.email);
	if (!admin) return { status: "admin_exists" };
	await options.set(SETUP_COMPLETE_OPTION, true);
	await options.delete(SETUP_STATE_OPTION);
	return { status: "complete", admin, adminCreated: false, seed };
}
