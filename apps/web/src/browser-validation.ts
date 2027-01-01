import { config } from "zod/v4/core";

// Set this before browser schemas load. Zod otherwise probes dynamic code
// generation, which reports an eval violation even when caught.
config({ jitless: true });
