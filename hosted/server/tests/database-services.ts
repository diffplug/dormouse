import { beforeAll } from "vitest";
import { prepareTemplate } from "pgstencil/database";
import { migrations } from "../migrations";

/**
 * Imported by every suite that calls `createTestContext` inside a test body.
 * The first context of a run starts pgstencil's Postgres and IntegreSQL
 * containers, pulling their images on a fresh runner, and migrates the
 * template: over a minute on a slow runner, past the 60 s test timeout. Doing
 * it here moves that cost under a hook's timeout; later files find both ready.
 */
beforeAll(() => prepareTemplate(migrations), 300_000);
