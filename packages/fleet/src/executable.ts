import { access, constants, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";

async function isProgram(path: string): Promise<boolean> {
	try {
		if (!(await stat(path)).isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * The absolute path of a program in one of PATH's directories, or undefined.
 * Windows looks a program started by its bare name up in the working
 * directory before PATH, so a directory with someone else's files in it could
 * supply the program. Starting it by this path can't.
 */
export async function findOnPath(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
	const fileName = process.platform === "win32" ? `${name}.exe` : name;
	for (const directory of (env.PATH ?? env.Path ?? "").split(delimiter)) {
		// An empty or relative entry stands for the working directory.
		if (!isAbsolute(directory)) continue;
		const path = join(directory, fileName);
		// oxlint-disable-next-line no-await-in-loop -- the first directory that has the program wins
		if (await isProgram(path)) return path;
	}
	return undefined;
}
