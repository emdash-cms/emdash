import { cn, Tabs } from "@cloudflare/kumo";
import type { MessageDescriptor } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import * as React from "react";
import { flushSync } from "react-dom";

import {
	editorTabOf,
	resolveEditorTabs,
	type EditorSectionId,
	type EditorTabId,
	type ListLayout,
} from "../lib/admin-layout.js";
import { DETAILS_TAB_LABEL, EDITOR_SECTION_LABELS } from "../lib/editor-sections.js";
import { tintRevealed } from "./reveal.js";
import { firstInvalidControl } from "./SettingsPanelToggle.js";

const TAB_LABELS: Record<EditorTabId, MessageDescriptor> = {
	details: DETAILS_TAB_LABEL,
	outline: EDITOR_SECTION_LABELS.outline,
	seo: EDITOR_SECTION_LABELS.seo,
	revisions: EDITOR_SECTION_LABELS.revisions,
};

export interface ContentSettingsSectionProps {
	id: EditorSectionId;
	/** The id of the section's heading, which names it. */
	labelledBy?: string;
	/** Disables the section's controls. Defaults to the `disabled` of `ContentSettingsSections`. */
	disabled?: boolean;
	children: React.ReactNode;
}

/** Bylines positions its Add button against it. */
export function ContentSettingsSection({
	id,
	labelledBy,
	disabled,
	children,
}: ContentSettingsSectionProps) {
	return (
		<section
			className="relative border-t first:border-t-0 bg-kumo-base"
			data-settings-section={id}
			aria-labelledby={labelledBy}
		>
			<fieldset disabled={disabled} className="contents">
				{children}
			</fieldset>
		</section>
	);
}

/** Asks for the tab that holds `section`. Each new `token` opens it once. */
export interface SettingsReveal {
	readonly section: string;
	readonly token: number;
}

/**
 * The tab chosen since `entry` opened, null until someone or a reveal picks one. A reveal's tab is
 * open in the same commit that brings the reveal, so what it holds can take focus right after.
 */
export function useSettingsTab(
	entry: string,
	reveal: SettingsReveal | null,
): [tab: EditorTabId | null, setTab: (tab: EditorTabId) => void] {
	const [choice, setChoice] = React.useState<{ entry: string; tab: EditorTabId } | null>(null);
	const [openedToken, setOpenedToken] = React.useState<number | null>(null);
	if (reveal && reveal.token !== openedToken) {
		setOpenedToken(reveal.token);
		setChoice({ entry, tab: editorTabOf(reveal.section) });
	} else if (choice && choice.entry !== entry) {
		setChoice(null);
	}
	const setTab = React.useCallback((tab: EditorTabId) => setChoice({ entry, tab }), [entry]);
	return [choice?.tab ?? null, setTab];
}

/** These follow the body or fetch, so they wait for their first visit to mount. */
const MOUNTED_ON_FIRST_VISIT: ReadonlySet<EditorTabId> = new Set(["outline", "revisions"]);

const TabShownContext = React.createContext(true);

/** Whether the settings tab around a component is open. A tab stays mounted once it has been. */
export function useSettingsTabShown(): boolean {
	return React.useContext(TabShownContext);
}

/** Names a tab in a tooltip while its label is cut short. */
function titleCutLabel(event: React.PointerEvent<HTMLButtonElement>) {
	const label = event.currentTarget.firstElementChild;
	const cut = label !== null && label.scrollWidth > label.clientWidth;
	event.currentTarget.title = cut ? (label.textContent ?? "") : "";
}

/**
 * Renders the `ContentSettingsSection` children in the user's order, without the ones they hid,
 * in tabs that each scroll on their own. Children only decide which sections this entry has; the
 * order and the tabs come from `admin-layout.ts`, not from their JSX order. Sections in `shown`
 * render even when the user hid them. The parent must be a flex column with a height.
 */
