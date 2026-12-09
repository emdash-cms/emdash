/**
 * Collects what identifies a failed query into one loggable object: the message,
 * PostgreSQL's `code` and `detail`, the underlying cause and the stack.
 */
export function mediaUsageErrorDetails(error: unknown): unknown {
	if (!(error instanceof Error)) return error;
	return {
		message: error.message,
		...("code" in error && error.code !== undefined ? { code: error.code } : {}),
		...("detail" in error && error.detail !== undefined ? { detail: error.detail } : {}),
		cause: error.cause instanceof Error ? error.cause.message : error.cause,
		stack: error.stack,
	};
}
