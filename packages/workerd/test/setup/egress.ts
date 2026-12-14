import { createFetchHostTransport, setDefaultHostTransport } from "emdash/internal/egress/testing";

// Tests model the network by replacing globalThis.fetch, so address-checked
// requests go through it too.
setDefaultHostTransport(createFetchHostTransport());
