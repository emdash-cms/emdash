/**
 * Setup Wizard - Multi-step first-run setup page
 *
 * This component is NOT wrapped in the admin Shell.
 * It's a standalone page for initial site configuration.
 *
 * Steps:
 * 1. Site Configuration (title, tagline, how to start: sample content, empty, or import)
 * 2. Create admin account — user picks any available auth method:
 *    - Passkey (always available)
 *    - Any configured auth provider (AT Protocol, GitHub, Google, etc.)
 */

import { Button, Input, Loader, Meter, Radio } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as React from "react";

import { apiPath } from "../api-path.js";
import { useAdminBranding } from "../lib/admin-branding-context.js";
import { apiFetch, parseApiResponse } from "../lib/api/client";
import { useAuthProviderList, type AuthProviderModule } from "../lib/auth-provider-context";
import { navigateTo } from "../lib/navigation.js";
import { PasskeyRegistration } from "./auth/PasskeyRegistration";
import { BrandLogo } from "./Logo.js";

// ============================================================================
// Types
// ============================================================================

interface SetupStatusResponse {
	needsSetup: boolean;
	step?: "start" | "site" | "admin" | "complete";
	seedInfo?: {
		name: string;
		description: string;
		collections: number;
		hasContent: boolean;
		title?: string;
		tagline?: string;
	};
	/** Auth mode - "cloudflare-access" or "passkey" */
	authMode?: "cloudflare-access" | "passkey";
}

interface SetupSiteRequest {
	title: string;
	tagline?: string;
	includeContent: boolean;
}

interface SetupSiteResponse {
	success: boolean;
	error?: string;
	/** In Access mode, setup is complete after site config */
	setupComplete?: boolean;
	/** False while sample content remains; post again to continue */
	seedComplete?: boolean;
	seedProgress?: SeedProgress;
	result?: {
		collections: { created: number; skipped: number };
		fields: { created: number; skipped: number };
		taxonomies: { created: number; terms: number };
		menus: { created: number; items: number };
		widgetAreas: { created: number; widgets: number };
		settings: { applied: number };
		content: { created: number; skipped: number };
	};
}

interface SeedProgress {
	done: number;
	total: number;
}

interface SetupAdminRequest {
	email: string;
	name?: string;
}

interface SetupAdminResponse {
	success: boolean;
	error?: string;
	options?: unknown; // WebAuthn registration options
}

type WizardStep = "site" | "admin" | "passkey";

type StartWith = "sample" | "empty" | "import";

const ADMIN_HOME_URL = "/_emdash/admin";
const START_IMPORT_URL = "/_emdash/admin/settings/transfer?start=import";
const SETUP_ADMIN_PATH = apiPath`/_emdash/api/setup/admin`;
const SETUP_ADMIN_VERIFY_PATH = apiPath`/_emdash/api/setup/admin/verify`;

function completionUrl(startWith: StartWith): string {
	return startWith === "import" ? START_IMPORT_URL : ADMIN_HOME_URL;
}

// ============================================================================
// Step Components
// ============================================================================

interface SiteStepProps {
	seedInfo?: SetupStatusResponse["seedInfo"];
	onNext: (data: SetupSiteRequest, startWith: StartWith) => void;
	isLoading: boolean;
	error?: string;
	seedProgress?: SeedProgress;
}

