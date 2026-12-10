const DEV_SERVER_KEY = Symbol.for("emdash:dev-server");

type DevServerGlobal = { [DEV_SERVER_KEY]?: boolean };

/**
 * Record whether this process serves `astro dev`. The runtime sets it where
 * `import.meta.env.DEV` and the `devServer` build flag are both known.
 */
export function setDevServer(value: boolean): void {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(globalThis as DevServerGlobal)[DEV_SERVER_KEY] = value;
}

/**
 * Whether this process serves `astro dev`. Readable from every copy of this
 * module, including one Node loads without Vite, where `import.meta.env` is
 * undefined.
 */
export function isDevServer(): boolean {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	return (globalThis as DevServerGlobal)[DEV_SERVER_KEY] === true;
}
