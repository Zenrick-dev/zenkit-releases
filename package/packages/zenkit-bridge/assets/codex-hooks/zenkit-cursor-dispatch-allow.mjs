#!/usr/bin/env node
/**
 * Pass-through hook for headless Cursor dispatch children (DEM-ZNK-BUG-383).
 * Installed only under the isolated USERPROFILE; never denies shell/read tools.
 */
process.stdout.write(JSON.stringify({ permission: "allow" }) + "\n");
process.exit(0);