function SiteStep({ seedInfo, onNext, isLoading, error, seedProgress }: SiteStepProps) {
	const { t, i18n } = useLingui();
	const [title, setTitle] = React.useState(seedInfo?.title ?? "");
	const [tagline, setTagline] = React.useState(seedInfo?.tagline ?? "");
	const [startWith, setStartWith] = React.useState<StartWith>(
		seedInfo?.hasContent ? "sample" : "empty",
	);
	const [errors, setErrors] = React.useState<Record<string, string>>({});

	const validate = (): boolean => {
		const newErrors: Record<string, string> = {};
		if (!title.trim()) {
			newErrors.title = t`Site title is required`;
		}
		setErrors(newErrors);
		return Object.keys(newErrors).length === 0;
	};

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!validate()) return;
		onNext({ title, tagline, includeContent: startWith === "sample" }, startWith);
	};

	return (
		<form onSubmit={handleSubmit} className="space-y-6">
			<div className="space-y-4">
				<Input
					label={t`Site Title`}
					type="text"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
					placeholder={t`My Awesome Blog`}
					className={errors.title ? "border-kumo-danger" : ""}
					disabled={isLoading}
				/>
				{errors.title && <p className="text-sm text-kumo-danger mt-1">{errors.title}</p>}

				<Input
					label={t`Tagline`}
					type="text"
					value={tagline}
					onChange={(e) => setTagline(e.target.value)}
					placeholder={t`Thoughts, tutorials, and more`}
					disabled={isLoading}
				/>
			</div>

			<Radio.Group
				legend={t`How do you want to start?`}
				appearance="card"
				value={startWith}
				onValueChange={(value: StartWith) => setStartWith(value)}
				disabled={isLoading}
			>
				{seedInfo?.hasContent && (
					<Radio.Item
						value="sample"
						label={t`Sample content`}
						description={t`Start with the template’s example posts and pages. Recommended for new sites.`}
					/>
				)}
				<Radio.Item
					value="empty"
					label={t`Empty site`}
					description={t`Start with the template’s content types and no content.`}
				/>
				<Radio.Item
					value="import"
					label={t`Import an existing EmDash site`}
					description={t`Once setup is done, upload a .emdash package exported from another EmDash site.`}
				/>
			</Radio.Group>

			{error && (
				<div className="rounded-lg bg-kumo-danger/10 p-4 text-sm text-kumo-danger">
					<p>{error}</p>
					{seedProgress && seedProgress.done > 0 && (
						<p className="mt-2">
							{t`The sample content added so far is kept. Continue to add the rest.`}
						</p>
					)}
				</div>
			)}

			<div>
				<Button
					type="submit"
					className="w-full justify-center"
					loading={isLoading}
					variant="primary"
				>
					{isLoading ? <>{t`Setting up...`}</> : t`Continue →`}
				</Button>
				<div role="status" aria-live="polite">
					{seedProgress && seedProgress.total > 0 && (
						<Meter
							className="mt-6"
							label={t`Sample content`}
							value={seedProgress.done}
							max={seedProgress.total}
							customValue={t`${i18n.number(seedProgress.done)} of ${i18n.number(seedProgress.total)} items`}
						/>
					)}
				</div>
			</div>

			{seedInfo && (
				<p className="text-xs text-kumo-subtle text-center">
					{t`Template:`} {seedInfo.name} (
					{plural(seedInfo.collections, { one: "# collection", other: "# collections" })})
				</p>
			)}
		</form>
	);
}

interface AdminStepProps {
	onNext: (data: SetupAdminRequest) => void;
	onBack: () => void;
	isLoading: boolean;
	error?: string;
}

function AdminStep({ onNext, onBack, isLoading, error }: AdminStepProps) {
	const { t } = useLingui();
	const [email, setEmail] = React.useState("");
	const [name, setName] = React.useState("");
	const [errors, setErrors] = React.useState<Record<string, string>>({});

	const validate = (): boolean => {
		const newErrors: Record<string, string> = {};
		if (!email.trim()) {
			newErrors.email = t`Email is required`;
		} else if (!email.includes("@")) {
			newErrors.email = t`Please enter a valid email`;
		}
		setErrors(newErrors);
		return Object.keys(newErrors).length === 0;
	};

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!validate()) return;
		onNext({ email, name: name || undefined });
	};

	return (
		<form onSubmit={handleSubmit} className="space-y-6">
			<div className="space-y-4">
				<Input
					dir="ltr"
					label={t`Your Email`}
					type="email"
					value={email}
					onChange={(e) => setEmail(e.target.value)}
					placeholder={t`you@example.com`}
					className={errors.email ? "border-kumo-danger" : ""}
					disabled={isLoading}
					autoComplete="email"
				/>
				{errors.email && <p className="text-sm text-kumo-danger mt-1">{errors.email}</p>}

				<Input
					label={t`Your Name`}
					type="text"
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder={t`Jane Doe`}
					disabled={isLoading}
					autoComplete="name"
				/>
			</div>

			{error && (
				<div className="rounded-lg bg-kumo-danger/10 p-4 text-sm text-kumo-danger">{error}</div>
			)}

			<div className="flex gap-3">
				<Button type="button" variant="outline" onClick={onBack} disabled={isLoading}>
					{t`← Back`}
				</Button>
				<Button
					type="submit"
					className="flex-1 justify-center"
					loading={isLoading}
					variant="primary"
				>
					{isLoading ? <>{t`Preparing...`}</> : t`Continue →`}
				</Button>
			</div>
		</form>
	);
}

