import { Button, DatePicker, Input, LayerDialog, Select, Text } from "@cloudflare/kumo";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { CalendarX, Globe, PencilSimple } from "@phosphor-icons/react";
import * as React from "react";

import { guardUnsavedInput } from "../lib/dialog-form.js";
import {
	getPublishingTimeZone,
	nextPublishingScheduleSlot,
	publishingFieldsMatchInstant,
	publishingInstantToLocalFields,
	resolvePublishingLocalDateTime,
	serializeFuturePublishingDateTime,
	type PublishingDateTimeError,
	type PublishingDateTimeFields as PublishingDateTimeValues,
} from "../lib/publishing-datetime.js";
import { isolate } from "../lib/utils.js";
import { getLocaleDir } from "../locales/config.js";
import { useDateLocale } from "../locales/date-locale.js";
import { DialogError, getMutationError } from "./DialogError.js";

interface PublishingDateTimeFieldsProps {
	date: Date | undefined;
	time: string;
	disabled?: boolean;
	restrictToFuture?: boolean;
	dateAriaLabel: string;
	/** A new object on every failed save, so focus returns to the field even when the reason repeats. */
	invalid?: { reason: PublishingDateTimeError } | null;
	onDateChange: (date: Date | undefined) => void;
	onTimeChange: (time: string) => void;
}

const VALIDATION_MESSAGES: Record<PublishingDateTimeError, MessageDescriptor> = {
	"missing-date": msg`Choose a date`,
	"invalid-date": msg`Choose a valid date`,
	"missing-time": msg`Enter a time`,
	"invalid-time": msg`Enter a valid time`,
	past: msg`Choose a time in the future`,
	"nonexistent-time": msg`That time does not exist in your time zone`,
};

function getLocalToday(): Date {
	const now = new Date();
	return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

type DayPeriod = "am" | "pm";

interface TimeParts {
	hour: string;
	minute: string;
	period: DayPeriod;
}

const TIME_VALUE_PATTERN = /^(?<hour>\d{2}):(?<minute>\d{2})$/;

function numericTimePart(value: string): string {
	return value
		.replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
		.replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
		.replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
		.replace(/[\u0e50-\u0e59]/g, (digit) => String(digit.charCodeAt(0) - 0x0e50))
		.replace(/\D/g, "")
		.slice(0, 2);
}

function uses12HourClock(locale: string): boolean {
	const hourCycle = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions()
		.hourCycle;
	return hourCycle === "h11" || hourCycle === "h12";
}

function dayPeriodLabel(locale: string, hour: number, fallback: string): string {
	return (
		new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true })
			.formatToParts(new Date(2020, 0, 1, hour))
			.find(({ type }) => type === "dayPeriod")?.value ?? fallback
	);
}

function timePartsFromValue(value: string, use12HourClock: boolean): TimeParts {
	const match = TIME_VALUE_PATTERN.exec(value);
	if (!match?.groups) return { hour: "", minute: "", period: "am" };
	const { hour = "", minute = "" } = match.groups;
	const hour24 = Number(hour);
	if (hour24 > 23 || Number(minute) > 59) {
		return { hour: "", minute: "", period: "am" };
	}
	return {
		hour: String(use12HourClock ? hour24 % 12 || 12 : hour24).padStart(2, "0"),
		minute,
		period: hour24 >= 12 ? "pm" : "am",
	};
}

function timeValueFromParts(parts: TimeParts, use12HourClock: boolean): string {
	if (!parts.hour || !parts.minute) return "";
	const hour = Number(parts.hour);
	const minute = Number(parts.minute);
	if (minute > 59 || (use12HourClock ? hour < 1 || hour > 12 : hour > 23)) return "";
	const hour24 = use12HourClock ? (hour % 12) + (parts.period === "pm" ? 12 : 0) : hour;
	return `${String(hour24).padStart(2, "0")}:${parts.minute.padStart(2, "0")}`;
}

