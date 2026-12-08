import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

const UNNAMED = msg`Unnamed user`;

/** The name a room participant goes by: theirs, or a generic label when they have none. */
export function presenceName(name: string): string {
	return name || i18n._(UNNAMED);
}
