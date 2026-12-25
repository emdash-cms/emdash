export {
	EDITORIAL_CONTEXT_MAX_LENGTH,
	EDITORIAL_QUOTE_MAX_LENGTH,
	blockText,
	createTextAnchor,
	locateQuote,
	posToTextOffset,
	resolveAnchor,
	sameAnchor,
	textOffsetToPos,
} from "@emdash-cms/internal-utils/editorial-anchors";

export type {
	EditorialAnchor,
	EditorialTextAnchor,
	InlineNodeLike,
	QuoteLookup,
	ResolvedAnchor,
	TextblockLike,
} from "@emdash-cms/internal-utils/editorial-anchors";
