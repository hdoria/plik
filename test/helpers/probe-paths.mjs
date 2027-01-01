/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/ban-ts-comment, typescript/no-unsafe-argument, unicorn/text-encoding-identifier-case, eslint/no-console, unicorn/numeric-separators-style, unicorn/import-style, typescript/strict-void-return, promise/param-names, eslint/no-promise-executor-return, typescript/prefer-for-of, typescript/no-confusing-void-expression, eslint/prefer-named-capture-group, eslint/no-inline-comments, eslint/no-await-in-loop -- a probe for #1878, never to be merged */
// A probe for #1878, never to be merged. The shortest way from the root to each page that should be gone.
import { readFileSync } from "node:fs";

const s = JSON.parse(readFileSync(process.argv[2], "utf8"));
const {
  edge_fields: ef,
  edge_types: et,
  node_fields: nf,
  node_types: nt,
} = s.snapshot.meta;
const N = nf.length;
const E = ef.length;
const [nType, nName, nEdges] = ["type", "name", "edge_count"].map((f) =>
  nf.indexOf(f)
);
const [eType, eName, eTo] = ["type", "name_or_index", "to_node"].map((f) =>
  ef.indexOf(f)
);
const count = s.nodes.length / N;
const firstEdge = new Uint32Array(count + 1);
for (let i = 0; i < count; i += 1) {
  firstEdge[i + 1] = firstEdge[i] + s.nodes[i * N + nEdges];
}
const typeOf = (e) => et[0][s.edges[e * E + eType]];
const isPlace = (e) => typeOf(e) === "element" || typeOf(e) === "hidden";
const from = new Int32Array(count).fill(-1);
const via = new Int32Array(count).fill(-1);
const queue = [0];
from[0] = 0;
for (let q = 0; q < queue.length; q += 1) {
  const i = queue[q];
  for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += 1) {
    const to = s.edges[e * E + eTo] / N;
    const name = isPlace(e) ? "" : s.strings[s.edges[e * E + eName]];
    if (
      typeOf(e) === "weak" ||
      /WeakMap|WeakRef/u.test(name) ||
      from[to] !== -1
    ) {
      continue;
    }
    from[to] = i;
    via[to] = e;
    queue.push(to);
  }
}
const nameOf = (i) => s.strings[s.nodes[i * N + nName]];
const kindOf = (i) => nt[0][s.nodes[i * N + nType]];
const edge = (e) => {
  const v = s.edges[e * E + eName];
  return isPlace(e) ? `[${v}]` : `.${s.strings[v].slice(0, 60)}`;
};
console.log(`${count} nodes`);
for (let i = 0; i < count; i += 1) {
  if (nameOf(i) !== "PageMarker1878" || kindOf(i) !== "object") {
    continue;
  }
  const path = [];
  for (
    let at = i;
    at !== 0 && from[at] !== -1 && path.length < 60;
    at = from[at]
  ) {
    path.unshift(`${edge(via[at])} ${kindOf(at)}:${nameOf(at).slice(0, 70)}`);
  }
  console.log(
    `--- ${from[i] === -1 ? "only weakly held" : path.length}\n${path.join("\n")}`
  );
}