export function PublishingDateTimeFields({
	date,
	time,
	disabled,
	restrictToFuture,
	dateAriaLabel,
	invalid,
	onDateChange,
	onTimeChange,
}: PublishingDateTimeFieldsProps) {
	const { i18n, t } = useLingui();
	const dateLocale = useDateLocale();
	const today = getLocalToday();
	const [month, setMonth] = React.useState(date ?? today);
	React.useEffect(() => {
		setMonth(date ?? getLocalToday());
	}, [date]);
	const resolved = resolvePublishingLocalDateTime(date, time);
	const zoneDate = resolved.success ? resolved.date : (date ?? new Date());
	const { timeZone, shortName } = getPublishingTimeZone(zoneDate, i18n.locale);
	const zoneDetails = timeZone ? (shortName ? `${timeZone} (${shortName})` : timeZone) : null;
	const zoneValue = zoneDetails ?? t`Local time`;
	const use12HourClock = React.useMemo(() => uses12HourClock(i18n.locale), [i18n.locale]);
	const periodItems = React.useMemo(
		() => [
			{ value: "am" as const, label: dayPeriodLabel(i18n.locale, 9, "AM") },
			{ value: "pm" as const, label: dayPeriodLabel(i18n.locale, 13, "PM") },
		],
		[i18n.locale],
	);
	const [timeParts, setTimeParts] = React.useState(() => timePartsFromValue(time, use12HourClock));
	const minuteInputRef = React.useRef<HTMLInputElement>(null);
	const lastEmittedValueRef = React.useRef<string | null>(null);
	const lastCompleteTimeRef = React.useRef(time);
	if (time) lastCompleteTimeRef.current = time;
	const previousHourCycleRef = React.useRef(use12HourClock);
	React.useEffect(() => {
		const hourCycleChanged = previousHourCycleRef.current !== use12HourClock;
		previousHourCycleRef.current = use12HourClock;
		if (!hourCycleChanged && lastEmittedValueRef.current === time) {
			lastEmittedValueRef.current = null;
			return;
		}
		lastEmittedValueRef.current = null;
		setTimeParts(timePartsFromValue(time, use12HourClock));
	}, [time, use12HourClock]);
	const updateTimeParts = (nextParts: TimeParts) => {
		setTimeParts(nextParts);
		const nextValue = timeValueFromParts(nextParts, use12HourClock);
		lastEmittedValueRef.current = nextValue;
		onTimeChange(nextValue);
	};
	const restoreTimePart = (part: "hour" | "minute") => {
		const restored = timePartsFromValue(lastCompleteTimeRef.current, use12HourClock)[part];
		if (restored) updateTimeParts({ ...timeParts, [part]: restored });
	};
	const updateHour = (value: string) => {
		let hour = numericTimePart(value);
		if (hour.length === 1 && Number(hour) > (use12HourClock ? 1 : 2)) hour = `0${hour}`;
		if (
			hour.length === 2 &&
			(use12HourClock ? Number(hour) < 1 || Number(hour) > 12 : Number(hour) > 23)
		) {
			return;
		}
		updateTimeParts({ ...timeParts, hour });
		if (hour.length === 2) {
			minuteInputRef.current?.focus();
			minuteInputRef.current?.select();
		}
	};
	const updateMinute = (value: string) => {
		const minute = numericTimePart(value);
		if (minute.length === 2 && Number(minute) > 59) return;
		updateTimeParts({ ...timeParts, minute });
	};
	const errorId = React.useId();
	const timeGroupRef = React.useRef<HTMLDivElement>(null);
	const timeInvalid = invalid ? !invalid.reason.endsWith("-date") : false;
	const flagBothParts = Boolean(timeParts.hour && timeParts.minute);
	const hourInvalid = timeInvalid && (flagBothParts || !timeParts.hour);
	const minuteInvalid = timeInvalid && (flagBothParts || !timeParts.minute);
	React.useEffect(() => {
		if (!invalid) return;
		timeGroupRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
	}, [invalid]);

	const errorText = invalid ? t(VALIDATION_MESSAGES[invalid.reason]) : null;
	return (
		<div className="grid gap-5">
			<DatePicker
				mode="single"
				required
				fixedWeeks
				selected={date}
				month={month}
				onMonthChange={setMonth}
				onChange={onDateChange}
				disabled={disabled ? true : restrictToFuture ? { before: today } : undefined}
				locale={dateLocale}
				dir={getLocaleDir(i18n.locale)}
				aria-label={dateAriaLabel}
				className="w-full [--cell-width:calc(100%/7)] [&_.rdp-month]:w-full [&_table]:w-full"
			/>
			<fieldset>
				<Text as="legend" bold DANGEROUS_className="mb-2">
					{t`Time`}
				</Text>
				<div
					ref={timeGroupRef}
					dir="ltr"
					className={
						use12HourClock
							? "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 rtl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_minmax(0,1fr)]"
							: "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2"
					}
				>
					<Input
						aria-label={t`Hour`}
						variant={hourInvalid ? "error" : "default"}
						aria-invalid={hourInvalid || undefined}
						aria-describedby={hourInvalid ? errorId : undefined}
						placeholder="--"
						value={timeParts.hour}
						type="text"
						inputMode="numeric"
						maxLength={2}
						pattern="[0-9]*"
						autoComplete="off"
						onChange={(event) => updateHour(event.target.value)}
						onFocus={(event) => event.currentTarget.select()}
						onBlur={(event) => {
							const hour = numericTimePart(event.currentTarget.value);
							if (hour.length === 1) updateHour(hour.padStart(2, "0"));
							if (!hour) restoreTimePart("hour");
						}}
						disabled={disabled}
						className="w-full tabular-nums"
					/>
					<Text as="span" variant="secondary" DANGEROUS_className="tabular-nums">
						:
					</Text>
					<Input
						ref={minuteInputRef}
						aria-label={t`Minute`}
						variant={minuteInvalid ? "error" : "default"}
						aria-invalid={minuteInvalid || undefined}
						aria-describedby={minuteInvalid ? errorId : undefined}
						placeholder="--"
						value={timeParts.minute}
						type="text"
						inputMode="numeric"
						maxLength={2}
						pattern="[0-9]*"
						autoComplete="off"
						onChange={(event) => updateMinute(event.target.value)}
						onFocus={(event) => event.currentTarget.select()}
						onBlur={(event) => {
							const minute = numericTimePart(event.currentTarget.value);
							if (minute.length === 1) updateMinute(minute.padStart(2, "0"));
							if (!minute) restoreTimePart("minute");
						}}
						disabled={disabled}
						className="w-full tabular-nums"
					/>
					{use12HourClock ? (
						<div dir={getLocaleDir(i18n.locale)} className="rtl:order-first">
							<Select
								aria-label={t`Period`}
								value={timeParts.period}
								onValueChange={(period) => {
									if (period === "am" || period === "pm") {
										updateTimeParts({ ...timeParts, period });
									}
								}}
								items={periodItems}
								disabled={disabled}
								className="w-full"
							/>
						</div>
					) : null}
				</div>
				<Text
					as="p"
					id={errorId}
					role="alert"
					variant="error"
					size="sm"
					DANGEROUS_className="mt-1.5 min-h-lh whitespace-pre-line"
				>
					{errorText}
				</Text>
				<div className="mt-2 flex items-start gap-2 text-kumo-subtle">
					<span className="flex h-lh shrink-0 items-center" aria-hidden="true">
						<Globe className="size-4" />
					</span>
					<Text as="p" variant="secondary" DANGEROUS_className="min-w-0">
						<span className="sr-only">{t`Timezone`}: </span>
						<bdi>{zoneValue}</bdi>
					</Text>
				</div>
			</fieldset>
		</div>
	);
}

