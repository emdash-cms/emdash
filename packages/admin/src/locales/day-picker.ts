import { format } from "date-fns";
import type { labelGridcell } from "react-day-picker";
import type { DayPickerLocale } from "react-day-picker/locale";
import { enUS } from "react-day-picker/locale/en-US";

const months = [
	"जनवरी",
	"फेब्रुअरी",
	"मार्च",
	"अप्रिल",
	"मे",
	"जुन",
	"जुलाई",
	"अगस्ट",
	"सेप्टेम्बर",
	"अक्टोबर",
	"नोभेम्बर",
	"डिसेम्बर",
] as const;
const weekdays = ["आइतबार", "सोमबार", "मङ्गलबार", "बुधबार", "बिहीबार", "शुक्रबार", "शनिबार"] as const;
const shortWeekdays = ["आइत", "सोम", "मङ्गल", "बुध", "बिही", "शुक्र", "शनि"] as const;
const narrowWeekdays = ["आ", "सो", "म", "बु", "बि", "शु", "श"] as const;
const periods = {
	am: "पूर्वाह्न",
	pm: "अपराह्न",
	midnight: "मध्यरात",
	noon: "मध्याह्न",
	morning: "बिहान",
	afternoon: "दिउँसो",
	evening: "साँझ",
	night: "राति",
};

const labelDay: typeof labelGridcell = (date, modifiers, options, dateLib) => {
	const day = dateLib?.format(date, "PPPP") ?? format(date, "PPPP", { ...options, locale: ne });
	return modifiers?.today ? `आज, ${day}` : day;
};

// Keep the Gregorian dates used for scheduling and localize their display.
export const ne: DayPickerLocale = {
	...enUS,
	code: "ne",
	localize: {
		...enUS.localize,
		month: (month) => months[month],
		day: (day, options) => {
			switch (options?.width) {
				case "narrow":
					return narrowWeekdays[day];
				case "short":
				case "abbreviated":
					return shortWeekdays[day];
				default:
					return weekdays[day];
			}
		},
		dayPeriod: (period) => periods[period],
		ordinalNumber: (number) => String(number),
	},
	formatLong: {
		...enUS.formatLong,
		date: ({ width }) => {
			if (width === "short") return "yyyy/MM/dd";
			if (width === "medium" || width === "long") return "y MMMM d";
			return "y MMMM d, EEEE";
		},
		dateTime: () => "{{date}}, {{time}}",
	},
	labels: {
		labelDayButton: (date, modifiers, options, dateLib) => {
			const label = labelDay(date, modifiers, options, dateLib);
			return modifiers.selected ? `${label}, चयन गरिएको` : label;
		},
		labelGridcell: labelDay,
		labelMonthDropdown: "महिना छान्नुहोस्",
		labelYearDropdown: "वर्ष छान्नुहोस्",
		labelNext: "अर्को महिनामा जानुहोस्",
		labelPrevious: "अघिल्लो महिनामा जानुहोस्",
		labelNav: "पात्रो नेभिगेसन",
		labelWeekNumber: (week) => `हप्ता ${week}`,
		labelWeekNumberHeader: "हप्ता नम्बर",
	},
};
