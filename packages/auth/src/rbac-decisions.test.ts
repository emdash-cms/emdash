import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canActOnOwn, hasPermission, Permissions, type Actor, type Permission } from "./rbac.js";
import { Role } from "./types.js";

/**
 * Which actors each check allows, for every permission. This is fixed data, not
 * derived from `Permissions`: a change here changes who may do what.
 */
const expected: Record<string, Record<string, string[]>> = JSON.parse(
	readFileSync(new URL("./rbac.decisions.json", import.meta.url), "utf8"),
);

const ACTORS: [string, Actor | null][] = [
	["null", null],
	...Object.entries(Role).map(([name, role]): [string, Actor] => [name, { id: "u1", role }]),
];

const OTHER: Permission = "users:manage";

function decisions(
	permission: Permission,
	actorFor: (actor: Actor | null) => Actor | null,
	resource?: { collection?: string },
) {
	const allowed: Record<string, string[]> = {
		hasPermission: [],
		ownEntry: [],
		otherEntry: [],
		unownedEntry: [],
	};
	for (const [name, base] of ACTORS) {
		const actor = actorFor(base);
		if (hasPermission(actor, permission, resource)) allowed.hasPermission!.push(name);
		if (canActOnOwn(actor, "u1", permission, OTHER, resource)) allowed.ownEntry!.push(name);
		if (canActOnOwn(actor, "u2", OTHER, permission, resource)) allowed.otherEntry!.push(name);
		if (canActOnOwn(actor, "", OTHER, permission, resource)) allowed.unownedEntry!.push(name);
	}
	return allowed;
}

describe("permission decisions for the built-in roles", () => {
	const permissions = Object.keys(Permissions) as Permission[];

	it("covers every permission", () => {
		expect(Object.keys(expected).toSorted()).toEqual(permissions.toSorted());
	});

	it.each(permissions)("%s", (permission) => {
		expect(decisions(permission, (actor) => actor)).toEqual(expected[permission]);
	});

	it.each(permissions)("%s ignores the resource and the optional actor fields", (permission) => {
		const withExtras = (actor: Actor | null): Actor | null =>
			actor && { ...actor, tokenScopes: ["content:read"], pluginId: "example" };
		expect(decisions(permission, withExtras, { collection: "posts" })).toEqual(
			expected[permission],
		);
		expect(decisions(permission, (actor) => actor, {})).toEqual(expected[permission]);
	});
});
