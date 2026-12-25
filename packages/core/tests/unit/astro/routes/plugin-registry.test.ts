// @vitest-environment jsdom

import type { AdminAppProps } from "@emdash-cms/admin/internal/app";
import { act, createElement, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type AdminMessages = NonNullable<AdminAppProps["messages"]>;

const DEFAULT_BOOT_ERROR_LABELS = {
	message: "Could not load EmDash. Reload the page to try again.",
	reload: "Reload",
};

const {
	loadMessagesMock,
	loadDateLocaleMock,
	loadPluginAdminsMock,
	adminAppPropsLog,
	i18nMock,
	resetI18nMock,
} = vi.hoisted(() => {
	const listeners = new Set<() => void>();
	const mock = {
		locale: "",
		messages: {} as AdminMessages,
		loadAndActivateCalls: [] as Array<{ locale: string; messages: AdminMessages }>,
		loadAndActivate({ locale, messages }: { locale: string; messages: AdminMessages }) {
			mock.locale = locale;
			mock.messages = messages;
			mock.loadAndActivateCalls.push({ locale, messages });
			for (const listener of listeners) listener();
		},
		on(event: string, listener: () => void) {
			if (event === "change") listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
	return {
		loadMessagesMock: vi.fn<(locale: string) => Promise<AdminMessages>>(),
		loadDateLocaleMock: vi.fn<(locale: string) => Promise<unknown>>(),
		loadPluginAdminsMock: vi.fn<() => Promise<{ pluginAdmins: Record<string, unknown> }>>(),
		adminAppPropsLog: [] as Array<Record<string, unknown>>,
		i18nMock: mock,
		resetI18nMock() {
			mock.locale = "";
			mock.messages = {};
			mock.loadAndActivateCalls.length = 0;
			listeners.clear();
		},
	};
});

vi.mock("@emdash-cms/admin/internal/app", () => ({
	DEFAULT_LOCALE: "en",
	i18n: i18nMock,
	loadMessages: loadMessagesMock,
	loadDateLocale: loadDateLocaleMock,
	Button: ({
		children,
		onClick,
	}: {
		children?: ReactNode;
		onClick?: () => void;
		variant?: string;
	}) => createElement("button", { type: "button", onClick }, children),
	AdminApp: (props: AdminAppProps) => {
		const i18nInitialized = useRef(false);
		adminAppPropsLog.push(props as unknown as Record<string, unknown>);
		if (!i18nInitialized.current && props.locale && props.messages) {
			i18nMock.loadAndActivate({ locale: props.locale, messages: props.messages });
			i18nInitialized.current = true;
		}
		return createElement("div", { "data-testid": "admin-app-mounted" }, props.locale ?? "");
	},
}));

vi.mock("virtual:emdash/admin-loader", () => ({
	loadPluginAdmins: loadPluginAdminsMock,
}));

vi.mock("virtual:emdash/auth-providers", () => ({
	authProviders: {},
}));

const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
actGlobal.IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function importPluginRegistry() {
	vi.resetModules();
	return import("../../../../src/astro/routes/PluginRegistry.js");
}

describe("loadAdminBootCatalog", () => {
	afterEach(() => {
		vi.useRealTimers();
		loadMessagesMock.mockReset();
		loadDateLocaleMock.mockReset();
		loadPluginAdminsMock.mockReset();
		adminAppPropsLog.length = 0;
		resetI18nMock();
	});

	it("returns the requested locale and catalog when loading succeeds", async () => {
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const deCatalog: AdminMessages = { greeting: "Hallo" };
		loadMessagesMock.mockResolvedValueOnce(deCatalog);

		const result = await loadAdminBootCatalog("de");

		expect(result).toEqual({ locale: "de", messages: deCatalog });
		expect(loadMessagesMock).toHaveBeenCalledTimes(1);
		expect(loadMessagesMock).toHaveBeenCalledWith("de");
	});

	it("falls back to English with locale='en' when a non-English locale load rejects", async () => {
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const enCatalog: AdminMessages = { greeting: "Hello" };
		loadMessagesMock.mockRejectedValueOnce(new Error("chunk 404")).mockResolvedValueOnce(enCatalog);

		try {
			const result = await loadAdminBootCatalog("ar");

			expect(result).toEqual({ locale: "en", messages: enCatalog });
			expect(loadMessagesMock).toHaveBeenNthCalledWith(1, "ar");
			expect(loadMessagesMock).toHaveBeenNthCalledWith(2, "en");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("starts English alongside a slow requested catalog and exposes pendingRequested when English arrives first", async () => {
		vi.useFakeTimers();
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const slowAr = deferred<AdminMessages>();
		const enCatalog: AdminMessages = { greeting: "Hello" };
		const arCatalog: AdminMessages = { greeting: "مرحبا" };
		loadMessagesMock.mockReturnValueOnce(slowAr.promise).mockResolvedValueOnce(enCatalog);

		const resultPromise = loadAdminBootCatalog("ar", 500);
		await vi.advanceTimersByTimeAsync(500);
		const result = await resultPromise;

		expect(result.locale).toBe("en");
		expect(result.messages).toEqual(enCatalog);
		expect(result.pendingRequested).toBeDefined();
		expect(loadMessagesMock).toHaveBeenNthCalledWith(1, "ar");
		expect(loadMessagesMock).toHaveBeenNthCalledWith(2, "en");

		slowAr.resolve(arCatalog);
		await expect(result.pendingRequested).resolves.toEqual(arCatalog);
	});

	it("returns the requested locale when it beats the fallback after the delay", async () => {
		vi.useFakeTimers();
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const slowAr = deferred<AdminMessages>();
		const slowEn = deferred<AdminMessages>();
		const arCatalog: AdminMessages = { greeting: "مرحبا" };
		loadMessagesMock.mockReturnValueOnce(slowAr.promise).mockReturnValueOnce(slowEn.promise);

		const resultPromise = loadAdminBootCatalog("ar", 500);
		await vi.advanceTimersByTimeAsync(500);
		expect(loadMessagesMock).toHaveBeenNthCalledWith(2, "en");

		slowAr.resolve(arCatalog);
		const result = await resultPromise;

		expect(result).toEqual({ locale: "ar", messages: arCatalog });
		expect(result.pendingRequested).toBeUndefined();
	});

	it("still resolves with the requested locale if the English fallback fails after the delay", async () => {
		vi.useFakeTimers();
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const slowAr = deferred<AdminMessages>();
		const arCatalog: AdminMessages = { greeting: "مرحبا" };
		loadMessagesMock
			.mockReturnValueOnce(slowAr.promise)
			.mockRejectedValueOnce(new Error("en chunk failed"));

		try {
			const resultPromise = loadAdminBootCatalog("ar", 500);
			await vi.advanceTimersByTimeAsync(500);

			slowAr.resolve(arCatalog);
			const result = await resultPromise;

			expect(result).toEqual({ locale: "ar", messages: arCatalog });
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("does not abort a slow English catalog load after the fallback delay", async () => {
		vi.useFakeTimers();
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const slowEn = deferred<AdminMessages>();
		const enCatalog: AdminMessages = { greeting: "Hello" };
		loadMessagesMock.mockReturnValueOnce(slowEn.promise);

		const resultPromise = loadAdminBootCatalog("en", 500);
		await vi.advanceTimersByTimeAsync(2000);
		expect(loadMessagesMock).toHaveBeenCalledTimes(1);

		slowEn.resolve(enCatalog);
		const result = await resultPromise;

		expect(result).toEqual({ locale: "en", messages: enCatalog });
	});

	it("rejects when both slow requested and English fallback eventually fail", async () => {
		vi.useFakeTimers();
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const slowAr = deferred<AdminMessages>();
		const slowEn = deferred<AdminMessages>();
		loadMessagesMock.mockReturnValueOnce(slowAr.promise).mockReturnValueOnce(slowEn.promise);

		try {
			const resultPromise = loadAdminBootCatalog("ar", 500);
			const assertion = expect(resultPromise).rejects.toThrow(
				'Failed to load admin locale catalog for "ar"',
			);
			await vi.advanceTimersByTimeAsync(500);
			slowAr.reject(new Error("ar network error"));
			slowEn.reject(new Error("en network error"));
			await assertion;
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("rejects without a redundant retry when English itself rejects", async () => {
		const { loadAdminBootCatalog } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		loadMessagesMock.mockRejectedValueOnce(new Error("network offline"));

		try {
			await expect(loadAdminBootCatalog("en")).rejects.toThrow(
				'Failed to load admin locale catalog for "en"',
			);
			expect(loadMessagesMock).toHaveBeenCalledTimes(1);
			expect(loadMessagesMock).toHaveBeenCalledWith("en");
		} finally {
			errorSpy.mockRestore();
		}
	});
});

describe("AdminWrapper boot sequencing", () => {
	let container: HTMLDivElement | undefined;
	let root: Root | undefined;

	afterEach(async () => {
		vi.useRealTimers();
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = undefined;
		}
		container?.remove();
		container = undefined;
		document.getElementById("emdash-boot-loader")?.remove();
		loadMessagesMock.mockReset();
		loadDateLocaleMock.mockReset();
		loadPluginAdminsMock.mockReset();
		adminAppPropsLog.length = 0;
		resetI18nMock();
	});

	it("starts catalog, plugin, and date-locale loads in parallel, keeps AdminApp unmounted while pending, and mounts once both resolve", async () => {
		const { default: AdminWrapper } = await importPluginRegistry();
		const catalogDeferred = deferred<AdminMessages>();
		const pluginsDeferred = deferred<{ pluginAdmins: Record<string, unknown> }>();
		loadMessagesMock.mockReturnValueOnce(catalogDeferred.promise);
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockReturnValueOnce(pluginsDeferred.promise);

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await act(async () => {
			root?.render(
				createElement(AdminWrapper, {
					locale: "de",
					bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
				}),
			);
		});

		expect(loadMessagesMock).toHaveBeenCalledWith("de");
		expect(loadDateLocaleMock).toHaveBeenCalledWith("de");
		expect(loadPluginAdminsMock).toHaveBeenCalledTimes(1);
		expect(adminAppPropsLog).toEqual([]);
		expect(container.querySelector('[data-testid="admin-app-mounted"]')).toBeNull();

		await act(async () => {
			pluginsDeferred.resolve({ pluginAdmins: { demo: {} } });
			await Promise.resolve();
		});
		expect(adminAppPropsLog).toEqual([]);
		expect(container.querySelector('[data-testid="admin-app-mounted"]')).toBeNull();

		await act(async () => {
			catalogDeferred.resolve({ save: "Speichern" });
			await catalogDeferred.promise;
		});
		expect(adminAppPropsLog).toHaveLength(1);
		expect(adminAppPropsLog[0]).toMatchObject({
			locale: "de",
			messages: { save: "Speichern" },
			pluginAdmins: { demo: {} },
		});
		expect(container.querySelector('[data-testid="admin-app-mounted"]')?.textContent).toBe("de");
	});

	it("mounts AdminApp with locale='en' when Arabic catalog fails and English fallback succeeds", async () => {
		const { default: AdminWrapper } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		loadMessagesMock
			.mockRejectedValueOnce(new Error("ar chunk failed"))
			.mockResolvedValueOnce({ publish: "Publish" });
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockResolvedValueOnce({ pluginAdmins: {} });

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		try {
			await act(async () => {
				root?.render(
					createElement(AdminWrapper, {
						locale: "ar",
						bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
					}),
				);
			});

			expect(adminAppPropsLog).toHaveLength(1);
			expect(adminAppPropsLog[0]).toMatchObject({
				locale: "en",
				messages: { publish: "Publish" },
			});
			expect(container.querySelector('[data-testid="admin-app-mounted"]')?.textContent).toBe("en");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("upgrades to the requested locale via i18n without remounting AdminApp when a slow catalog finishes after English fallback", async () => {
		vi.useFakeTimers();
		const { default: AdminWrapper } = await importPluginRegistry();
		const slowAr = deferred<AdminMessages>();
		loadMessagesMock
			.mockReturnValueOnce(slowAr.promise)
			.mockResolvedValueOnce({ publish: "Publish" });
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockResolvedValueOnce({ pluginAdmins: {} });

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await act(async () => {
			root?.render(
				createElement(AdminWrapper, {
					locale: "ar",
					bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
				}),
			);
		});

		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});

		expect(adminAppPropsLog).toHaveLength(1);
		expect(adminAppPropsLog[0]).toMatchObject({
			locale: "en",
			messages: { publish: "Publish" },
		});

		await act(async () => {
			slowAr.resolve({ publish: "نشر" });
			await slowAr.promise;
		});

		// AdminApp was not remounted; i18n switched in place after AdminApp's initial mount.
		expect(adminAppPropsLog).toHaveLength(1);
		expect(i18nMock.loadAndActivateCalls).toEqual([
			{ locale: "en", messages: { publish: "Publish" } },
			{ locale: "ar", messages: { publish: "نشر" } },
		]);
		expect(i18nMock.locale).toBe("ar");
	});

	it("still upgrades to the requested locale when pendingRequested settles before AdminApp mounts", async () => {
		vi.useFakeTimers();
		const { default: AdminWrapper } = await importPluginRegistry();
		const slowAr = deferred<AdminMessages>();
		const slowPlugins = deferred<{ pluginAdmins: Record<string, unknown> }>();
		loadMessagesMock
			.mockReturnValueOnce(slowAr.promise)
			.mockResolvedValueOnce({ publish: "Publish" });
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockReturnValueOnce(slowPlugins.promise);

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await act(async () => {
			root?.render(
				createElement(AdminWrapper, {
					locale: "ar",
					bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
				}),
			);
		});

		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		expect(adminAppPropsLog).toEqual([]);

		await act(async () => {
			slowAr.resolve({ publish: "نشر" });
			await slowAr.promise;
		});

		await act(async () => {
			slowPlugins.resolve({ pluginAdmins: {} });
			await slowPlugins.promise;
		});

		expect(adminAppPropsLog).toHaveLength(1);
		expect(i18nMock.locale).toBe("ar");
		expect(i18nMock.messages).toEqual({ publish: "نشر" });
	});

	it("keeps the mounted English fallback active if the slow requested catalog later rejects", async () => {
		vi.useFakeTimers();
		const { default: AdminWrapper } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const slowAr = deferred<AdminMessages>();
		loadMessagesMock
			.mockReturnValueOnce(slowAr.promise)
			.mockResolvedValueOnce({ publish: "Publish" });
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockResolvedValueOnce({ pluginAdmins: {} });

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		try {
			await act(async () => {
				root?.render(
					createElement(AdminWrapper, {
						locale: "ar",
						bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
					}),
				);
			});

			await act(async () => {
				await vi.advanceTimersByTimeAsync(10_000);
			});
			expect(i18nMock.locale).toBe("en");

			await act(async () => {
				slowAr.reject(new Error("connection reset"));
				await Promise.resolve();
			});

			expect(container.querySelector('[role="alert"]')).toBeNull();
			expect(container.querySelector('[data-testid="admin-app-mounted"]')?.textContent).toBe("en");
			expect(i18nMock.locale).toBe("en");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("does not overwrite a locale the user switched to before the slow requested catalog arrived", async () => {
		vi.useFakeTimers();
		const { default: AdminWrapper } = await importPluginRegistry();
		const slowAr = deferred<AdminMessages>();
		loadMessagesMock
			.mockReturnValueOnce(slowAr.promise)
			.mockResolvedValueOnce({ publish: "Publish" });
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockResolvedValueOnce({ pluginAdmins: {} });

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await act(async () => {
			root?.render(
				createElement(AdminWrapper, {
					locale: "ar",
					bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
				}),
			);
		});

		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});

		expect(i18nMock.locale).toBe("en");

		// Simulate the user manually switching to French while Arabic is still downloading.
		i18nMock.loadAndActivate({ locale: "fr", messages: { publish: "Publier" } });
		i18nMock.loadAndActivateCalls.length = 0;

		await act(async () => {
			slowAr.resolve({ publish: "نشر" });
			await slowAr.promise;
		});

		expect(i18nMock.loadAndActivateCalls).toEqual([]);
		expect(i18nMock.locale).toBe("fr");
	});

	it("shows a localized boot error with reload button and removes the boot loader when both catalogs fail", async () => {
		const { default: AdminWrapper } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		loadMessagesMock
			.mockRejectedValueOnce(new Error("ar chunk failed"))
			.mockRejectedValueOnce(new Error("en chunk failed"));
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockResolvedValueOnce({ pluginAdmins: {} });

		const bootLoader = document.createElement("div");
		bootLoader.id = "emdash-boot-loader";
		document.body.appendChild(bootLoader);

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		try {
			await act(async () => {
				root?.render(
					createElement(AdminWrapper, {
						locale: "ar",
						bootErrorLabels: {
							message: "تعذر تحميل Acme.",
							reload: "إعادة التحميل",
						},
					}),
				);
			});

			expect(adminAppPropsLog).toEqual([]);
			expect(container.querySelector('[data-testid="admin-app-mounted"]')).toBeNull();
			expect(document.getElementById("emdash-boot-loader")).toBeNull();
			const alert = container.querySelector('[role="alert"]');
			expect(alert?.textContent).toContain("تعذر تحميل Acme.");
			expect(alert?.querySelector("button")?.textContent).toBe("إعادة التحميل");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("shows the boot error view immediately when loadPluginAdmins rejects while catalog is still pending", async () => {
		const { default: AdminWrapper } = await importPluginRegistry();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const pendingCatalog = deferred<AdminMessages>();
		loadMessagesMock.mockReturnValueOnce(pendingCatalog.promise);
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockRejectedValueOnce(new Error("plugin chunk failed"));

		const bootLoader = document.createElement("div");
		bootLoader.id = "emdash-boot-loader";
		document.body.appendChild(bootLoader);

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		try {
			await act(async () => {
				root?.render(
					createElement(AdminWrapper, {
						locale: "de",
						bootErrorLabels: {
							message: "Acme konnte nicht geladen werden.",
							reload: "Neu laden",
						},
					}),
				);
			});

			expect(loadPluginAdminsMock).toHaveBeenCalledTimes(1);
			expect(adminAppPropsLog).toEqual([]);
			expect(container.querySelector('[data-testid="admin-app-mounted"]')).toBeNull();
			expect(document.getElementById("emdash-boot-loader")).toBeNull();
			const alert = container.querySelector('[role="alert"]');
			expect(alert?.textContent).toContain("Acme konnte nicht geladen werden.");
			expect(alert?.querySelector("button")?.textContent).toBe("Neu laden");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("unmounts the previous locale while loading a new locale and ignores a stale earlier load", async () => {
		const { default: AdminWrapper } = await importPluginRegistry();
		const enDeferred = deferred<AdminMessages>();
		const arDeferred = deferred<AdminMessages>();
		loadMessagesMock
			.mockReturnValueOnce(enDeferred.promise)
			.mockReturnValueOnce(arDeferred.promise);
		loadDateLocaleMock.mockResolvedValue(undefined);
		loadPluginAdminsMock.mockResolvedValue({ pluginAdmins: {} });

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await act(async () => {
			root?.render(
				createElement(AdminWrapper, {
					locale: "en",
					bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
				}),
			);
		});
		await act(async () => {
			root?.render(
				createElement(AdminWrapper, {
					locale: "ar",
					bootErrorLabels: DEFAULT_BOOT_ERROR_LABELS,
				}),
			);
		});
		expect(container.querySelector('[data-testid="admin-app-mounted"]')).toBeNull();

		await act(async () => {
			arDeferred.resolve({ publish: "نشر" });
			await arDeferred.promise;
		});
		expect(adminAppPropsLog).toHaveLength(1);
		expect(adminAppPropsLog[0]).toMatchObject({
			locale: "ar",
			messages: { publish: "نشر" },
		});
		expect(container.querySelector('[data-testid="admin-app-mounted"]')?.textContent).toBe("ar");

		await act(async () => {
			enDeferred.resolve({ publish: "Publish" });
			await enDeferred.promise;
		});
		expect(adminAppPropsLog).toHaveLength(1);
		expect(container.querySelector('[data-testid="admin-app-mounted"]')?.textContent).toBe("ar");
	});
});
