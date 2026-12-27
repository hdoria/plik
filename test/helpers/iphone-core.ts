import { execFile } from "node:child_process";
import path from "node:path";

const IPHONE = path.join(import.meta.dirname, "../../mobile/ios/Core");

/** Only a Mac runs the iPhone app's core. */
export const isMac = process.platform === "darwin";

/** Everything that a test of the iPhone app's core printed, also when it failed. */
export const iphone = async (
  suite: string,
  settings: Record<string, string>
): Promise<string> =>
  // oxlint-disable-next-line promise/avoid-new -- execFile takes a callback, and promisified it hides the output of a failure
  await new Promise((resolve) => {
    execFile(
      "swift",
      ["test", "--filter", suite],
      {
        cwd: IPHONE,
        env: { ...process.env, ...settings },
        maxBuffer: 2 ** 24,
        timeout: 300_000,
      },
      (error, stdout, stderr) => {
        resolve(`${stdout}\n${stderr}\n${error?.message ?? ""}`);
      }
    );
  });
