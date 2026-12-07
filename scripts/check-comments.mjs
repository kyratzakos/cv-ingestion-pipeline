import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = join(root, "comment-baseline.json");
const { parseSync } = createRequire(join(root, "api", "package.json"))("oxc-parser");

const PYTHON_COUNTER = `
import ast, io, json, sys, tokenize
out = {}
for path in sys.argv[1:]:
    src = open(path, encoding="utf-8").read()
    lines = set()
    for tok in tokenize.generate_tokens(io.StringIO(src).readline):
        if tok.type == tokenize.COMMENT and not (tok.start[0] == 1 and tok.string.startswith("#!")):
            lines.add(tok.start[0])
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(getattr(first, "value", None), ast.Constant) and isinstance(first.value.value, str):
                lines.update(range(first.lineno, first.end_lineno + 1))
    out[path] = len(lines)
print(json.dumps(out))
`;

function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root });
  return out.toString().split("\n").filter(Boolean);
}

function countTypeScript(path) {
  const text = readFileSync(join(root, path), "utf8");
  const lineOf = (offset) => text.slice(0, offset).split("\n").length;
  const lines = new Set();
  for (const comment of parseSync(path, text).comments) {
    for (let line = lineOf(comment.start); line <= lineOf(comment.end - 1); line++) lines.add(line);
  }
  return lines.size;
}

function countPython(paths) {
  if (paths.length === 0) return {};
  const out = execFileSync("python3", ["-I", "-c", PYTHON_COUNTER, ...paths], { cwd: root });
  return JSON.parse(out.toString());
}

function countSql(path) {
  return readFileSync(join(root, path), "utf8").split("\n").filter((l) => /^\s*--/.test(l)).length;
}

function countAll() {
  const files = trackedFiles().filter((f) => !f.startsWith("node_modules/") && !f.includes("/node_modules/"));
  const counts = {};
  for (const f of files.filter((f) => /\.(ts|mts|cts|js|mjs)$/.test(f))) counts[f] = countTypeScript(f);
  Object.assign(counts, countPython(files.filter((f) => f.endsWith(".py"))));
  for (const f of files.filter((f) => f.endsWith(".sql"))) counts[f] = countSql(f);
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0).sort());
}

const counts = countAll();
const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : {};
const mode = process.argv[2];

if (mode === "--report") {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  for (const [f, n] of Object.entries(counts)) console.log(`${String(n).padStart(4)}  ${f}`);
  console.log(`${String(total).padStart(4)}  total comment lines`);
  process.exit(0);
}

const errors = [];
for (const [f, n] of Object.entries(counts)) {
  const allowed = baseline[f] ?? 0;
  if (n > allowed) errors.push(`${f}: ${n} comment line(s), baseline allows ${allowed}`);
}

if (mode === "--update") {
  if (errors.length > 0) {
    console.error("Refusing to raise the baseline. The ratchet only goes down:\n" + errors.join("\n"));
    process.exit(1);
  }
  writeFileSync(baselinePath, JSON.stringify(counts, null, 2) + "\n");
  console.log(`Baseline tightened: ${relative(root, baselinePath)}`);
  process.exit(0);
}

if (errors.length > 0) {
  console.error("Comments are not allowed. Record decisions in docs/adr/ instead (see .claude/skills/delete-comments).\n" + errors.join("\n"));
  process.exit(1);
}
const stale = Object.keys(baseline).filter((f) => (counts[f] ?? 0) < baseline[f]);
if (stale.length > 0) {
  console.error(`Comments were removed from ${stale.join(", ")}. Run \`node scripts/check-comments.mjs --update\` to lock in the lower baseline.`);
  process.exit(1);
}
console.log("No new comments.");
