// The cases of test/postgres-tasks-channel.test, with a defect planted in the code: some of them have to fail.
import { vi } from "vitest";

vi.stubEnv("PLANTED", "nobody");
await import("./postgres-tasks-channel.test");
