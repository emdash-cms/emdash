/**
 * Plugin Routes v2
 *
 * Handles plugin API route invocation with:
 * - Input validation via Zod schemas
 * - Route context creation
 * - Error handling
 *
 */

import type { PluginUiContext } from "@emdash-cms/blocks/server";
import type {
	PluginRouteMethod,
	PluginRouteRequest,
	PluginRouteResponseMode,
} from "@emdash-cms/plugin-types";
import { routeNameSchema } from "@emdash-cms/plugin-types";
import { z } from "zod";

import { BodyTooLargeError, readRequestText } from "../api/request-body.js";
import { readOnlyGuardBlockedError, SiteWriteBlockedError } from "../transfer/fence.js";
import { PluginContextFactory, type PluginContextFactoryOptions } from "./context.js";
import { extractRequestMeta } from "./request-meta.js";
import { isPluginRouteError, PluginRouteError } from "./route-error.js";
import { parseDeclaredPluginRouteInput, PluginRouteRequestError } from "./route-wire.js";
import type { ResolvedPlugin, RouteContext, PluginRoute, UserInfo } from "./types.js";

export { PluginRouteError };

/**
 * Body-reading methods on `ctx.request`. EmDash parses each route once before the handler runs and
 * exposes the result as `ctx.input`. For webhooks, declare `request.body` (`text`, `bytes`, …) and
 * verify HMAC on `ctx.input` — undeclared JSON routes consume the stream and cannot re-read raw bytes
 * via `ctx.request`. The guard blocks spent-stream reads with a message pointing at `ctx.input`.
 */
const CONSUMED_BODY_METHODS = new Set(["json", "text", "arrayBuffer", "blob", "formData", "bytes"]);

/**
 * Wrap the request handed to a plugin route handler so an accidental
 * `ctx.request.json()` (or `.text()`, `.formData()`, …) fails with a message
 * pointing at `ctx.input` rather than the runtime's cryptic "body already read"
 * error. Every non-body member passes through unchanged; function members are
 * bound to the underlying request so methods like `clone()` don't throw an
 * "Illegal invocation" when called on the proxy.
 */
