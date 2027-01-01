// The files a person gives the wiki from one screen (components/Wiki.tsx), one
// after the other, and the ones that weren't kept, each with its reason until
// that same file is sent again.
import { MAX_SERVER_DOC_BYTES } from "../../shared/docs";
import { L } from "../../shared/lang";
import { onPostgres } from "./served";
import { fileDigest } from "./wiki-requests";
import type { WikiRequests } from "./wiki-requests";

// Which file it is: the browser doesn't say where it was, and two may have the
// same name. By what is in it or, when it couldn't be read, by what the browser
// says of it.
interface SentFile {
  digest?: string | undefined;
  stamp: string;
  // When it wasn't kept, in full, with the name.
  why?: string | undefined;
}
export type FileNotKept = SentFile & { why: string };

const isSameFile = (a: SentFile, b: SentFile): boolean =>
  a.digest === undefined || b.digest === undefined
    ? a.stamp === b.stamp
    : a.digest === b.digest;
const isNotKept = (file: SentFile): file is FileNotKept =>
  file.why !== undefined;

// The desktop app puts its own words before the ones of the refusal.
const reasonOf = (error: unknown): string =>
  error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/u,
        ""
      )
    : String(error);

const ifKnown = async (
  digest: Promise<string> | undefined
): Promise<string | undefined> => {
  try {
    return await digest;
  } catch {
    return undefined;
  }
};

interface Way {
  // Whether who chose them is still here, in the same workspace.
  isCurrent: () => boolean;
  // In base64.
  read: (file: File) => Promise<string>;
  requests: WikiRequests;
}
const sendFile = async (
  file: File,
  { read, requests }: Way
): Promise<SentFile> => {
  const { lastModified, name, size } = file;
  const stamp = JSON.stringify([name, size, lastModified]);
  if (onPostgres() && size > MAX_SERVER_DOC_BYTES) {
    const maxMb = MAX_SERVER_DOC_BYTES / 1024 / 1024;
    const why = L("ui.docs.upload.nameTheFileIsLargerThanMaxmb", {
      maxMb,
      name,
    });
    return { stamp, why };
  }
  const reading = read(file);
  // The desktop app takes files of any size: too much to work out there.
  const digest = onPostgres() ? fileDigest({ name, reading }) : undefined;
  const known = ifKnown(digest);
  try {
    await requests.addFile({ digest, name, reading });
    return { digest: await known, stamp };
  } catch (error) {
    const why = `${name}: ${reasonOf(error)}`;
    return { digest: await known, stamp, why };
  }
};

// Once who chose them is gone, no other file leaves.
export const sendFiles = async (
  files: readonly File[],
  way: Way
): Promise<SentFile[]> => {
  const sent: SentFile[] = [];
  for (const file of files) {
    if (!way.isCurrent()) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    sent.push(await sendFile(file, way));
  }
  return sent;
};

export const whyNotKept = (sent: readonly SentFile[]): string[] =>
  sent.filter(isNotKept).map(({ why }) => why);

// The others keep their reason: only these were sent again.
export const notKeptAfter = (
  before: readonly FileNotKept[],
  sent: readonly SentFile[]
): FileNotKept[] => {
  let left = [...before];
  for (const file of sent) {
    left = left.filter((one) => !isSameFile(one, file));
    if (isNotKept(file)) {
      left.push(file);
    }
  }
  return left;
};
