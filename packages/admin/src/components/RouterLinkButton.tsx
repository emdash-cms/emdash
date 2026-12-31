/**
 * Router-aware anchor styled as a Kumo button.
 *
 * Wraps TanStack Router's `Link` so it routes client-side, but matches the
 * Kumo `Button` API surface for `variant` / `size` / `shape` / `icon`. Use
 * this anywhere you'd reach for `<Link><Button>...</Button></Link>` (which
 * is invalid HTML — renders `<a><button>`).
 *
 * Inherits TanStack Router's typed `to` / `params` / `search` / `preload`
 * props by spreading them through to the underlying `<Link>`.
 *
 * @example
 * ```tsx
 * <RouterLinkButton to="/settings" variant="ghost" shape="square"
 *   aria-label={t`Back to settings`} icon={<ArrowPrev />} />
 *
 * <RouterLinkButton to="/posts/$id" params={{ id }} variant="primary">
 *   {t`Edit post`}
 * </RouterLinkButton>
 * ```
 *
 * For external links (or anything that needs `target="_blank"`), use Kumo's
 * `LinkButton` directly with `external`.
 */

import { type LinkButtonProps, buttonVariants } from "@cloudflare/kumo";
import { type Icon } from "@phosphor-icons/react";
import { Link, type LinkProps } from "@tanstack/react-router";
import * as React from "react";

import { cn } from "../lib/utils";

type ButtonStyleProps = Pick<LinkButtonProps, "variant" | "size" | "shape" | "icon">;

export type RouterLinkButtonProps = Omit<LinkProps, "children"> &
	ButtonStyleProps & {
		className?: string;
		children?: React.ReactNode;
		onClick?: React.MouseEventHandler<HTMLAnchorElement>;
	};

const EMPHASIS_TOKENS: Partial<Record<NonNullable<ButtonStyleProps["variant"]>, string>> = {
	primary: "var(--color-kumo-brand)",
	destructive: "var(--color-kumo-danger)",
};

// Kumo's own buttons set these variables inline and draw the gradient in an overlay;
// `buttonVariants` alone leaves a primary or destructive link without a background.
function emphasisStyle(token: string) {
	return {
		"--kumo-button-emphasis-ring": `color-mix(in oklch, ${token}, black 10%)`,
		"--kumo-button-emphasis-bg": `color-mix(in oklch, ${token}, white 30%)`,
		"--kumo-button-emphasis-gradient-start": `color-mix(in oklch, ${token}, white 15%)`,
		"--kumo-button-emphasis-gradient-end": token,
	} as React.CSSProperties;
}

// Kumo's Button trims the leading padding beside an icon. It uses physical `pl-*`; these are the
// logical equivalents so the trimmed side follows the icon in RTL.
const ICON_LEADING_PADDING: Record<NonNullable<ButtonStyleProps["size"]>, string> = {
	xs: "ps-1",
	sm: "ps-1.5",
	base: "ps-2.5",
	lg: "ps-3.5",
};

function iconPadding(
	shape: ButtonStyleProps["shape"],
	size: ButtonStyleProps["size"],
	iconNode: React.ReactNode,
	children: React.ReactNode,
) {
	const hasText = React.Children.toArray(children).some((child) => child !== "");
	if ((shape ?? "base") !== "base" || !hasText || iconNode == null) return undefined;
	return ICON_LEADING_PADDING[size ?? "base"];
}

export function RouterLinkButton({
	className,
	variant,
	size,
	shape,
	icon,
	children,
	...linkProps
}: RouterLinkButtonProps) {
	const iconNode = renderIcon(icon);
	const emphasis = variant && EMPHASIS_TOKENS[variant];
	return (
		<Link
			{...(linkProps as LinkProps)}
			{...(emphasis && { style: emphasisStyle(emphasis) })}
			className={cn(
				buttonVariants({ variant, size, shape }),
				iconPadding(shape, size, iconNode, children),
				"flex items-center no-underline!",
				className,
			)}
		>
			{emphasis ? (
				<>
					<span
						aria-hidden="true"
						className="absolute inset-0 rounded-[inherit] bg-linear-to-b from-(--kumo-button-emphasis-gradient-start) to-(--kumo-button-emphasis-gradient-end) shadow-[inset_0_1px_0_0_var(--kumo-button-emphasis-bg)] group-hover:from-(--kumo-button-emphasis-bg)"
					/>
					<span className="relative flex items-center gap-1.5">
						{iconNode}
						{children}
					</span>
				</>
			) : (
				<>
					{iconNode}
					{children}
				</>
			)}
		</Link>
	);
}

function renderIcon(icon: Icon | React.ReactNode | undefined): React.ReactNode {
	if (!icon) return null;
	if (React.isValidElement(icon)) return icon;
	const Comp = icon as React.ComponentType<Record<string, unknown>>;
	return <Comp />;
}