function guardConsumedRequestBody(request: Request): Request {
	return new Proxy(request, {
		get(target, prop) {
			if (typeof prop === "string" && CONSUMED_BODY_METHODS.has(prop)) {
				return () => {
					throw new Error(
						`[emdash] ctx.request.${prop}() is not available inside a plugin route handler: ` +
							`EmDash has already parsed the request body and exposes it as ctx.input. ` +
							`Read ctx.input instead of ctx.request.${prop}().`,
					);
				};
			}
			const value = Reflect.get(target, prop, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/**
 * Route metadata (public flag) without the handler.
 * Used by the catch-all route to decide auth before dispatch.
 */
export interface RouteMeta {
	public: boolean;
	permission?: string;
	/**
	 * Cache-Control value for successful GET responses. Only ever set for
	 * public routes — authenticated responses must stay `private, no-store`.
	 */
	cacheControl?: string;
	methods?: PluginRouteMethod[];
	request?: PluginRouteRequest;
	response?: PluginRouteResponseMode;
}

export const pluginPublicRouteAcknowledgementSchema = z.array(routeNameSchema);

export type PluginContentCacheInvalidator = (tags: string[]) => Promise<void>;

/**
 * Build RouteMeta from a route's `public`/`cacheControl` flags. Single source
 * of truth for the "cacheControl is only ever exposed on public routes"
 * invariant — used for trusted routes and manifest-declared sandboxed routes.
 */
export function buildRouteMeta(route: {
	public?: boolean;
	permission?: string;
	cacheControl?: string;
	methods?: PluginRouteMethod[];
	request?: PluginRouteRequest;
	response?: PluginRouteResponseMode;
}): RouteMeta {
	const meta: RouteMeta = { public: route.public === true };
	if (route.permission !== undefined) meta.permission = route.permission;
	if (route.methods !== undefined) meta.methods = [...route.methods];
	if (route.request !== undefined) {
		meta.request = {
			...route.request,
			...(route.request.headers ? { headers: [...route.request.headers] } : {}),
		};
	}
	if (route.response !== undefined) meta.response = route.response;
	// Private responses are per-user and must never become cacheable, even if
	// a route sets both flags.
	if (meta.public && typeof route.cacheControl === "string" && route.cacheControl.length > 0) {
		meta.cacheControl = route.cacheControl;
	}
	return meta;
}

/**
 * HTTP methods that carry a request body. Everything else (GET, HEAD, DELETE)
 * takes its route input from the URL query string.
 */
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

/**
 * Body budget for a plugin route that does not declare `request.body`. Such
 * routes take any JSON their input schema accepts, including base64 file
 * payloads (the forms plugin sends each file of up to 10 MiB this way), so the
 * budget sits well above the declared-route cap.
 */
export const UNDECLARED_PLUGIN_ROUTE_BODY_BYTES = 100 * 1024 * 1024;

/**
 * Parse a plugin route's input from the request, by method.
 *
 * Body methods (POST/PUT/PATCH) parse the JSON body, within
 * `UNDECLARED_PLUGIN_ROUTE_BODY_BYTES`. Bodyless methods (GET/HEAD/DELETE)
 * have no body, so parse the query string into an object instead. Repeated
 * keys (`?tag=a&tag=b`) become an array so array schemas work; a single key
 * stays a scalar.
 */
export async function parseRouteInput(
	request: Request,
	declaration?: PluginRouteRequest,
): Promise<unknown> {
	if (declaration) return parseDeclaredPluginRouteInput(request, declaration);
	if (BODY_METHODS.has(request.method.toUpperCase())) {
		let text: string;
		try {
			text = await readRequestText(request, UNDECLARED_PLUGIN_ROUTE_BODY_BYTES);
		} catch (error) {
			if (error instanceof BodyTooLargeError) {
				throw new PluginRouteRequestError(
					`Plugin route request body exceeds ${UNDECLARED_PLUGIN_ROUTE_BODY_BYTES} bytes`,
					413,
				);
			}
			return undefined;
		}
		try {
			return JSON.parse(text);
		} catch {
			// No body or not JSON
			return undefined;
		}
	}

	const params = new URL(request.url).searchParams;
	const input: Record<string, string | string[]> = {};
	for (const key of new Set(params.keys())) {
		const values = params.getAll(key);
		input[key] = values.length > 1 ? values : values[0];
	}
	return input;
}

/**
 * Result from a route invocation
 */
export interface RouteResult<T = unknown> {
	success: boolean;
	data?: T;
	error?: {
		code: string;
		message: string;
		details?: unknown;
	};
	status: number;
}

/**
 * Host-side user shape accepted when dispatching a plugin route. Structurally
 * matches `User` from `@emdash-cms/auth` so hosts can pass `locals.user`
 * directly without the plugin layer depending on the auth package.
 */
export interface RouteCallerInput {
	id: string;
	email: string;
	name: string | null;
	role: number;
	createdAt: Date | string;
}

/**
 * Convert the host's authenticated user into the read-only `UserInfo` shape
 * exposed to plugins as `ctx.user`. Strips sensitive/irrelevant fields and
 * keeps the value structured-clone-safe for sandboxed plugins.
 */
export function toRouteCallerInfo(user: RouteCallerInput): UserInfo {
	return {
		id: user.id,
		email: user.email,
		name: user.name,
		role: user.role,
		createdAt: typeof user.createdAt === "string" ? user.createdAt : user.createdAt.toISOString(),
	};
}

/**
 * Route invocation options
 */
export interface InvokeRouteOptions {
	/** The original request */
	request: Request;
	/** Request body (already parsed) */
	body?: unknown;
	/**
	 * Authenticated caller resolved by the host, exposed to the handler as
	 * `ctx.user`. Undefined for public routes and unbound machine tokens.
	 */
	user?: UserInfo;
	/** Host-attested context for a validated Block Kit request. */
	ui?: PluginUiContext;
}

/**
 * Route handler for a plugin
 */
export class PluginRouteHandler {
	private contextFactory: PluginContextFactory;
	private plugin: ResolvedPlugin;
	private trustedProxyHeaders: string[];

	constructor(plugin: ResolvedPlugin, factoryOptions: PluginContextFactoryOptions) {
		this.plugin = plugin;
		this.contextFactory = new PluginContextFactory(factoryOptions);
		this.trustedProxyHeaders = factoryOptions.trustedProxyHeaders ?? [];
	}

	/**
	 * Invoke a route by name
	 */
	async invoke(routeName: string, options: InvokeRouteOptions): Promise<RouteResult> {
		const route = this.plugin.routes[routeName];

		if (!route) {
			return {
				success: false,
				error: {
					code: "ROUTE_NOT_FOUND",
					message: `Route "${routeName}" not found in plugin "${this.plugin.id}"`,
				},
				status: 404,
			};
		}

		// Validate input if schema is provided
		let validatedInput: unknown;
		if (route.input) {
			const parseResult = route.input.safeParse(options.body);
			if (!parseResult.success) {
				return {
					success: false,
					error: {
						code: "VALIDATION_ERROR",
						message: "Invalid request body",
						details: z.formatError(parseResult.error),
					},
					status: 400,
				};
			}
			validatedInput = parseResult.data;
		} else {
			validatedInput = options.body;
		}

		// Create route context
		const baseContext = this.contextFactory.createContext(this.plugin);
		const routeContext: RouteContext = {
			...baseContext,
			input: validatedInput,
			// The body is already parsed into `input`; guard `ctx.request`'s
			// body-reading methods so a re-read fails with an actionable message.
			// Metadata extraction uses the original request (headers only).
			request: guardConsumedRequestBody(options.request),
			requestMeta: extractRequestMeta(options.request, this.trustedProxyHeaders),
			user: options.user,
			ui: options.ui,
		};

		// Execute handler
		try {
			const result = await route.handler(routeContext);
			return {
				success: true,
				data: result,
				status: 200,
			};
		} catch (error) {
			if (error instanceof SiteWriteBlockedError) {
				return {
					success: false,
					error: { code: error.code, message: error.message },
					status: error.status,
				};
			}
			// Handle known error types
			if (isPluginRouteError(error)) {
				return {
					success: false,
					error: {
						code: error.code,
						message: error.message,
						details: error.details,
					},
					status: error.status,
				};
			}

			const readOnly = readOnlyGuardBlockedError(error);
			if (readOnly) {
				return {
					success: false,
					error: { code: readOnly.code, message: readOnly.message },
					status: readOnly.status,
				};
			}

			// Unknown error -- log internally, return generic message
			console.error(`[plugin:${this.plugin.id}] Route handler failed:`, error);
			return {
				success: false,
				error: {
					code: "INTERNAL_ERROR",
					message: "An internal error occurred",
				},
				status: 500,
			};
		}
	}

	/**
	 * Get all route names
	 */
	getRouteNames(): string[] {
		return Object.keys(this.plugin.routes);
	}

	/**
	 * Check if a route exists
	 */
	hasRoute(name: string): boolean {
		return name in this.plugin.routes;
	}

	/**
	 * Get route metadata without invoking the handler.
	 * Returns null if the route doesn't exist.
	 */
	getRouteMeta(name: string): RouteMeta | null {
		const route: PluginRoute | undefined = this.plugin.routes[name];
		if (!route) return null;
		return buildRouteMeta(route);
	}
}

/**
 * Registry for all plugin route handlers
 */
export class PluginRouteRegistry {
	private handlers: Map<string, PluginRouteHandler> = new Map();

	constructor(private factoryOptions: PluginContextFactoryOptions) {}

	/**
	 * Register a plugin's routes
	 */
	register(plugin: ResolvedPlugin): void {
		const handler = new PluginRouteHandler(plugin, this.factoryOptions);
		this.handlers.set(plugin.id, handler);
	}

	/**
	 * Unregister a plugin's routes
	 */
	unregister(pluginId: string): void {
		this.handlers.delete(pluginId);
	}

	/**
	 * Invoke a plugin route
	 */
	async invoke(
		pluginId: string,
		routeName: string,
		options: InvokeRouteOptions,
	): Promise<RouteResult> {
		const handler = this.handlers.get(pluginId);

		if (!handler) {
			return {
				success: false,
				error: {
					code: "PLUGIN_NOT_FOUND",
					message: `Plugin "${pluginId}" not found`,
				},
				status: 404,
			};
		}

		return handler.invoke(routeName, options);
	}

	/**
	 * Get all registered plugin IDs
	 */
	getPluginIds(): string[] {
		return [...this.handlers.keys()];
	}

	/**
	 * Get routes for a plugin
	 */
	getRoutes(pluginId: string): string[] {
		return this.handlers.get(pluginId)?.getRouteNames() ?? [];
	}

	/**
	 * Get route metadata for a specific plugin route.
	 * Returns null if the plugin or route doesn't exist.
	 */
	getRouteMeta(pluginId: string, routeName: string): RouteMeta | null {
		const handler = this.handlers.get(pluginId);
		if (!handler) return null;
		return handler.getRouteMeta(routeName);
	}
}

/**
 * Create a route registry
 */
export function createRouteRegistry(
	factoryOptions: PluginContextFactoryOptions,
): PluginRouteRegistry {
	return new PluginRouteRegistry(factoryOptions);
}
