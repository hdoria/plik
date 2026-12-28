// Run once, while the image is made: writes the screen's keyboard.
import { writeFileSync } from "node:fs";

import { keyboard } from "./letters.ts";
import { KEYBOARD } from "./programs.ts";

writeFileSync(KEYBOARD, keyboard());
