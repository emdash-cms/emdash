import {
	createFetchHostTransport,
	setDefaultHostTransport,
	setSystemDnsResolver,
} from "emdash/internal/egress/testing";

const EXAMPLE_DOMAIN = /(?:^|\.)example\.com$/;

// Tests model the network by replacing globalThis.fetch, so address-checked
// requests go through it too, including DNS-over-HTTPS lookups. Policies that
// use the operating system's resolver see the reserved example.com names as
// public instead of looking them up.
setDefaultHostTransport(createFetchHostTransport());
setSystemDnsResolver(async (hostname) => (EXAMPLE_DOMAIN.test(hostname) ? ["93.184.216.34"] : []));
