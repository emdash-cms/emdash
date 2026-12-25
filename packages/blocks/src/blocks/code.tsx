import type { CodeBlock } from "../types.js";

export function CodeBlockComponent({ block }: { block: CodeBlock }) {
	return (
		<pre
			dir="ltr"
			className="m-0 max-w-full min-w-0 overflow-x-auto rounded-md border border-kumo-fill bg-kumo-base p-2.5 font-mono text-sm leading-[20px] text-kumo-subtle"
		>
			{block.code}
		</pre>
	);
}