export interface PublishingScheduleDialogProps {
	open: boolean;
	entryKey: string;
	scheduledAt?: string | null;
	isLive: boolean;
	isPending?: boolean;
	onOpenChange: (open: boolean) => void;
	onSchedule?: (scheduledAt: string) => void | Promise<void>;
	/** Offers to remove an existing schedule. Omitted when the person can't. */
	onUnschedule?: () => void | Promise<void>;
}

interface PublishingDateTimeDialogContentProps {
	title: string;
	description: string;
	date: Date | undefined;
	time: string;
	pending: boolean;
	/** What the dialog waits for, when it isn't its own save. */
	removing?: boolean;
	restrictToFuture?: boolean;
	dateAriaLabel: string;
	invalid: { reason: PublishingDateTimeError } | null;
	errorMessage: string | null;
	submitLabel: string;
	submitDisabled: boolean;
	onDateChange: (date: Date | undefined) => void;
	onTimeChange: (time: string) => void;
	onSubmit: () => void;
	onRemove?: () => void;
}

/**
 * Starts the dialog that holds `form` on the calendar's chosen day, or on today when there is none.
 * Focusing the day while the popup mounts would make Base UI return focus to it on close instead of
 * the opener, so this waits for Base UI to focus the popup itself.
 */
function startOnChosenDay(form: HTMLFormElement | null) {
	const popup = form?.closest<HTMLElement>('[role="dialog"]');
	if (!popup) return;
	const focusDay = (event: FocusEvent) => {
		popup.removeEventListener("focusin", focusDay);
		if (event.target !== popup) return;
		popup.querySelector<HTMLElement>('[role="grid"] button[tabindex="0"]')?.focus();
	};
	popup.addEventListener("focusin", focusDay);
	return () => popup.removeEventListener("focusin", focusDay);
}

