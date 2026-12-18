/** The space in pixels between the toolbar tray holding `searchbox` and the table below it. */
export function toolbarTableGap(searchbox: Element, table: Element) {
	let toolbar = searchbox;
	while (!toolbar.parentElement!.contains(table)) toolbar = toolbar.parentElement!;
	let list = table;
	while (!list.parentElement!.contains(searchbox)) list = list.parentElement!;
	return list.getBoundingClientRect().top - toolbar.getBoundingClientRect().bottom;
}
