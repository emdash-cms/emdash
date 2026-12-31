import type { LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { absolutePath } from "./process.js";
import { trimHttpWhitespace } from "./site-http.js";
import { hasControlCharacters } from "./terminal.js";

/**
 * What a process that runs a repository's code may see: where programs and
 * the home directory are, the locale, the terminal, proxies and certificate
 * stores, and where the package managers keep their own files.
 */
const ALLOWED_NAMES = new Set(
	[
		"PATH",
		"HOME",
		"USER",
		"LOGNAME",
		"SHELL",
		"TMPDIR",
		"TMP",
		"TEMP",
		"LANG",
		"LANGUAGE",
		"LC_ALL",
		"LC_ADDRESS",
		"LC_COLLATE",
		"LC_CTYPE",
		"LC_IDENTIFICATION",
		"LC_MEASUREMENT",
		"LC_MESSAGES",
		"LC_MONETARY",
		"LC_NAME",
		"LC_NUMERIC",
		"LC_PAPER",
		"LC_TELEPHONE",
		"LC_TIME",
		"TZ",
		"TERM",
		"COLORTERM",
		"NO_COLOR",
		"FORCE_COLOR",
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"NO_PROXY",
		"ALL_PROXY",
		"NODE_EXTRA_CA_CERTS",
		"SSL_CERT_FILE",
		"SSL_CERT_DIR",
		"XDG_CONFIG_HOME",
		"XDG_CACHE_HOME",
		"XDG_DATA_HOME",
		"XDG_STATE_HOME",
		"XDG_RUNTIME_DIR",
		"COREPACK_HOME",
		"PNPM_HOME",
		"NVM_DIR",
		"VOLTA_HOME",
		"SYSTEMROOT",
		"SYSTEMDRIVE",
		"WINDIR",
		"COMSPEC",
		"PATHEXT",
		"USERPROFILE",
		"HOMEDRIVE",
		"HOMEPATH",
		"APPDATA",
		"LOCALAPPDATA",
		"PROGRAMDATA",
		"PROGRAMFILES",
		"PROGRAMFILES(X86)",
		"COMMONPROGRAMFILES",
		"USERNAME",
		"NUMBER_OF_PROCESSORS",
		"PROCESSOR_ARCHITECTURE",
		"OS",
	].map((name) => name.toUpperCase()),
);
// Where the operator keeps Git's own configuration, and whose repositories Git accepts under sudo.
const GIT_NAMES = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "SUDO_UID"];
// Git reaches a server over SSH with the operator's agent.
const GIT_REMOTE_NAMES = ["SSH_AUTH_SOCK", "GIT_SSH", "GIT_SSH_COMMAND"];

function allowed(name: string): boolean {
	// Proxy variables are read in either case; Windows names have no case at all.
	return ALLOWED_NAMES.has(name.toUpperCase());
}

function upperCased(names: Iterable<string>): Set<string> {
	return new Set(Array.from(names, (name) => name.toUpperCase()));
}

/**
 * The environment for a process that runs code from a site's repository: an
 * install, its scripts, or `upgrade-emdash`. It starts empty and takes only
 * the listed variables from `source`, each by its whole name, so a credential
 * stays out under every other name. A listed variable stays out too when its
 * name is in `withheld`, whatever its case. `extra` is added as it is.
 */
export function repositoryCodeEnvironment(
	source: FleetEnv = process.env,
	extra: Record<string, string> = {},
	withheld: Iterable<string> = [],
): Record<string, string> {
	const out = upperCased(withheld);
	const child: Record<string, string> = {};
	for (const [name, value] of Object.entries(source)) {
		if (value !== undefined && allowed(name) && !out.has(name.toUpperCase())) child[name] = value;
	}
	return { ...child, ...extra };
}

/**
 * The environment for Git: the same variables, plus where its configuration is
 * and, for a command that talks to a server, what it needs to reach one over SSH.
 * `PATH` keeps its absolute entries only, so nothing Git starts comes from the
 * directory it runs in. The names in `withheld` stay out here too: Git reads a
 * clone's configuration, which the repository's code can write, and starts the
 * programs it names.
 */
export function gitEnvironment(
	source: FleetEnv = process.env,
	extra: Record<string, string> = {},
	options: { remote?: boolean; withheld?: Iterable<string> } = {},
): Record<string, string> {
	const out = upperCased(options.withheld ?? []);
	const child = repositoryCodeEnvironment(source, {}, out);
	for (const [name, value] of Object.entries(child)) {
		if (name.toUpperCase() === "PATH") child[name] = absolutePath(value);
	}
	for (const name of options.remote ? [...GIT_NAMES, ...GIT_REMOTE_NAMES] : GIT_NAMES) {
		const value = source[name];
		if (value !== undefined && !out.has(name.toUpperCase())) child[name] = value;
	}
	return { ...child, ...extra };
}

