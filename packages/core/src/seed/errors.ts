/** Seed data rejected before the apply phase begins. */
export class SeedValidationError extends Error {
	constructor(errors: readonly string[]) {
		super(`Invalid seed file:\n${errors.join("\n")}`);
		this.name = "SeedValidationError";
	}
}
