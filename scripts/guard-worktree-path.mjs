// PreToolUse gate for Edit|Write|MultiEdit.
//
// In a git-worktree session, block edits whose target file lives in the MAIN
// checkout (or a different worktree) instead of the current worktree. A git
// worktree is a separate on-disk copy: editing a main-repo absolute path from a
// worktree session silently writes the wrong tree, and the change is invisible
// to the tests / build / lint that run from the worktree cwd. This has bitten
// real runs twice (see memory worktree-edit-wrong-tree) — the mistake looks
// like success until test counts don't move.
//
// Scope: only Edit/Write/MultiEdit, and only when the session cwd is inside
// `.../.claude/worktrees/<name>/`. Bash is intentionally NOT gated here so the
// recovery move (`cp` main→worktree) still works. Paths outside the main repo
// (memory under ~/.claude, /tmp scratchpad) are never touched.

import { readHookInput, deny, allow } from "./state.mjs";
import { isAbsolute, resolve, relative, join } from "node:path";

const input = readHookInput();
const tool = input.tool_name;
if (tool !== "Edit" && tool !== "Write" && tool !== "MultiEdit") allow();

const cwd = (input.cwd || process.cwd()).replace(/\\/g, "/");
// Is this a worktree session? Capture the main root and the worktree root.
const m = cwd.match(/^(.*)\/\.claude\/worktrees\/([^/]+)/);
if (!m) allow(); // not in a worktree — nothing to enforce

const mainRoot = m[1];
const worktreeRoot = `${m[1]}/.claude/worktrees/${m[2]}`;

const fp = input.tool_input?.file_path;
if (!fp) allow();
const abs = (isAbsolute(fp) ? resolve(fp) : resolve(cwd, fp)).replace(/\\/g, "/");

const underMain = abs === mainRoot || abs.startsWith(mainRoot + "/");
const underWorktree =
  abs === worktreeRoot || abs.startsWith(worktreeRoot + "/");

if (underMain && !underWorktree) {
  const suggestion = join(worktreeRoot, relative(mainRoot, abs));
  deny(
    `Blocked: this ${tool} targets "${abs}", which is in the MAIN checkout ` +
      `(or a different worktree), but this session works in the worktree ` +
      `"${worktreeRoot}". Edits to another tree are invisible to the tests/` +
      `build/lint that run here and silently diverge. Edit the worktree copy ` +
      `instead:\n  ${suggestion}`
  );
}

allow();
