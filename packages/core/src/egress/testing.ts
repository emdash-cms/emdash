/**
 * Test hooks for the egress module. Production code must not import these:
 * replacing the transport removes address pinning for the whole process.
 */
export { createFetchHostTransport, setDefaultHostTransport } from "./transport.js";
export type { HostTransport, HostTransportRequest, HostTransportResult } from "./transport.js";
export { setDefaultDnsResolver, setSystemDnsResolver } from "./validate.js";
