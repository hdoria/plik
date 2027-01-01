const n = { n: 1, median: 0, p95: 0 }
const both = { sendMs: n, streamLagMs: n, frameMs: n }
process.stdout.write(JSON.stringify({ before: both, current: both }))
