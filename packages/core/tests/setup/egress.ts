import { createFetchHostTransport, setDefaultHostTransport } from "../../src/egress/transport.js";

// Tests model the network by replacing globalThis.fetch, so address-checked
// requests go through it too. tests/unit/egress/host-fetch-node.test.ts
// covers the pinned Node.js transport against real sockets.
setDefaultHostTransport(createFetchHostTransport());
