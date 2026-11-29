import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

const LOCKFILES: readonly [file: string, manager: PackageManager][] = [
	["pnpm-lock.yaml", "pnpm"],
	["package-lock.json", "npm"],
	["npm-shrinkwrap.json", "npm"],
	["yarn.lock", "yarn"],
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
];
const MANAGERS = new Set<string>(["npm", "pnpm", "yarn", "bun"]);
const YARN_CLASSIC_LOCKFILE = "# yarn lockfile v1";

/** Why a repository can't be installed from its lockfile. The message is the site's error. */
export class InstallPlanError extends Error {
	override readonly name = "InstallPlanError";

	constructor(
		readonly code: "PROJECT_MISSING" | "LOCKFILE_MISSING" | "PACKAGE_MANAGER_CONFLICT",
		message: string,
	) {
		super(message);
	}
}

export interface InstallPlan {
	manager: PackageManager;
	/** The directory that holds the lockfile, where the install runs. */
	installRoot: string;
	/** The lockfile's path inside the repository. */
	lockfile: string;
	/** Installs exactly what the lockfile pins, and fails when it doesn't match the manifests. */
	command: { command: string; args: string[] };
}

interface Declared {
	manager: string;
	version: string;
	/** The `package.json` that names it, inside the repository. */
	source: string;
}

async function declaredManager(
	repositoryDir: string,
	directories: readonly string[],
): Promise<Declared | undefined> {
	for (const directory of directories) {
		const path = join(directory, "package.json");
		let manifest: unknown;
		try {
			// oxlint-disable-next-line no-await-in-loop -- the nearest package.json that names a manager wins
			manifest = JSON.parse(await readFile(path, "utf8"));
		} catch {
			continue;
		}
		const value: unknown =
			typeof manifest === "object" && manifest !== null
				? Reflect.get(manifest, "packageManager")
				: undefined;
		if (typeof value !== "string" || value === "") continue;
		const at = value.indexOf("@", 1);
		return {
			manager: at === -1 ? value : value.slice(0, at),
			version: at === -1 ? "" : value.slice(at + 1),
			source: relative(repositoryDir, path) || "package.json",
		};
	}
	return undefined;
}

async function yarnCommand(installRoot: string, declared: Declared | undefined): Promise<string[]> {
	const classic =
		declared?.manager === "yarn" && declared.version !== ""
			? declared.version.startsWith("1.")
			: (await readFile(join(installRoot, "yarn.lock"), "utf8").catch(() => "")).includes(
					YARN_CLASSIC_LOCKFILE,
				);
	return classic ? ["install", "--frozen-lockfile"] : ["install", "--immutable"];
}

/**
 * Finds how to install a project from its lockfile. The lockfile is the
 * nearest one from the project's directory up to the repository's root. The
 * package manager is the one `packageManager` names in the nearest
 * `package.json` on that way, or else the one the lockfile belongs to. Stops
 * when the repository has no lockfile, when `packageManager` names another
 * manager than the lockfile's, and when lockfiles of several managers leave
 * the choice open.
 */
export async function planInstall(repositoryDir: string, projectDir: string): Promise<InstallPlan> {
	if (!existsSync(join(projectDir, "package.json"))) {
		throw new InstallPlanError(
			"PROJECT_MISSING",
			`the repository has no package.json in ${relative(repositoryDir, projectDir) || "its root"}; set the entry's \`project\` to the Astro project's directory`,
		);
	}

	const directories: string[] = [];
	for (let current = projectDir; ; current = dirname(current)) {
		directories.push(current);
		if (current === repositoryDir || dirname(current) === current) break;
	}

	const installRoot = directories.find((directory) =>
		LOCKFILES.some(([file]) => existsSync(join(directory, file))),
	);
	if (!installRoot) {
		throw new InstallPlanError(
			"LOCKFILE_MISSING",
			"the repository has no lockfile, so an update has nothing to pin. Commit the package manager's lockfile first",
		);
	}
	const found = LOCKFILES.filter(([file]) => existsSync(join(installRoot, file)));
	const managers = [...new Set(found.map(([, manager]) => manager))];
	const declared = await declaredManager(
		repositoryDir,
		directories.slice(0, directories.indexOf(installRoot) + 1),
	);

	let manager: PackageManager;
	if (declared) {
		const named = managers.find((candidate) => candidate === declared.manager);
		if (!named) {
			const supported = MANAGERS.has(declared.manager);
			throw new InstallPlanError(
				"PACKAGE_MANAGER_CONFLICT",
				supported
					? `${declared.source} names ${declared.manager} as the package manager, but the lockfile is ${found[0]![0]}, which is ${managers[0]}'s. Commit ${declared.manager}'s lockfile, or correct \`packageManager\``
					: `${declared.source} names ${declared.manager} as the package manager, which \`update\` can't install with: it runs npm, pnpm, Yarn and Bun`,
			);
		}
		manager = named;
	} else if (managers.length === 1) {
		manager = managers[0]!;
	} else {
		throw new InstallPlanError(
			"PACKAGE_MANAGER_CONFLICT",
			`the repository has ${found.map(([file]) => file).join(" and ")}, the lockfiles of ${managers.length} package managers. Name the one it uses in \`packageManager\` in package.json`,
		);
	}

	const lockfile = found.find(([, candidate]) => candidate === manager)![0];
	const args: Record<PackageManager, string[]> = {
		npm: ["ci"],
		pnpm: ["install", "--frozen-lockfile"],
		yarn: manager === "yarn" ? await yarnCommand(installRoot, declared) : [],
		bun: ["install", "--frozen-lockfile"],
	};
	return {
		manager,
		installRoot,
		lockfile: relative(repositoryDir, join(installRoot, lockfile)),
		command: { command: manager, args: args[manager] },
	};
}
