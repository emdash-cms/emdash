import cloudflare from "@astrojs/cloudflare";
import starlight from "@astrojs/starlight";
// @ts-check
import { defineConfig, fontProviders } from "astro/config";

// https://astro.build/config
export default defineConfig({
	site: "https://docs.emdashcms.com",
	redirects: {
		"/": "/getting-started/",
		"/introduction": "/why-emdash",
	},
	session: false,
	integrations: [
		starlight({
			title: "EmDash",
			disable404Route: true,
			components: {
				Head: "./src/components/Head.astro",
				SkipLink: "./src/components/SkipLink.astro",
				PageFrame: "./src/components/PageFrame.astro",
			},
			logo: {
				light: "./src/assets/logo-light.svg",
				dark: "./src/assets/logo-dark.svg",
				replacesTitle: true,
			},
			social: [
				{
					icon: "github",
					label: "GitHub",
					href: "https://github.com/emdash-cms/emdash",
				},
			],
			editLink: {
				baseUrl: "https://github.com/emdash-cms/emdash/tree/main/docs",
			},
			customCss: ["./src/styles/custom.css"],
			sidebar: [
				{
					label: "Start Here",
					items: [
						{ label: "Getting Started", slug: "getting-started" },
						{ label: "Add to an Existing Project", slug: "existing-project" },
						{ label: "Upgrade to EmDash 1.0", slug: "upgrade-to-v1" },
						{ label: "Why EmDash?", slug: "why-emdash" },
						{ label: "Docs MCP for AI Tools", slug: "docs-mcp" },
						{ label: "Agent Skills", slug: "agent-skills" },
					],
				},
				{
					label: "Coming From...",
					items: [
						{
							label: "EmDash for WordPress Developers",
							slug: "coming-from/wordpress",
						},
						{
							label: "Astro for WordPress Developers",
							slug: "coming-from/astro-for-wp-devs",
						},
						{
							label: "EmDash for Astro Developers",
							slug: "coming-from/astro",
						},
					],
				},
				{
					label: "Guides",
					items: [
						{ label: "Create a Blog", slug: "guides/create-a-blog" },
						{
							label: "Working with Content",
							slug: "guides/working-with-content",
						},
						{ label: "Querying Content", slug: "guides/querying-content" },
						{ label: "Media Library", slug: "guides/media-library" },
						{ label: "Dark Mode", slug: "guides/dark-mode" },
						{ label: "Taxonomies", slug: "guides/taxonomies" },
						{ label: "Relations", slug: "guides/relations" },
						{ label: "Navigation Menus", slug: "guides/menus" },
						{ label: "Widget Areas", slug: "guides/widgets" },
						{ label: "Page Layouts", slug: "guides/page-layouts" },
						{ label: "Blocks", slug: "guides/blocks" },
						{ label: "Sections", slug: "guides/sections" },
						{ label: "Site Settings", slug: "guides/site-settings" },
						{ label: "Move to a New Domain", slug: "guides/change-domain" },
						{ label: "Built-in SEO Features", slug: "guides/seo" },
						{ label: "Google AdSense", slug: "guides/google-adsense" },
						{ label: "Authentication", slug: "guides/authentication" },
						{ label: "Email Setup", slug: "guides/email" },
						{ label: "Atmosphere Login", slug: "guides/atmosphere-auth" },
						{ label: "AI Tools", slug: "guides/ai-tools" },
						{ label: "x402 Payments", slug: "guides/x402-payments" },
						{ label: "Preview Mode", slug: "guides/preview" },
						{ label: "Backups", slug: "guides/backups" },
						{ label: "Site Transfer", slug: "guides/site-transfer" },
						{ label: "Read-only Mode", slug: "guides/read-only-mode" },
						{
							label: "Internationalization (i18n)",
							slug: "guides/internationalization",
						},
					],
				},
				{
					label: "Plugins",
					items: [
						{ label: "Plugin Overview", slug: "plugins/overview" },
						{ label: "Installing Plugins", slug: "plugins/installing" },
						{ label: "Plugin Registry", slug: "plugins/registry" },
						{
							label: "Migrate from Marketplace",
							slug: "plugins/migrate-from-marketplace",
						},
						{ label: "Upgrading Plugins", slug: "plugins/upgrading-sites" },
					],
				},
				{
					label: "Migration",
					items: [
						{
							label: "Migrate from WordPress",
							slug: "migration/from-wordpress",
						},
						{ label: "Content Import", slug: "migration/content-import" },
						{
							label: "Porting WordPress Plugins",
							slug: "migration/porting-plugins",
						},
					],
				},
				{
					label: "Plugin Development",
					items: [
						{
							label: "Choosing a Plugin Format",
							slug: "plugins/creating-plugins/choosing-a-format",
						},
						{
							label: "Sandboxed Plugins",
							collapsed: true,
							items: [
								{
									label: "Your First Plugin",
									slug: "plugins/creating-plugins/your-first-plugin",
								},
								{
									label: "The Manifest",
									slug: "plugins/creating-plugins/manifest",
								},
								{
									label: "The Plugin CLI",
									slug: "plugins/creating-plugins/cli",
								},
								{ label: "Hooks", slug: "plugins/creating-plugins/hooks" },
								{ label: "API Routes", slug: "plugins/creating-plugins/api-routes" },
								{ label: "Storage", slug: "plugins/creating-plugins/storage" },
								{ label: "Settings", slug: "plugins/creating-plugins/settings" },
								{ label: "Block Kit", slug: "plugins/creating-plugins/block-kit" },
								{
									label: "Capabilities & Security",
									slug: "plugins/creating-plugins/capabilities",
								},
								{
									label: "Bundling & Publishing",
									slug: "plugins/creating-plugins/publishing",
								},
								{
									label: "Automated Releases",
									slug: "plugins/creating-plugins/delegated-releases",
								},
								{
									label: "Migrating to the CLI",
									slug: "plugins/creating-plugins/migrating-to-the-cli",
								},
							],
						},
						{
							label: "Native Plugins",
							collapsed: true,
							items: [
								{
									label: "Your First Native Plugin",
									slug: "plugins/creating-native-plugins/your-first-native-plugin",
								},
								{
									label: "React Admin Pages & Widgets",
									slug: "plugins/creating-native-plugins/react-admin",
								},
								{
									label: "Portable Text Components",
									slug: "plugins/creating-native-plugins/portable-text-components",
								},
								{
									label: "Page Fragments",
									slug: "plugins/creating-native-plugins/page-fragments",
								},
								{
									label: "Distributing Native Plugins",
									slug: "plugins/creating-native-plugins/distributing",
								},
							],
						},
						{
							label: "Querying the Registry",
							slug: "plugins/registry-client",
						},
						{ label: "Field Kit", slug: "plugins/field-kit" },
						{ label: "AI Search", slug: "plugins/ai-search" },
					],
				},
				{
					label: "Contributing",
					items: [
						{ label: "Contributor Guide", slug: "contributing" },
						{
							label: "Architecture (internals)",
							slug: "contributing/architecture",
						},
						{
							label: "Documentation Style Guide",
							slug: "contributing/docs-style-guide",
						},
						{ label: "Translating EmDash", slug: "contributing/translating" },
					],
				},

				{
					label: "Themes",
					items: [
						{ label: "Themes Overview", slug: "themes/overview" },
						{
							label: "Creating Themes",
							slug: "themes/creating-themes",
						},
						{ label: "Seed File Format", slug: "themes/seed-files" },
						{
							label: "Porting WordPress Themes",
							slug: "themes/porting-wp-themes",
						},
					],
				},
				{
					label: "Deployment",
					items: [
						{ label: "Deploy to Cloudflare", slug: "deployment/cloudflare" },
						{ label: "Deploy to Node.js", slug: "deployment/nodejs" },
						{ label: "Deno Compatibility", slug: "deployment/deno" },
						{ label: "Update EmDash", slug: "deployment/updating" },
						{ label: "Core Database Migrations", slug: "deployment/core-migrations" },
						{ label: "Evolving a Deployed Site", slug: "deployment/schema-evolution" },
						{ label: "Database Options", slug: "deployment/database" },
						{ label: "Storage Options", slug: "deployment/storage" },
						{ label: "Object Cache", slug: "deployment/object-cache" },
						{ label: "Route Caching", slug: "deployment/route-caching" },
						{ label: "Plugin Sandbox", slug: "deployment/plugin-sandbox" },
						{ label: "Secrets & Key Management", slug: "deployment/secrets" },
					],
				},
				{
					label: "Concepts",
					items: [
						{ label: "Architecture", slug: "concepts/architecture" },
						{ label: "Collections", slug: "concepts/collections" },
						{ label: "Content Model", slug: "concepts/content-model" },
						{ label: "The Admin Panel", slug: "concepts/admin-panel" },
					],
				},
				{
					label: "Reference",
					collapsed: true,
					items: [
						{ label: "Configuration", slug: "reference/configuration" },
						{ label: "CLI Commands", slug: "reference/cli" },
						{ label: "Content Lifecycle", slug: "reference/content-lifecycle" },
						{ label: "API Reference", slug: "reference/api" },
						{ label: "Field Types", slug: "reference/field-types" },
						{ label: "Hook Reference", slug: "reference/hooks" },
						{ label: "REST API", slug: "reference/rest-api" },
						{ label: "MCP Server", slug: "reference/mcp-server" },
					],
				},
			],
		}),
	],

	fonts: [
		{
			provider: fontProviders.google(),
			name: "Inter",
			cssVariable: "--font-inter",
			weights: [400, 500, 600, 700],
			fallbacks: ["sans-serif"],
		},
	],

	adapter: cloudflare({ remoteBindings: false, prerenderEnvironment: "node" }),
});
