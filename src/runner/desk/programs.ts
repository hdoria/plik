// What a desktop's user can run (docs/adr/0021): these files and no others. The
// image is made from this list (close.ts), which takes every other program from
// that user, whatever its name. Every box is checked against it before it is
// used (closed.ts), so one that got past that keeps the box from being used.

// Whoever uses the desktop, and all the programs on it.
export const USER = 10_005;
// The screen, the hands and the pictures. The user can neither stop nor read
// them. A group of its own as well, which may run what they need.
export const SCREEN = 10_004;
// The group the check of the box has while it needs Node.
export const CHECK = 10_006;

const LIB = String.raw`\/usr\/lib\/[a-z0-9_]+-linux-gnu\w*`;
export const PROGRAMS: readonly RegExp[] = [
  /^\/usr\/bin\/(?:icewm|mousepad|pcmanfm|qpdfview|ristretto)$/u,
  // Not the script that is its usual way in.
  /^\/usr\/lib\/libreoffice\/program\/(?:oosplash|soffice\.bin)$/u,
  // Starts the program of a file that is opened, and nothing a file names.
  new RegExp(String.raw`^${LIB}\/glib-2\.0\/gio-launch-desktop$`, "u"),
  // Every program starts by it.
  new RegExp(String.raw`^${LIB}\/ld-linux-[\w-]+\.so\.\d$`, "u"),
];

export const isProgram = (file: unknown): boolean =>
  typeof file === "string" && PROGRAMS.some((one) => one.test(file));

// Put there by the container engine: starts what it is told, which has to be
// one of the others.
const FIRST = /^\/(?:usr\/)?sbin\/docker-init$/u;
export const isExpected = (file: unknown): boolean =>
  isProgram(file) || (typeof file === "string" && FIRST.test(file));

// Whether a file was made to be run, by anyone.
export const runs = (mode: number): boolean =>
  [0o100, 0o010, 0o001].some((bit) => Math.floor(mode / bit) % 2 === 1);

// What the screen's own user needs.
export const SCREEN_PROGRAMS = [
  "/usr/bin/Xvfb",
  "/usr/bin/cjpeg",
  // The screen reads its keyboard with these two, and is given its own with
  // the second.
  "/usr/bin/dash",
  // What the windows say of themselves goes by these two (bus.ts).
  "/usr/bin/dbus-daemon",
  "/usr/bin/icesh",
  "/usr/bin/xkbcomp",
  "/usr/bin/xmodmap",
  "/usr/bin/xdotool",
  "/usr/bin/xsel",
  "/usr/bin/xset",
  "/usr/bin/xsetroot",
  "/usr/libexec/at-spi2-registryd",
] as const;

// The screen's keyboard (letters.ts).
export const KEYBOARD = "/opt/desk/keyboard.xkb";

// Whoever opens a document finds its macros off, and can't turn them on.
export const NO_MACROS = "/usr/lib/libreoffice/share/registry/popos.xcd";
export const LOCKED = [
  "DisableMacrosExecution",
  "DisablePythonRuntime",
  "MacroSecurityLevel",
] as const;

// The person's files, which is all that stays from one use to the next. Every
// program takes this for its home, so that what is saved is saved here.
export const FILES = "/work/Files";
// Where what the programs write for themselves goes, and goes away with.
export const STATE = "/work/.state";