const MIN_HELD_LENGTH = 6;

/** The names of every variable that holds one of the fleet's credentials. */
export function credentialVariables(fleet: LoadedFleet): Set<string> {
	const names = new Set<string>(["EMDASH_TOKEN", "EMDASH_HEADERS"]);
	for (const name of fleet.provider?.credentialEnv ?? []) names.add(name);
	for (const host of fleet.repositoryHosts) {
		for (const name of host.credentialEnv) names.add(name);
	}
	for (const site of fleet.sites) {
		if (site.tokenEnv) names.add(site.tokenEnv);
		if (site.encryptionKeyEnv) names.add(site.encryptionKeyEnv);
	}
	return names;
}

/** The fleet's credentials that are set, each with the name of its variable. */
function credentialValues(fleet: LoadedFleet, env: FleetEnv): [name: string, value: string][] {
	const values: [name: string, value: string][] = [];
	for (const name of credentialVariables(fleet)) {
		const value = trimHttpWhitespace(env[name] ?? "");
		if (value) values.push([name, value]);
	}
	return values;
}

/**
 * What a redactor has to know: the fleet's credentials that are set, and the
 * value of each header in `EMDASH_HEADERS`, which holds lines of `Name: value`.
 */
export function credentialSecrets(fleet: LoadedFleet, env: FleetEnv): string[] {
	const headers = (env.EMDASH_HEADERS ?? "").split("\n");
	return [
		...credentialValues(fleet, env).map(([, value]) => value),
		...headers.map((line) => line.slice(line.indexOf(":") + 1).trim()),
	];
}

function credentialInside(
	credentials: [name: string, value: string][],
	value: string,
): [name: string, value: string] | undefined {
	let decoded = value;
	try {
		// A proxy address holds a token with `/`, `+` or `=` percent-encoded.
		decoded = decodeURIComponent(value);
	} catch {
		// A malformed escape: the written form is the only one to compare.
	}
	const forms = [value, decoded];
	// A short value would be found inside ordinary words.
	return credentials.find(([, held]) =>
		forms.some((form) => form === held || (held.length >= MIN_HELD_LENGTH && form.includes(held))),
	);
}

/**
 * Stops when a variable that a repository's code or Git gets from `source`
 * holds the value of one of the fleet's credentials, such as a proxy address
 * with a token in it.
 */
export function requireCredentialsStayOut(
	fleet: LoadedFleet,
	command: string,
	env: FleetEnv,
	source: FleetEnv = process.env,
): void {
	const held = credentialValues(fleet, env);
	const withheld = upperCased(credentialVariables(fleet));
	const gitNames = new Set([...GIT_NAMES, ...GIT_REMOTE_NAMES]);
	for (const [name, value] of Object.entries(source)) {
		if (value === undefined || withheld.has(name.toUpperCase())) continue;
		if (!allowed(name) && !gitNames.has(name)) continue;
		const credential = credentialInside(held, value);
		if (credential) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				`${name} holds the value of ${credential[0]}, one of the fleet's credentials. \`${command}\` passes ${name} on to programs it starts, and the code of a site's repository never gets those credentials. Unset ${name} for this command, or give it a value without that credential.`,
			);
		}
	}
}

/**
 * The variables an operator passes on to installs and `upgrade-emdash` by
 * name, such as a private registry's token, each without the whitespace at its
 * ends. Stops at the name of one of the fleet's own credentials, whatever its
 * case, at a value that holds one of those credentials' values, and at a value
 * with a line break or another control character inside: a tool prints such a
 * value in a form the redactor doesn't know.
 */
export function passedVariables(
	fleet: LoadedFleet,
	env: FleetEnv,
	names: readonly string[],
): Record<string, string> {
	const credentials = upperCased(credentialVariables(fleet));
	const held = credentialValues(fleet, env);
	const passed: Record<string, string> = {};
	for (const name of names) {
		if (credentials.has(name.toUpperCase())) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				`--pass-env ${name}: ${name} holds one of the fleet's credentials, and the code of a site's repository never gets those.`,
			);
		}
		const value = env[name];
		if (value === undefined) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				`--pass-env ${name}: ${name} isn't set in the environment or in an env file.`,
			);
		}
		const line = trimHttpWhitespace(value);
		if (hasControlCharacters(line)) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				`--pass-env ${name}: ${name} holds a line break or another control character. A passed value is one line: check it, and its quotes if it comes from an env file.`,
			);
		}
		const credential = credentialInside(held, line);
		if (credential) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				`--pass-env ${name}: ${name} holds ${line === credential[1] ? "the same value as" : "the value of"} ${credential[0]}, one of the fleet's credentials, and the code of a site's repository never gets those. Give the install a token of its own that can only read packages.`,
			);
		}
		passed[name] = line;
	}
	return passed;
}
