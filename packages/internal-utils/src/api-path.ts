/**
 * Builds URL paths in which every interpolated value occupies exactly one path segment.
 *
 * ```ts
 * apiPath`/_emdash/api/content/${collection}/${id}`
 * withQuery(apiPath`/_emdash/api/media`, { cursor, limit: 50 })
 * apiPath`/_emdash/api/plugins/${pluginId}/${pathSegments(route)}`
 * upstreamPath`/api/v1/plugins/${pluginId}`
 * ```
 *
 * The literal text of the template is kept as written, and an interpolated `ApiPath` is
 * inserted as it is, which is how a base path constant or a multi-segment tail joins a path.
 * Each interpolated string or number is percent-encoded as one segment, so `/`, `?`, `#` and
 * `%` cannot change the shape of the path.
 *
 * `apiPath` and `pathSegments` build paths to EmDash's own routes. `upstreamPath` and
 * `upstreamSegments` build URLs sent to other services, and encode each value exactly as
 * `encodeURIComponent` does.
 *
 * A segment that is empty, `.` or `..`, or that contains a backslash, a control character or
 * an unpaired surrogate, throws a `TypeError` with either encoding: URL parsers collapse dot
 * segments even when percent-encoded, and treat a backslash as a separator in some contexts.
 * Numbers must be finite.
 */

/** A path whose interpolated values are each encoded as exactly one segment. */
class EncodedPath {
	readonly #value: string;

	constructor(value: string) {
		this.#value = value;
	}

	static is(value: unknown): value is EncodedPath {
		return typeof value === "object" && value !== null && #value in value;
	}

	toString(): string {
		return this.#value;
	}

	toJSON(): string {
		return this.#value;
	}
}

export type ApiPath = EncodedPath;

export type ApiPathValue = string | number | ApiPath;

export type QueryValue = string | number | boolean | null | undefined;

export type QueryInit =
	| URLSearchParams
	| Readonly<Record<string, QueryValue | readonly QueryValue[]>>;

/** Whether `value` was built by this module. */
export function isApiPath(value: unknown): value is ApiPath {
	return EncodedPath.is(value);
}

// oxlint-disable-next-line no-control-regex -- control characters are what this rejects
const FORBIDDEN_SEGMENT_CHARACTER = /[\\\u0000-\u001F\u007F-\u009F]/;
/**
 * Escapes encodeURIComponent emits for characters that are valid unencoded in a segment.
 * Astro decodes request paths with `decodeURI`, which leaves these escapes in route params,
 * so encoding them would change the value an existing route receives.
 */
const SEGMENT_SAFE_ESCAPE = /%(?:24|26|2B|2C|3A|3B|3D|40)/g;

function checkedSegment(value: string | number): string {
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new TypeError("Path segment number must be finite");
		return String(value);
	}
	if (typeof value !== "string") {
		throw new TypeError("Path segment must be a string or number");
	}
	if (value === "" || value === "." || value === "..") {
		throw new TypeError('Path segment must not be empty, "." or ".."');
	}
	if (FORBIDDEN_SEGMENT_CHARACTER.test(value)) {
		throw new TypeError("Path segment must not contain a backslash or control character");
	}
	return value;
}

function encodeComponent(segment: string): string {
	try {
		return encodeURIComponent(segment);
	} catch {
		throw new TypeError("Path segment must not contain an unpaired surrogate");
	}
}

/**
 * Percent-encodes `value` as one segment of a path to an EmDash route, keeping the
 * characters RFC 3986 allows in a segment (letters, digits, `-._~!$&'()*+,;=:@`).
 *
 * @throws TypeError if the value cannot be represented as one segment.
 */
export function encodePathSegment(value: string | number): string {
	return encodeComponent(checkedSegment(value)).replace(SEGMENT_SAFE_ESCAPE, decodeURIComponent);
}

/**
 * Percent-encodes `value` as one segment of a URL sent to another service, exactly as
 * `encodeURIComponent` does.
 *
 * @throws TypeError if the value cannot be represented as one segment.
 */
export function encodeUpstreamSegment(value: string | number): string {
	return encodeComponent(checkedSegment(value));
}

function isTemplateStrings(strings: unknown, valueCount: number): boolean {
	if (!Array.isArray(strings) || !Object.isFrozen(strings)) return false;
	const raw: unknown = Reflect.get(strings, "raw");
	return strings.length === valueCount + 1 && Array.isArray(raw) && Object.isFrozen(raw);
}

function pathTag(encode: (value: string | number) => string) {
	return (strings: TemplateStringsArray, ...values: ApiPathValue[]): ApiPath => {
		if (!isTemplateStrings(strings, values.length)) {
			throw new TypeError("API paths must be built with a tagged template literal");
		}
		let path = strings[0]!;
		for (let index = 0; index < values.length; index++) {
			const value = values[index]!;
			path += isApiPath(value) ? value.toString() : encode(value);
			path += strings[index + 1]!;
		}
		return new EncodedPath(path);
	};
}

/** Tagged template for paths to EmDash routes; see `encodePathSegment`. */
export const apiPath = pathTag(encodePathSegment);

/** Tagged template for URLs sent to other services; see `encodeUpstreamSegment`. */
export const upstreamPath = pathTag(encodeUpstreamSegment);

function segments(value: string, encode: (segment: string) => string): ApiPath {
	if (typeof value !== "string" || value === "") {
		throw new TypeError("Path must be a non-empty string");
	}
	return new EncodedPath(
		value
			.split("/")
			.map((segment) => (segment === "" ? "" : encode(segment)))
			.join("/"),
	);
}

/**
 * Encodes a `/`-separated value as several segments of a path to an EmDash route, for routes
 * with a catch-all tail. Empty segments are kept; other segments are validated and encoded as
 * `encodePathSegment` does, so the value cannot contain a `.` or `..` segment.
 */
export function pathSegments(value: string): ApiPath {
	return segments(value, encodePathSegment);
}

/** `pathSegments` for URLs sent to other services; see `encodeUpstreamSegment`. */
export function upstreamSegments(value: string): ApiPath {
	return segments(value, encodeUpstreamSegment);
}

/**
 * Appends query parameters to `path`. Parameters whose value is `null` or `undefined` are
 * left out; an array adds the parameter once per element.
 */
export function withQuery(path: ApiPath, query: QueryInit): ApiPath {
	const params = new URLSearchParams();
	if (query instanceof URLSearchParams) {
		for (const [key, value] of query) params.append(key, value);
	} else {
		for (const [key, entry] of Object.entries(query)) {
			const values = Array.isArray(entry) ? entry : [entry];
			for (const value of values) {
				if (value !== null && value !== undefined) params.append(key, String(value));
			}
		}
	}
	const search = params.toString();
	if (!search) return path;
	const base = path.toString();
	return new EncodedPath(`${base}${base.includes("?") ? "&" : "?"}${search}`);
}

/**
 * Runs `build` for a display URL built from stored data, returning `undefined` instead of
 * throwing when a value cannot be represented, so rendering never fails on it.
 */
export function tryPath(build: () => ApiPath): string | undefined {
	try {
		return build().toString();
	} catch (error) {
		if (error instanceof TypeError) return undefined;
		throw error;
	}
}