function PublishingDateTimeDialogContent({
	title,
	description,
	date,
	time,
	pending,
	removing = false,
	restrictToFuture,
	dateAriaLabel,
	invalid,
	errorMessage,
	submitLabel,
	submitDisabled,
	onDateChange,
	onTimeChange,
	onSubmit,
	onRemove,
}: PublishingDateTimeDialogContentProps) {
	const { t } = useLingui();
	const formId = React.useId();
	const removeRef = React.useRef<HTMLButtonElement>(null);
	const waitedForRef = React.useRef<"save" | "remove">("save");
	React.useEffect(() => {
		if (pending) waitedForRef.current = removing ? "remove" : "save";
		if (pending || !errorMessage) return;
		// The button was disabled while its request ran, so the focus went to the popup.
		const button =
			waitedForRef.current === "remove"
				? removeRef.current
				: document.querySelector<HTMLButtonElement>(`button[form="${CSS.escape(formId)}"]`);
		button?.focus();
	}, [pending, removing, errorMessage, formId]);

	const handleSubmit = (event: React.FormEvent) => {
		event.preventDefault();
		event.stopPropagation();
		onSubmit();
	};

	return (
		<LayerDialog.Content size="sm">
			<LayerDialog.Title>{title}</LayerDialog.Title>
			<LayerDialog.Description>{description}</LayerDialog.Description>
			<LayerDialog.Body>
				<form ref={startOnChosenDay} id={formId} onSubmit={handleSubmit} noValidate>
					<PublishingDateTimeFields
						date={date}
						time={time}
						disabled={pending}
						restrictToFuture={restrictToFuture}
						dateAriaLabel={dateAriaLabel}
						invalid={invalid}
						onDateChange={onDateChange}
						onTimeChange={onTimeChange}
					/>
					{onRemove && (
						<Button
							ref={removeRef}
							type="button"
							variant="ghost"
							className="relative -mx-2 mt-3 gap-2 px-2 font-normal text-kumo-subtle not-disabled:hover:text-kumo-danger pointer-coarse:after:absolute pointer-coarse:after:-inset-y-1 pointer-coarse:after:inset-x-0"
							icon={<CalendarX className="size-4" aria-hidden="true" />}
							loading={removing}
							disabled={pending}
							onClick={onRemove}
						>
							{t`Remove schedule`}
						</Button>
					)}
					<DialogError message={errorMessage} className="mt-4" />
				</form>
			</LayerDialog.Body>
			<LayerDialog.Actions dismissLabel={t`Cancel`}>
				<LayerDialog.Action
					type="submit"
					form={formId}
					loading={pending && !removing}
					onClick={(event) => {
						event.preventDefault();
						onSubmit();
					}}
					disabled={pending || submitDisabled}
				>
					{submitLabel}
				</LayerDialog.Action>
			</LayerDialog.Actions>
		</LayerDialog.Content>
	);
}

function scheduleFields(scheduledAt: string | null) {
	return scheduledAt ? publishingInstantToLocalFields(scheduledAt) : nextPublishingScheduleSlot();
}

function sameFields(
	fields: PublishingDateTimeValues,
	date: Date | undefined,
	time: string,
): boolean {
	return (
		fields.time === time &&
		fields.date?.getFullYear() === date?.getFullYear() &&
		fields.date?.getMonth() === date?.getMonth() &&
		fields.date?.getDate() === date?.getDate()
	);
}