export function ContentSettingsSections({
	layout,
	shown,
	disabled,
	tab,
	onTabSelect,
	onTabShown,
	headerEnd,
	headerBelow,
	footer,
	children,
}: {
	layout: ListLayout;
	shown?: ReadonlySet<string>;
	/** Disables the controls of every section that doesn't set its own `disabled`. */
	disabled?: boolean;
	/** The chosen tab. Null, or a tab this entry doesn't have, opens the first one. */
	tab: EditorTabId | null;
	onTabSelect: (tab: EditorTabId) => void;
	/** Reports the tab that is open. Keep the identity stable. */
	onTabShown?: (tab: EditorTabId) => void;
	/** Shares the tabs' row, such as the phone sheet's close button. */
	headerEnd?: React.ReactNode;
	/** Sits under the tabs' row and stays there whichever tab is open. */
	headerBelow?: React.ReactNode;
	/** Ends the Details tab. */
	footer?: React.ReactNode;
	children: React.ReactNode;
}) {
	const { t } = useLingui();
	const idPrefix = React.useId();
	const sections = React.Children.toArray(children)
		.filter((child): child is React.ReactElement<ContentSettingsSectionProps> =>
			React.isValidElement<ContentSettingsSectionProps>(child),
		)
		.map((element) => ({ id: element.props.id, element }));
	const tabs = resolveEditorTabs(sections, layout, shown);
	const active = tabs.some(({ id }) => id === tab) ? tab! : tabs[0]!.id;
	const tabbed = tabs.length > 1;

	const [visited, setVisited] = React.useState<ReadonlySet<EditorTabId>>(
		() => new Set<EditorTabId>([active]),
	);
	if (!visited.has(active)) setVisited(new Set([...visited, active]));

	React.useEffect(() => onTabShown?.(active), [active, onTabShown]);

	// A browser takes focus from a control it stops drawing without a `focusout`, which a value
	// saved elsewhere waits for before it replaces the one being edited.
	React.useLayoutEffect(() => {
		const focused = document.activeElement;
		if (focused instanceof HTMLElement && focused.closest("[data-settings-tab][hidden]")) {
			focused.blur();
		}
	}, [active]);

	const tabElementId = (id: EditorTabId) => `${idPrefix}-tab-${id}`;
	const panelElementId = (id: EditorTabId) => `${idPrefix}-panel-${id}`;

	return (
		<>
			{(tabbed || headerEnd || headerBelow) && (
				<div className="shrink-0 border-b">
					<div
						className={cn(
							"flex items-center justify-end py-3 ps-4",
							headerEnd ? "gap-1 pe-2" : "pe-4",
						)}
					>
						{tabbed && (
							<Tabs
								variant="segmented"
								value={active}
								onValueChange={(value) => {
									const next = tabs.find(({ id }) => id === value);
									if (next) onTabSelect(next.id);
								}}
								className="flex-1"
								// Long labels share what the short ones leave and are cut to fit, so the strip never
								// scrolls. Kumo's scroll arrows read `scrollLeft` as positive, which it isn't in RTL.
								listClassName="grid grid-flow-col auto-cols-[minmax(0,auto)]"
								tabs={tabs.map(({ id }) => ({
									value: id,
									label: <span className="truncate">{t(TAB_LABELS[id])}</span>,
									className: "min-w-0 justify-center px-0.5",
									render: (
										<button
											type="button"
											id={tabElementId(id)}
											aria-controls={panelElementId(id)}
											onPointerEnter={titleCutLabel}
										/>
									),
								}))}
							/>
						)}
						{headerEnd}
					</div>
					{headerBelow}
				</div>
			)}
			{tabs.map(({ id, sections: members }) => (
				<div
					key={id}
					id={panelElementId(id)}
					data-settings-tab={id}
					role={tabbed ? "tabpanel" : undefined}
					aria-labelledby={tabbed ? tabElementId(id) : undefined}
					hidden={id !== active}
					className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-kumo-base"
					onInvalidCapture={(event) => {
						const control = event.target;
						if (id === active || !(control instanceof Element)) return;
						const form = control.closest("form");
						const first: Element | null = form && firstInvalidControl(form);
						if (first && first !== control) return;
						// The browser focuses the first invalid control right after this event, so its tab
						// has to be on screen by then.
						flushSync(() => onTabSelect(id));
						const field = control.closest<HTMLElement>("[data-editorial-field]");
						if (field) tintRevealed(field, "field");
					}}
				>
					<TabShownContext.Provider value={id === active}>
						{(visited.has(id) || !MOUNTED_ON_FIRST_VISIT.has(id)) &&
							members.map((section) =>
								React.cloneElement(section.element, {
									key: section.id,
									disabled: section.element.props.disabled ?? disabled,
								}),
							)}
						{id === "details" && footer}
					</TabShownContext.Provider>
				</div>
			))}
		</>
	);
}
