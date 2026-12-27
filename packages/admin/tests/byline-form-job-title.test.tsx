import { Toast } from "@cloudflare/kumo";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import "../dist/styles.css";
import type { BylineFormValues } from "../src/components/BylineFormDialog";
import type { BylineSummary } from "../src/lib/api/bylines";
import { render } from "./utils/render.tsx";

vi.mock("@tanstack/react-router", async () => {
	const actual =
		await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
	return {
		...actual,
		useSearch: () => ({ locale: undefined }),
		useNavigate: () => vi.fn(),
	};
});

vi.mock("../src/lib/api/bylines", async () => {
	const actual =
		await vi.importActual<typeof import("../src/lib/api/bylines")>("../src/lib/api/bylines");
	return { ...actual, fetchByline: vi.fn() };
});

vi.mock("../src/lib/api/users", async () => {
	const actual =
		await vi.importActual<typeof import("../src/lib/api/users")>("../src/lib/api/users");
	return {
		...actual,
		fetchUsers: vi.fn().mockResolvedValue({ items: [], nextCursor: undefined }),
	};
});

vi.mock("../src/lib/api/byline-fields", async () => {
	const actual = await vi.importActual<typeof import("../src/lib/api/byline-fields")>(
		"../src/lib/api/byline-fields",
	);
	return { ...actual, listBylineFields: vi.fn().mockResolvedValue({ items: [] }) };
});

const { fetchByline } = await import("../src/lib/api/bylines");
const { BylineFormDialog } = await import("../src/components/BylineFormDialog");

const initialByline: BylineSummary = {
	id: "byline_01",
	slug: "jane-doe",
	displayName: "Jane Doe",
	bio: null,
	avatarMediaId: null,
	websiteUrl: null,
	jobTitle: "Staff Writer",
	userId: null,
	isGuest: true,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	locale: "en",
	translationGroup: null,
	customFields: {},
};

const inheritedProfileLinks = [
	{
		id: "user-github",
		platform: "github",
		value: "jane-doe",
		sameAs: true,
		relMe: true,
	},
];

function TestWrapper({ children }: { children: React.ReactNode }) {
	return <Toast.Provider>{children}</Toast.Provider>;
}

describe("BylineFormDialog", () => {
	it("clears the saved job title and shows it empty when reopened", async () => {
		let savedByline = initialByline;
		vi.mocked(fetchByline).mockImplementation(async () => savedByline);
		const submit = vi.fn(async (values: BylineFormValues) => {
			savedByline = { ...savedByline, jobTitle: values.jobTitle ?? null };
			return savedByline;
		});

		function Harness() {
			const [open, setOpen] = React.useState(true);
			const [byline, setByline] = React.useState(initialByline);
			return (
				<>
					<button type="button" onClick={() => setOpen(true)}>
						Reopen
					</button>
					<BylineFormDialog
						open={open}
						onOpenChange={setOpen}
						bylineId={byline.id}
						byline={byline}
						onSubmit={submit}
						onSaved={(saved) => {
							setByline(saved);
							setOpen(false);
						}}
					/>
				</>
			);
		}

		const screen = await render(<Harness />, { wrapper: TestWrapper });

		await expect.element(screen.getByLabelText("Job title")).toHaveValue("Staff Writer");
		await userEvent.clear(screen.getByLabelText("Job title"));
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
		expect(submit.mock.calls[0]?.[0].jobTitle).toBeNull();

		await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
		await expect.element(screen.getByLabelText("Job title")).toHaveValue("");
	});

	it("does not copy inherited user profile links onto an unlinked byline", async () => {
		const linkedByline = {
			...initialByline,
			userId: "user_01",
			isGuest: false,
			profileLinks: inheritedProfileLinks,
		};
		vi.mocked(fetchByline).mockResolvedValue(linkedByline);
		const submit = vi.fn(async () => linkedByline);

		const screen = await render(
			<BylineFormDialog
				open
				onOpenChange={vi.fn()}
				bylineId={linkedByline.id}
				byline={linkedByline}
				onSubmit={submit}
				onSaved={vi.fn()}
			/>,
			{ wrapper: TestWrapper },
		);

		await userEvent.click(screen.getByRole("switch", { name: "Guest byline" }));
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
		expect(submit.mock.calls[0]?.[0]).toMatchObject({
			userId: null,
			profileLinks: [],
		});
	});
});