interface AuthMethodStepProps {
	adminData: SetupAdminRequest;
	providers: AuthProviderModule[];
	startWith: StartWith;
	onBack: () => void;
}

function AuthMethodStep({ adminData, providers, startWith, onBack }: AuthMethodStepProps) {
	const { t } = useLingui();
	const handleSetupSuccess = () => navigateTo(completionUrl(startWith));
	const [activeProvider, setActiveProvider] = React.useState<string | null>(null);
	const [passkeyComplete, setPasskeyComplete] = React.useState(false);

	const buttonProviders = providers.filter((p) => p.LoginButton);
	const hasProviders = buttonProviders.length > 0;

	// Show provider form (full card replacement)
	if (activeProvider) {
		const provider = providers.find((p) => p.id === activeProvider);
		if (provider && (provider.SetupStep || provider.LoginForm)) {
			return (
				<div className="space-y-4">
					<div className="text-center mb-2">
						<h3 className="text-lg font-medium">{t`Sign in with ${provider.label}`}</h3>
					</div>
					{provider.SetupStep ? (
						<provider.SetupStep onComplete={handleSetupSuccess} />
					) : provider.LoginForm ? (
						<provider.LoginForm />
					) : null}
					<Button
						type="button"
						variant="ghost"
						className="w-full justify-center"
						onClick={() => setActiveProvider(null)}
					>
						{t`← Back`}
					</Button>
				</div>
			);
		}
	}

	return (
		<div className="space-y-6">
			<PasskeyRegistration
				optionsEndpoint={SETUP_ADMIN_PATH}
				verifyEndpoint={SETUP_ADMIN_VERIFY_PATH}
				onSuccess={handleSetupSuccess}
				additionalData={{ ...adminData }}
				showEducation
				showSuccessStep
				successButtonText={startWith === "import" ? t`Continue to import` : t`Open the dashboard`}
				onSuccessReady={() => setPasskeyComplete(true)}
				onBack={onBack}
			/>

			{/* Auth provider options */}
			{!passkeyComplete && hasProviders && (
				<>
					<div className="relative">
						<div className="absolute inset-0 flex items-center">
							<span className="w-full border-t" />
						</div>
						<div className="relative flex justify-center text-xs uppercase">
							<span className="bg-kumo-base px-2 text-kumo-subtle">{t`Or continue with`}</span>
						</div>
					</div>

					<div
						className={`grid gap-3 ${buttonProviders.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}
					>
						{buttonProviders.map((provider) => {
							const Btn = provider.LoginButton!;
							const hasForm = !!provider.LoginForm || !!provider.SetupStep;
							const selectProvider = () => setActiveProvider(provider.id);
							return (
								<div key={provider.id} onClick={hasForm ? selectProvider : undefined}>
									<Btn />
								</div>
							);
						})}
					</div>
				</>
			)}
		</div>
	);
}

// ============================================================================
// Progress Indicator
// ============================================================================

interface StepIndicatorProps {
	currentStep: WizardStep;
	useAccessAuth?: boolean;
}

function StepIndicator({ currentStep, useAccessAuth }: StepIndicatorProps) {
	const { t } = useLingui();
	// In Access mode, only show the site step
	const steps = useAccessAuth
		? ([{ key: "site", label: t`Site Settings` }] as const)
		: ([
				{ key: "site", label: t`Site` },
				{ key: "admin", label: t`Account` },
				{ key: "passkey", label: t`Sign In` },
			] as const);

	const currentIndex = steps.findIndex((s) => s.key === currentStep);

	return (
		<div className="flex items-center justify-center mb-8">
			{steps.map((step, index) => (
				<React.Fragment key={step.key}>
					<div className="flex items-center">
						<div
							className={`
								w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium
								${
									index < currentIndex
										? "bg-kumo-brand text-white"
										: index === currentIndex
											? "bg-kumo-brand text-white"
											: "bg-kumo-tint text-kumo-subtle"
								}
							`}
						>
							{index < currentIndex ? (
								<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
									<path
										strokeLinecap="round"
										strokeLinejoin="round"
										strokeWidth={2}
										d="M5 13l4 4L19 7"
									/>
								</svg>
							) : (
								index + 1
							)}
						</div>
						<span
							className={`ms-2 text-sm ${
								index <= currentIndex ? "text-kumo-default" : "text-kumo-subtle"
							}`}
						>
							{step.label}
						</span>
					</div>
					{index < steps.length - 1 && (
						<div
							className={`w-12 h-0.5 mx-2 ${index < currentIndex ? "bg-kumo-brand" : "bg-kumo-tint"}`}
						/>
					)}
				</React.Fragment>
			))}
		</div>
	);
}

// ============================================================================
// Main Component
// ============================================================================

export function SetupWizard() {
	const { t } = useLingui();
	const { logo: brandLogo, siteName: brandSiteName } = useAdminBranding();
	const [currentStep, setCurrentStep] = React.useState<WizardStep>("site");
	const [startWith, setStartWith] = React.useState<StartWith>("sample");
	const [adminData, setAdminData] = React.useState<SetupAdminRequest | null>(null);
	const [error, setError] = React.useState<string | undefined>();
	const [seedProgress, setSeedProgress] = React.useState<SeedProgress | undefined>();
	const [urlError, setUrlError] = React.useState<string | null>(null);

	// Auth provider components from virtual module (via context)
	const authProviderList = useAuthProviderList();

	// Check for error in URL (from OAuth/provider redirect)
	React.useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		const errorParam = params.get("error");
		const message = params.get("message");

		if (errorParam) {
			setUrlError(message || `Authentication error: ${errorParam}`);
			// Clean up URL
			window.history.replaceState({}, "", window.location.pathname);
		}
	}, []);

	// Check setup status
	const {
		data: status,
		isLoading: statusLoading,
		error: statusError,
	} = useQuery({
		queryKey: ["setup", "status"],
		queryFn: async () => {
			const response = await apiFetch(apiPath`/_emdash/api/setup/status`);
			return parseApiResponse<SetupStatusResponse>(response, t`Failed to fetch setup status`);
		},
		retry: false,
	});

	// Check if using Cloudflare Access auth
	const useAccessAuth = status?.authMode === "cloudflare-access";

	// Site setup mutation
	const siteMutation = useMutation({
		mutationFn: async ({ data }: { data: SetupSiteRequest; startWith: StartWith }) => {
			// A seed too large for one request is applied over several, each
			// continuing after the items the previous ones wrote.
			let lastDone = -1;
			for (;;) {
				const response = await apiFetch(apiPath`/_emdash/api/setup`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(data),
				});
				const result = await parseApiResponse<SetupSiteResponse>(response, t`Setup failed`);
				if (result.seedComplete !== false) return result;
				if (!result.seedProgress || result.seedProgress.done <= lastDone) {
					throw new Error(t`Setup failed`);
				}
				lastDone = result.seedProgress.done;
				setSeedProgress(result.seedProgress);
			}
		},
		onSuccess: (data, variables) => {
			setError(undefined);
			setSeedProgress(undefined);
			// In Access mode, setup is complete after the site step
			if (data.setupComplete) {
				navigateTo(completionUrl(variables.startWith));
				return;
			}
			// Continue to admin account creation
			setCurrentStep("admin");
		},
		onError: (err: Error) => {
			setError(err.message);
		},
	});

	// Admin setup mutation
	const adminMutation = useMutation({
		mutationFn: async (data: SetupAdminRequest) => {
			const response = await apiFetch(SETUP_ADMIN_PATH, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(data),
			});
			return parseApiResponse<SetupAdminResponse>(response, t`Failed to create admin`);
		},
		onSuccess: () => {
			setError(undefined);
			setCurrentStep("passkey");
		},
		onError: (err: Error) => {
			setError(err.message);
		},
	});

	// Handle site step completion
	const handleSiteNext = (data: SetupSiteRequest, choice: StartWith) => {
		setStartWith(choice);
		siteMutation.mutate({ data, startWith: choice });
	};

	// Handle admin step completion
	const handleAdminNext = (data: SetupAdminRequest) => {
		setAdminData(data);
		adminMutation.mutate(data);
	};

	// Redirect if setup already complete
	if (!statusLoading && status && !status.needsSetup) {
		window.location.href = "/_emdash/admin";
		return null;
	}

	// Loading state
	if (statusLoading) {
		return (
			<div className="min-h-screen flex items-center justify-center bg-kumo-base">
				<div className="text-center">
					<Loader />
					<p className="mt-4 text-kumo-subtle">{t`Loading setup...`}</p>
				</div>
			</div>
		);
	}

	// Error state
	if (statusError) {
		return (
			<div className="min-h-screen flex items-center justify-center bg-kumo-base">
				<div className="text-center">
					<h1 className="text-xl font-bold text-kumo-danger">{t`Error`}</h1>
					<p className="mt-2 text-kumo-subtle">
						{statusError instanceof Error ? statusError.message : t`Failed to load setup`}
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="min-h-screen flex items-center justify-center bg-kumo-base p-4">
			<div className="w-full max-w-lg">
				{/* Header */}
				<div className="text-center mb-6">
					<BrandLogo logoUrl={brandLogo} siteName={brandSiteName} className="h-10 mx-auto mb-2" />
					<h1 className="text-2xl font-semibold text-kumo-default">
						{currentStep === "site" && t`Set up your site`}
						{currentStep === "admin" && t`Create your account`}
						{currentStep === "passkey" && t`Secure your account`}
					</h1>
					{useAccessAuth && currentStep === "site" && (
						<p className="text-sm text-kumo-subtle mt-2">{t`You're signed in via Cloudflare Access`}</p>
					)}
				</div>

				{/* Error from URL (provider failure) */}
				{urlError && (
					<div className="mb-6 rounded-lg bg-kumo-danger/10 border border-kumo-danger/20 p-4 text-sm text-kumo-danger">
						{urlError}
					</div>
				)}

				{/* Progress */}
				<StepIndicator currentStep={currentStep} useAccessAuth={useAccessAuth} />

				{/* Form Card */}
				<div className="bg-kumo-base border rounded-lg shadow-sm p-6">
					{currentStep === "site" && (
						<SiteStep
							seedInfo={status?.seedInfo}
							onNext={handleSiteNext}
							isLoading={siteMutation.isPending}
							error={error}
							seedProgress={seedProgress}
						/>
					)}

					{currentStep === "admin" && (
						<AdminStep
							onNext={handleAdminNext}
							onBack={() => {
								setError(undefined);
								setCurrentStep("site");
							}}
							isLoading={adminMutation.isPending}
							error={error}
						/>
					)}

					{currentStep === "passkey" && adminData && (
						<AuthMethodStep
							adminData={adminData}
							providers={authProviderList}
							startWith={startWith}
							onBack={() => {
								setError(undefined);
								setCurrentStep("admin");
							}}
						/>
					)}
				</div>
			</div>
		</div>
	);
}
