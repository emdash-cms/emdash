import {
	hasPermission,
	Permissions,
	Role,
	type Permission,
	type RoleLevel,
} from "@emdash-cms/auth";
import { describe, expect, it } from "vitest";

import { GET } from "../../../src/astro/routes/api/auth/me.js";

interface EffectivePermissions {
	customRole: unknown;
	permissions: string[];
	scopedPermissions: unknown;
}

async function effectivePermissionsOf(role: RoleLevel): Promise<EffectivePermissions> {
	const response = await GET({
		locals: { user: { id: "user-1", email: "user@example.com", name: "User", role, data: {} } },
	} as unknown as Parameters<typeof GET>[0]);
	const body = (await response.json()) as { data: EffectivePermissions };
	return body.data;
}

// oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Object.keys widens the keys to string
const PERMISSIONS = Object.keys(Permissions) as Permission[];

describe("GET /_emdash/api/auth/me effective permissions", () => {
	it.each(Object.entries(Role))("list exactly what the level allows a %s", async (_name, role) => {
		const levelAllows = PERMISSIONS.filter((permission) => role >= Permissions[permission]);
		for (const permission of PERMISSIONS) {
			expect({ permission, allowed: hasPermission({ role }, permission) }).toEqual({
				permission,
				allowed: levelAllows.includes(permission),
			});
		}

		const me = await effectivePermissionsOf(role);

		expect(me.permissions.toSorted()).toEqual(levelAllows.toSorted());
		expect(me.customRole).toBeNull();
		expect(me.scopedPermissions).toEqual({ collections: {} });
	});
});
