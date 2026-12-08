import {
	createFetchHostTransport,
	setDefaultDnsResolver,
	setDefaultHostTransport,
} from "emdash/internal/egress/testing";

const EXAMPLE_DOMAIN = /(?:^|\.)example\.com$/;

// Tests model the network by replacing globalThis.fetch, so address-checked
// requests go through it too, and the reserved example.com names resolve to a
// public address without a DNS lookup.
setDefaultHostTransport(createFetchHostTransport());
setDefaultDnsResolver(async (hostname) => (EXAMPLE_DOMAIN.test(hostname) ? ["93.184.216.34"] : []));
