import { test, expect } from "../fixtures";

const SLOW = process.env.EMDASH_E2E_TARGET === "cloudflare" ? 2 : 1;

test("Ctrl+S saves focused Portable Text and prevents the browser save dialog", async ({
	admin,
	serverInfo,
}) => {
	await admin.devBypassAuth();
	await admin.dismissOnboardingModal();
	await admin.goToEditContent("posts", serverInfo.contentIds.posts[2]!);
	await admin.waitForLoading();

	const editor = admin.page.locator('#field-body [contenteditable="true"]');
	await expect(editor).toBeEditable({ timeout: 15_000 * SLOW });
	await editor.fill("Shortcut reproduction edit");
	await editor.focus();
	await expect(editor).toBeFocused();

	const defaultPrevented = await editor.evaluate((element) => {
		const event = new KeyboardEvent("keydown", {
			key: "s",
			code: "KeyS",
			ctrlKey: true,
			metaKey: false,
			bubbles: true,
			cancelable: true,
		});
		element.dispatchEvent(event);
		return event.defaultPrevented;
	});
	expect(defaultPrevented).toBe(true);
	await expect(admin.page.getByRole("status").filter({ hasText: "Saved" })).toHaveText("Saved");

	await admin.page.reload();
	await admin.waitForLoading();
	await expect(editor).toBeEditable({ timeout: 15_000 * SLOW });
	await expect(editor).toHaveText("Shortcut reproduction edit");
});
