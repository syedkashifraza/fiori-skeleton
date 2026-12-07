#!/usr/bin/env node
// Claude Code PreToolUse hook for this repo.
// 1. File edits inside the repo: always ask the user first.
// 2. File edits outside the repo: blocked (Claude's own memory folder for this project excepted).
// 3. Logs every Bash command, and every file read/search outside the repo,
//    to .claude/logs/activity.log (tab-separated: time, kind, detail).
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const REPO = real(process.env.CLAUDE_PROJECT_DIR || process.cwd());
const LOG = path.join(REPO, ".claude", "logs", "activity.log");
const MEMORY = real(path.join(os.homedir(), ".claude", "projects", REPO.replace(/[^A-Za-z0-9]/g, "-"), "memory"));

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
let ev;
try { ev = JSON.parse(raw || "{}"); } catch (e) {
  // Fail closed: if the hook can't read the request, block the tool call.
  process.stderr.write(`guard hook could not parse its input: ${e.message}`);
  process.exit(2);
}
const tool = ev.tool_name || "";
const input = ev.tool_input || {};
const cwd = ev.cwd || REPO;

const resolve = (p) => {
  if (!p) return null;
  if (p === "~" || p.startsWith("~/")) p = path.join(os.homedir(), p.slice(1));
  return real(path.resolve(cwd, p));
};
const under = (abs, dir) => abs === dir || abs.startsWith(dir + path.sep);
const log = (kind, detail) => {
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${new Date().toISOString()}\t${kind}\t${String(detail).replace(/\s*\n\s*/g, " ⏎ ")}\n`);
};
const decide = (decision, reason) => process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason },
}));

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const READ_TOOLS = ["Read", "Grep", "Glob", "NotebookRead"];

if (tool === "Bash") {
  log("BASH", input.command || "");
} else if (EDIT_TOOLS.includes(tool)) {
  const abs = resolve(input.file_path || input.notebook_path);
  if (abs && under(abs, MEMORY)) {
    log("EDIT-MEMORY", abs);
  } else if (!abs || !under(abs, REPO)) {
    log("EDIT-BLOCKED", abs || "(no path)");
    decide("deny", `Editing files outside ${REPO} is not allowed.`);
  } else {
    log("EDIT-ASK", abs);
    decide("ask", `Claude wants to change ${path.relative(REPO, abs)}`);
  }
} else if (READ_TOOLS.includes(tool)) {
  const abs = resolve(input.file_path || input.notebook_path || input.path || cwd);
  if (!under(abs, REPO)) log("READ-OUTSIDE", `${tool} ${abs}${input.pattern ? `  pattern=${input.pattern}` : ""}`);
}
process.exit(0);
