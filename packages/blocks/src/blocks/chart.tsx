import { Chart, ChartPalette, TimeseriesChart } from "@cloudflare/kumo/components/chart";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
	AriaComponent,
	AxisPointerComponent,
	BrushComponent,
	GridComponent,
	ToolboxComponent,
	TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useMemo } from "react";

import type { ChartBlock } from "../types.js";
import { useIsDarkMode } from "../utils.js";

echarts.use([
	BarChart,
	LineChart,
	PieChart,
	AriaComponent,
	AxisPointerComponent,
	BrushComponent,
	GridComponent,
	ToolboxComponent,
	TooltipComponent,
	CanvasRenderer,
]);

// ── Security: HTML-escape untrusted strings before they reach ECharts ────────
// ECharts tooltip renders via innerHTML. Plugin-supplied names/labels must be
// escaped to prevent stored XSS in the admin dashboard.

const RE_AMP = /&/g;
const RE_LT = /</g;
const RE_GT = />/g;
const RE_QUOT = /"/g;
const RE_APOS = /'/g;

function escapeHtml(str: string): string {
	return str
		.replace(RE_AMP, "&amp;")
		.replace(RE_LT, "&lt;")
		.replace(RE_GT, "&gt;")
		.replace(RE_QUOT, "&quot;")
		.replace(RE_APOS, "&#039;");
}

// ── Security: Sanitize custom ECharts options ────────────────────────────────
// Plugin-supplied options are passed to chart.setOption(). ECharts accepts
// formatter strings rendered via innerHTML, tooltip HTML, and graphic elements
// that can execute arbitrary code. We strip dangerous properties and force
// richText tooltip mode to eliminate HTML injection vectors.

/**
 * Keys that accept HTML strings or executable content in ECharts options, or
 * that turn on components registered only for the timeseries chart
 */
const DANGEROUS_KEYS = new Set([
	// Assigning this key would set the prototype of the sanitized copy. Kumo and
	// ECharts read own properties only, so a `tooltip` inherited from it would
	// take the place of the forced one and then be ignored.
	"__proto__",
	"formatter",
	// Kumo's <Chart> renames this key to `formatter` on the root tooltip
	"dangerousHtmlFormatter",
	// Only forceRichTextTooltip() decides how tooltips render. ECharts merges
	// `media[].option` and `options[]` over the base option, so the key is
	// dropped at every depth.
	"renderMode",
	"rich",
	"graphic",
	"axisPointer",
	"toolbox",
	"brush",
	"dataZoom",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

const RE_HTML_TAG = /<[a-z/!]/i;

function containsHtml(v: unknown): boolean {
	return typeof v === "string" && RE_HTML_TAG.test(v);
}

/**
 * ECharts reserves ids that start with a null character for components it
 * creates itself, and discards such a component when it merges `media` or
 * `options` over the base option. A tooltip with one of these ids would lose
 * its forced render mode that way.
 */
function isInternalComponentId(v: unknown): boolean {
	return typeof v === "string" && v.startsWith("\0");
}

/**
 * Deep-clone an ECharts options object, stripping properties that could
 * inject HTML or executable content. Strings containing HTML tags are
 * replaced with escaped versions.
 */
function sanitizeOptions(obj: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(obj)) {
		if (DANGEROUS_KEYS.has(key)) continue;
		if (key === "id" && isInternalComponentId(value)) continue;
		result[key] = sanitizeValue(value);
	}
	return result;
}

function sanitizeValue(value: unknown): unknown {
	if (containsHtml(value)) return escapeHtml(value as string);
	if (Array.isArray(value)) return value.map(sanitizeValue);
	if (isRecord(value)) return sanitizeOptions(value);
	return value;
}

/** Force richText tooltip mode — renders via canvas, not innerHTML */
function forceRichTextTooltip(option: Record<string, unknown>): void {
	if (isRecord(option.tooltip)) {
		option.tooltip.renderMode = "richText";
	} else {
		option.tooltip = { renderMode: "richText" };
	}
}

function TimeseriesChartBlock({ block, isDarkMode }: { block: ChartBlock; isDarkMode: boolean }) {
	const config = block.config;
	if (config.chart_type !== "timeseries") return null;

	const data = useMemo(
		() =>
			config.series.map((s, i) => ({
				name: escapeHtml(s.name),
				data: s.data,
				color: s.color ?? ChartPalette.categorical(i, isDarkMode),
			})),
		[config.series, isDarkMode],
	);

	return (
		<TimeseriesChart
			echarts={echarts}
			isDarkMode={isDarkMode}
			type={config.style}
			data={data}
			xAxisName={config.x_axis_name ? escapeHtml(config.x_axis_name) : undefined}
			yAxisName={config.y_axis_name ? escapeHtml(config.y_axis_name) : undefined}
			height={config.height}
			gradient={config.gradient}
		/>
	);
}

function CustomChartBlock({ block, isDarkMode }: { block: ChartBlock; isDarkMode: boolean }) {
	const config = block.config;
	if (config.chart_type !== "custom") return null;

	const safeOptions = useMemo(() => {
		const sanitized = sanitizeOptions(config.options);
		forceRichTextTooltip(sanitized);
		// ECharts reads a truthy `baseOption` instead of the root option, whatever
		// its type, so it needs the forced tooltip too. One that is not an object
		// (an array has no components) would leave the chart without it.
		if (isRecord(sanitized.baseOption)) {
			forceRichTextTooltip(sanitized.baseOption);
		} else {
			delete sanitized.baseOption;
		}
		return sanitized;
	}, [config.options]);

	return (
		<Chart echarts={echarts} isDarkMode={isDarkMode} options={safeOptions} height={config.height} />
	);
}

export function ChartBlockComponent({ block }: { block: ChartBlock }) {
	const isDarkMode = useIsDarkMode();

	return (
		<div className="rounded-lg border border-kumo-line p-4">
			{block.config.chart_type === "timeseries" ? (
				<TimeseriesChartBlock block={block} isDarkMode={isDarkMode} />
			) : (
				<CustomChartBlock block={block} isDarkMode={isDarkMode} />
			)}
		</div>
	);
}
