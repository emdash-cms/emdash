import { execFileSync } from "node:child_process";

/**
 * Runs Git in the repository `cwd` is in. Git's own variables are left out:
 * under a Git hook or `git rebase --exec` they name the caller's repository,
 * and `git init` would then re-initialize that one.
 */
export function git(cwd: string, ...args: string[]): void {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GIT_")),
	);
	execFileSync("git", args, { cwd, env, stdio: "ignore" });
}