export function PublishingScheduleDialog({
	open,
	entryKey,
	scheduledAt = null,
	isLive,
	isPending,
	onOpenChange,
	onSchedule,
	onUnschedule,
}: PublishingScheduleDialogProps) {
	const { t } = useLingui();
	const [openedWith, setOpenedWith] = React.useState(() => scheduleFields(scheduledAt));
	const [date, setDate] = React.useState(openedWith.date);
	const [time, setTime] = React.useState(openedWith.time);
	const [invalid, setInvalid] = React.useState<{ reason: PublishingDateTimeError } | null>(null);
	const [mutationError, setMutationError] = React.useState<unknown>(null);
	const [submitting, setSubmitting] = React.useState<"save" | "remove" | null>(null);
	const generationRef = React.useRef(0);
	const contextRef = React.useRef(entryKey);
	const activeSubmissionRef = React.useRef<{ entryKey: string; generation: number } | null>(null);
	contextRef.current = entryKey;
	const pending = Boolean(isPending || submitting);
	// What the dialog opened for, kept while it fades out after a save has given or taken the schedule.
	const [isEditing, setIsEditing] = React.useState(Boolean(scheduledAt));
	const [wasOpen, setWasOpen] = React.useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (open) setIsEditing(Boolean(scheduledAt));
	}

	const reset = React.useCallback(() => {
		const next = scheduleFields(scheduledAt);
		setOpenedWith(next);
		setDate(next.date);
		setTime(next.time);
		setInvalid(null);
		setMutationError(null);
	}, [scheduledAt]);

	React.useEffect(() => {
		generationRef.current++;
		activeSubmissionRef.current = null;
		setSubmitting(null);
		reset();
	}, [entryKey, reset]);

	// Resetting on open rather than only on close also recomputes the suggested slot, which is
	// relative to now, and discards edits that a blur fires while the dialog is closing.
	React.useLayoutEffect(() => {
		if (open) reset();
	}, [open, reset]);

	const clearError = () => {
		setInvalid(null);
		setMutationError(null);
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && pending) return;
		if (!nextOpen) reset();
		onOpenChange(nextOpen);
	};

	const run = async (kind: "save" | "remove", action: () => void | Promise<void>) => {
		if (pending || activeSubmissionRef.current?.entryKey === entryKey) return;
		clearError();
		const generation = ++generationRef.current;
		const submission = { entryKey, generation };
		activeSubmissionRef.current = submission;
		setSubmitting(kind);
		try {
			await action();
			if (contextRef.current === entryKey && generationRef.current === generation) {
				reset();
				onOpenChange(false);
			}
		} catch (error) {
			if (contextRef.current === entryKey && generationRef.current === generation) {
				setMutationError(error);
			}
		} finally {
			if (activeSubmissionRef.current === submission) activeSubmissionRef.current = null;
			if (contextRef.current === entryKey && generationRef.current === generation) {
				setSubmitting(null);
			}
		}
	};

	const submit = () => {
		if (!onSchedule || pending) return;
		const result = serializeFuturePublishingDateTime(date, time);
		if (!result.success) {
			setMutationError(null);
			setInvalid({ reason: result.error });
			return;
		}
		if (isEditing && publishingFieldsMatchInstant(scheduledAt, date, time)) return;

		void run("save", () => onSchedule(result.value));
	};
	const title = isEditing
		? t`Change schedule`
		: isLive
			? t`Schedule changes`
			: t`Schedule publication`;
	const submitLabel = isEditing ? t`Save schedule` : isLive ? t`Schedule changes` : t`Schedule`;

	return (
		<LayerDialog.Root
			open={open}
			{...guardUnsavedInput(!sameFields(openedWith, date, time), handleOpenChange)}
			dismissDisabled={pending}
		>
			<PublishingDateTimeDialogContent
				title={title}
				description={
					isLive
						? t`Choose when the unpublished changes go live.`
						: t`Choose when this entry is published.`
				}
				date={date}
				time={time}
				pending={pending}
				removing={submitting === "remove"}
				restrictToFuture
				dateAriaLabel={t`Schedule date`}
				invalid={invalid}
				errorMessage={getMutationError(mutationError)}
				submitLabel={submitLabel}
				submitDisabled={isEditing && publishingFieldsMatchInstant(scheduledAt, date, time)}
				onDateChange={(nextDate) => {
					setDate(nextDate);
					clearError();
				}}
				onTimeChange={(nextTime) => {
					setTime(nextTime);
					clearError();
				}}
				onSubmit={submit}
				onRemove={isEditing && onUnschedule ? () => void run("remove", onUnschedule) : undefined}
			/>
		</LayerDialog.Root>
	);
}

export interface PublicationDateDialogProps {
	entryKey: string;
	publishedAt: string;
	/** Names the date in the settings row that opens the dialog by default. */
	label?: string;
	formattedValue: string;
	isPending?: boolean;
	onPublishedAtChange: (publishedAt: string) => void | Promise<void>;
	/** A button to open the dialog from instead of the settings row. It shows the date. */
	trigger?: React.ReactElement;
}

