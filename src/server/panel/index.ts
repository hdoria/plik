// Separate entry point and process (docs/installations-panel.md): one page for
// the team with the installations of every server. Each server tells it how its
// own are, and it reaches none of them: it has no key, address or way in to
// any. Nothing of an installation is mounted here.
import { main } from "./start";

void main(process.argv.slice(2));
