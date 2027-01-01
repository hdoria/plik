// The cases of test/postgres-web-board-ui.test, with a defect planted in the code: some of them have to fail.
import { vi } from "vitest";

vi.stubEnv("PLANTED", "before");
await import("./postgres-web-board-ui.test");
