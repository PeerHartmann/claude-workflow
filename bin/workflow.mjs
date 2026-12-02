#!/usr/bin/env node
// Startet die TypeScript-CLI über tsx. Die Abhängigkeit liegt im Workflow-Repo, nicht im Zielprojekt.
import { register } from "tsx/esm/api";

register();
await import("../src/cli.ts");