export function PublicationDateDialog({
	entryKey,
	publishedAt,
	label,
	formattedValue,
	isPending,
	onPublishedAtChange,
	trigger,
}: PublicationDateDialogProps) {
	const { t } = useLingui();
	const initial = React.useMemo(() => publishingInstantToLocalFields(publishedAt), [publishedAt]);
	const [open, setOpen] = React.useState(false);
	const [date, setDate] = React.useState(initial.date);
	const [time, setTime] = React.useState(initial.time);
	const [invalid, setInvalid] = React.useState<{ reason: PublishingDateTimeError } | null>(null);
	const [mutationError, setMutationError] = React.useState<unknown>(null);
	const [submitting, setSubmitting] = React.useState(false);
	const generationRef = React.useRef(0);
	const contextKey = `${entryKey}:${publishedAt}`;
	const contextRef = React.useRef(contextKey);
	const activeSubmissionRef = React.useRef<{ contextKey: string; generation: number } | null>(null);
	contextRef.current = contextKey;
	const pending = Boolean(isPending || submitting);

	const reset = React.useCallback(() => {
		const next = publishingInstantToLocalFields(publishedAt);
		setDate(next.date);
		setTime(next.time);
		setInvalid(null);
		setMutationError(null);
	}, [publishedAt]);

	React.useEffect(() => {
		generationRef.current++;
		activeSubmissionRef.current = null;
		setSubmitting(false);
		setOpen(false);
		reset();
	}, [contextKey, reset]);

	const clearError = () => {
		setInvalid(null);
		setMutationError(null);
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && pending) return;
		reset();
		setOpen(nextOpen);
	};

	const submit = async () => {
		if (pending || activeSubmissionRef.current?.contextKey === contextKey) return;
		const result = resolvePublishingLocalDateTime(date, time);
		if (!result.success) {
			setMutationError(null);
			setInvalid({ reason: result.error });
			return;
		}
		if (publishingFieldsMatchInstant(publishedAt, date, time)) return;

		clearError();
		const generation = ++generationRef.current;
		const submission = { contextKey, generation };
		activeSubmissionRef.current = submission;
		setSubmitting(true);
		try {
			await onPublishedAtChange(result.value);
			if (contextRef.current === contextKey && generationRef.current === generation) {
				reset();
				setOpen(false);
			}
		} catch (error) {
			if (contextRef.current === contextKey && generationRef.current === generation) {
				setMutationError(error);
			}
		} finally {
			if (activeSubmissionRef.current === submission) activeSubmissionRef.current = null;
			if (contextRef.current === contextKey && generationRef.current === generation) {
				setSubmitting(false);
			}
		}
	};
	return (
		<LayerDialog.Root
			open={open}
			{...guardUnsavedInput(
				!publishingFieldsMatchInstant(publishedAt, date, time),
				handleOpenChange,
			)}
			dismissDisabled={pending}
		>
			<LayerDialog.Trigger
				aria-label={t`Change publication date: ${isolate(formattedValue)}`}
				render={
					trigger ?? (
						<Button
							type="button"
							variant="ghost"
							className="-mx-2 h-9 w-[calc(100%+1rem)] min-w-0 overflow-hidden whitespace-nowrap px-2 py-1.5 font-normal"
						/>
					)
				}
			>
				{trigger ? (
					<time dateTime={publishedAt}>
						<bdi>{formattedValue}</bdi>
					</time>
				) : (
					<span className="flex w-full min-w-0 items-center gap-2">
						<Text
							as="span"
							variant="secondary"
							size="xs"
							truncate
							DANGEROUS_className="flex-1 text-start"
						>
							{label}
						</Text>
						<span className="flex shrink-0 items-center justify-end gap-1.5 whitespace-nowrap text-end">
							<time dateTime={publishedAt}>
								<Text as="span" variant="secondary" size="xs">
									<bdi>{formattedValue}</bdi>
								</Text>
							</time>
							<PencilSimple className="size-3 shrink-0" aria-hidden="true" />
						</span>
					</span>
				)}
			</LayerDialog.Trigger>
			<PublishingDateTimeDialogContent
				title={t`Change publication date`}
				description={t`Choose the date this entry shows as published.`}
				date={date}
				time={time}
				pending={pending}
				dateAriaLabel={t`Publication date`}
				invalid={invalid}
				errorMessage={getMutationError(mutationError)}
				submitLabel={t`Save date`}
				submitDisabled={publishingFieldsMatchInstant(publishedAt, date, time)}
				onDateChange={(nextDate) => {
					setDate(nextDate);
					clearError();
				}}
				onTimeChange={(nextTime) => {
					setTime(nextTime);
					clearError();
				}}
				onSubmit={() => void submit()}
			/>
		</LayerDialog.Root>
	);
}
