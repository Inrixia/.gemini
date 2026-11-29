// Antigravity PreToolUse hook (claude-parity):
// Mirrors ~/.claude/settings.json & ~/.claude/hooks/{codegraph-first.mjs,bash-file-io.mjs,agent-gh-token.mjs}:
// 1. Sensitive path guard (.env, ~/.ssh, ~/.aws, ~/.gnupg, ~/.config/gh-agent-bots, *.generated.*) on file read tools.
// 2. CodeGraph-first indexing & search gate in git repos/worktrees before rg/grep/fd/find
//    (supports eager MCP, lazy ACP call_mcp_tool, and CLI `codegraph explore`).
// 3. Shell file-I/O guard on run_command/shell (directing single-file reads/edits/writes to view_file,
//    replace_file_content, write_to_file while allowing orca, codegraph, rg, fd, sg, jq, bulk ops).
// 4. Records edited target file per conversation so PostToolUse can run Prettier even in ACP mode.
// 5. Asks before git push and destructive git (~/.claude/hooks/git-guardrails.mjs).
// 6. Refreshes the Gemini bot's gh token; asks before gh pr merge; denies the user's gh/git credentials.
// 7. Denies code edits until code-design and the file's language skills are loaded (~/.claude/hooks/skills-first.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Destructive-git guard shared with Claude Code (single source).
const { check: checkGitGuardrails, checkPersonalGit } = await import(
  pathToFileURL(join(homedir(), ".claude", "hooks", "git-guardrails.mjs")).href
);
const { BOT_GH_CONFIG_DIR, checkGh, checkPersonalGh, ghConfigDir, ghInvocations } = await import(
  pathToFileURL(join(homedir(), ".claude", "hooks", "agent-gh-token.mjs")).href
);
const { checkEdit, recordLoad } = await import(
  pathToFileURL(join(homedir(), ".claude", "hooks", "skills-first.mjs")).href
);

const SEARCH_CMD = /^\s*(rg|grep|egrep|fd|find|git\s+grep|Select-String)\s/i;
const CODEGRAPH_CMD = /^\s*codegraph(\.cmd|\.exe)?\s/i;
const CLI = join(dirname(process.execPath), "node_modules", "@colbymchenry", "codegraph", "npm-shim.js");
const DB = join(".codegraph", "codegraph.db");

const READ_TOOLS = new Set(["view_file", "read_file", "client_view_file"]);
const EDIT_TOOLS = new Set([
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
  "create_file",
  "edit_file",
  "write_file",
  "client_create_file",
  "client_edit_file",
]);

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g;
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const INLINE_CODE = /(^|[\s;&|(])(python3?|py|node|deno|bun|ruby)(\.exe)?(?=\s)[^\n|;&]*?\s(-[ce]\s|-\s*<<|<<)/;
const FILE_IO =
  /\bopen\s*\(|\.(write_text|read_text|write_bytes|read_bytes)\s*\(|(read|write|append)FileSync|fs\.(promises\.)?(read|write|append)File|\bfileinput\b/;
const REDIRECT_OUT = /(^|[^0-9&>])>>?\s*(?!&|\/dev\/null|\$null)\S/i;

const READ_HINT = "Use view_file (StartLine/EndLine for large files; locate lines with `rg -n`). JSON: `jq <filter> <file>`.";
const EDIT_HINT = "Use replace_file_content. Multi-file bulk replace: `sg run -p <pat> -r <rewrite> -U` or a glob/xargs.";
const WRITE_HINT = "Use write_to_file.";

const respond = (obj) => {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
};
const allow = () => respond({ decision: "allow" });
const deny = (reason) => respond({ decision: "deny", reason });
const ask = (reason) => respond({ decision: "ask", reason });

const safeId = (id) => String(id || "default").replace(/[^a-zA-Z0-9._-]/g, "_");

function findUp(dir, marker) {
  let cur = resolve(dir);
  for (;;) {
    if (existsSync(join(cur, marker))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function isDeniedReadPath(rawPath, cwd = process.cwd()) {
  if (!rawPath) return false;
  const norm = resolve(cwd, String(rawPath)).replace(/\\/g, "/");
  const base = basename(norm);
  if (/^\.env(\..+)?$/i.test(base) && !/^\.env\.(example|sample|template|test)$/i.test(base)) {
    return "Reading .env files is blocked by security policy.";
  }
  if (/\/(\.ssh|\.aws|\.gnupg|\.config\/gh-agent-bots)(\/|$)/i.test(norm)) {
    return "Reading ~/.ssh, ~/.aws, ~/.gnupg, or ~/.config/gh-agent-bots is blocked by security policy.";
  }
  if (/\.generated\.[^/]+$/i.test(base)) {
    return "Reading *.generated.* files is blocked; inspect source definitions instead.";
  }
  return null;
}

const nonFlagArgs = (stage) =>
  stage
    .replace(/\d*>>?\s*\S+/g, "")
    .replace(/<<\S*/g, "")
    .trim()
    .split(/\s+/)
    .slice(1)
    .filter((a) => a && a !== "<" && !a.startsWith("-") && !/^\d+$/.test(a));

const isBulk = (stage, files) => /[*?]|\$\(|`/.test(stage) || files.length > 2;

export function checkShellFileIo(cmd) {
  if (/^\s*(orca|orca\.exe|orca\.cmd|orca-dev)\b/i.test(cmd)) return null;
  if (INLINE_CODE.test(cmd) && FILE_IO.test(cmd)) {
    return `Inline script doing file I/O. ${READ_HINT} To change files: replace_file_content/write_to_file, or write a script file first and run it.`;
  }
  const masked = cmd.replace(HEREDOC, "<<H$3").replace(QUOTED, "Q");
  for (const segment of masked.split(/&&|\|\||[;\n]/)) {
    const trimmedSeg = segment.trim();
    const hasPipe = trimmedSeg.includes("|");
    const stage = trimmedSeg.split("|")[0].trim().replace(/^(\w+=\S*\s+)+/, "");
    const rawName = (stage.split(/\s+/)[0] ?? "").replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|ps1)$/i, "");
    const name = rawName.toLowerCase();
    const args = stage.split(/\s+/).slice(1);

    if (["cat", "nl", "less", "more", "type", "gc", "get-content"].includes(name)) {
      if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${WRITE_HINT}`;
      if (!hasPipe && nonFlagArgs(stage).length === 1 && !/[*?]/.test(stage)) {
        return `Shell single-file read. ${READ_HINT}`;
      }
    } else if (["head", "tail"].includes(name)) {
      if (!hasPipe && nonFlagArgs(stage).length) return `Shell file read. ${READ_HINT}`;
    } else if (["echo", "printf", "write-output"].includes(name)) {
      if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${WRITE_HINT}`;
    } else if (["set-content", "sc", "out-file"].includes(name)) {
      if (!/[*?]/.test(stage)) return `Shell write to a file. ${WRITE_HINT}`;
    } else if (name === "sed" || name === "perl") {
      const inPlace = args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === "--in-place");
      let hasScript = false;
      const operands = [];
      for (let i = 0; i < args.length; i++) {
        if (/^-[a-zA-Z]*[ef]$/.test(args[i]) || args[i] === "--expression") hasScript = !!++i;
        else if (!args[i].startsWith("-")) operands.push(args[i]);
      }
      const files = hasScript ? operands : operands.slice(1);
      if (inPlace && !isBulk(stage, files)) return `Shell in-place edit. ${EDIT_HINT}`;
      if (!inPlace && name === "sed" && !hasPipe && files.length) return `Shell file read via sed. ${READ_HINT}`;
    }
  }
  return null;
}

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

let payload = {};
try {
  payload = JSON.parse(raw.replace(/^\uFEFF/, ""));
} catch {
  allow();
}

const tool = payload.toolCall?.name ?? "";
const args = payload.toolCall?.args ?? {};
const convKey = safeId(payload.conversationId);
const baseCwd = payload.cwd || payload.workspacePaths?.[0] || process.cwd();

const flagDir = join(tmpdir(), "agy-codegraph-first");
const flag = join(flagDir, convKey);

// 1. Sensitive path protection on file read tools
if (READ_TOOLS.has(tool)) {
  const readPath = args.Path ?? args.AbsolutePath ?? args.absolute_path ?? args.FilePath ?? args.file_path ?? args.path;
  const deniedReason = isDeniedReadPath(readPath, baseCwd);
  if (deniedReason) deny(deniedReason);
  if (readPath) recordLoad(convKey, { path: resolve(baseCwd, String(readPath)) });
  allow();
}

// 2. CodeGraph MCP tool calls (both eager `*codegraph*` and lazy ACP `call_mcp_tool` envelope)
const isLazyCodegraph =
  tool === "call_mcp_tool" &&
  (String(args.ServerName ?? "").toLowerCase() === "codegraph" || /codegraph/i.test(String(args.ToolName ?? "")));
if (/codegraph/i.test(tool) || isLazyCodegraph) {
  const innerArgs = isLazyCodegraph && typeof args.Arguments === "object" && args.Arguments ? args.Arguments : args;
  const target = resolve(baseCwd, innerArgs.projectPath ?? innerArgs.path ?? ".");
  const git = findUp(target, ".git");
  if (git && !existsSync(join(git, DB)) && existsSync(CLI)) {
    spawnSync(process.execPath, [CLI, "init", "-y", "--local-only", git], { stdio: "ignore", windowsHide: true });
  }
  mkdirSync(flagDir, { recursive: true });
  writeFileSync(flag, "");
  allow();
}

// 3. File edit/write tools: block credential edits & record target path for PostToolUse Prettier
if (EDIT_TOOLS.has(tool)) {
  const rawTarget = args.Path ?? args.TargetFile ?? args.target_file ?? args.FilePath ?? args.file_path ?? args.path ?? "";
  if (rawTarget) {
    const normTarget = resolve(baseCwd, String(rawTarget)).replace(/\\/g, "/");
    if (/\/(\.ssh|\.aws|\.gnupg|\.config\/gh-agent-bots)(\/|$)/i.test(normTarget)) {
      deny("Modifying ~/.ssh, ~/.aws, ~/.gnupg, or ~/.config/gh-agent-bots is blocked by security policy.");
    }
    const skillsReason = checkEdit(convKey, normTarget, "gemini");
    if (skillsReason) deny(skillsReason);
    try {
      const editDir = join(tmpdir(), "agy-last-edit");
      mkdirSync(editDir, { recursive: true });
      writeFileSync(
        join(editDir, `${convKey}.json`),
        JSON.stringify({ file: String(rawTarget), stepIdx: payload.stepIdx ?? 0 }),
      );
    } catch {
      // Ignore temp state errors
    }
  }
  allow();
}

// 4. Shell commands (run_command / shell)
if (tool === "run_command" || tool === "shell") {
  const cmd = String(args.CommandLine ?? args.command_line ?? args.command ?? "");
  const cmdCwd = resolve(baseCwd, args.Cwd ?? args.cwd ?? ".");

  // Agents never act as the user's GitHub account: deny before any ask
  const personalReason = checkPersonalGit(cmd) ?? checkPersonalGh(cmd);
  if (personalReason) deny(personalReason);

  // Confirmation gate: any git push (mirrors Claude's `Bash(git push *)` ask rule) and destructive git
  const gitReason = checkGitGuardrails(cmd);
  if (gitReason) ask(gitReason);
  if (/^\s*git\s+push\b/m.test(cmd)) ask("Confirm git push.");

  // gh as the Gemini bot: refresh its token; ask for gh pr merge.
  // Antigravity shells run without a profile or env config, so each gh command sets GH_CONFIG_DIR inline.
  const ghReason = await checkGh(cmd, "gemini");
  if (ghReason) ask(ghReason);
  if (ghInvocations(cmd).length && !BOT_GH_CONFIG_DIR.test(cmd)) {
    deny(
      `Run gh as inrixia-gemini[bot]: start the command with $env:GH_CONFIG_DIR="${ghConfigDir("gemini")}"; (bash: GH_CONFIG_DIR="..." gh ...).`,
    );
  }

  // Shell file-I/O guard
  const ioReason = checkShellFileIo(cmd);
  if (ioReason) deny(ioReason);

  // CodeGraph CLI or search gate inside git repos
  const isCgCmd = CODEGRAPH_CMD.test(cmd);
  const isSearchCmd = SEARCH_CMD.test(cmd);
  if (isCgCmd || isSearchCmd) {
    const git = findUp(cmdCwd, ".git");
    if (git && !existsSync(join(git, DB))) {
      const built =
        existsSync(CLI) &&
        spawnSync(process.execPath, [CLI, "init", "-y", "--local-only", git], {
          stdio: "ignore",
          windowsHide: true,
        }).status === 0;
      if (built && !isCgCmd) {
        deny(
          `Built a CodeGraph index for ${git} just now. Query it first: codegraph_explore (projectPath "${git}") or \`codegraph explore "<symbols or question>"\`.`,
        );
      }
    }
    if (isCgCmd) {
      mkdirSync(flagDir, { recursive: true });
      writeFileSync(flag, "");
      allow();
    }
    const root = git ?? findUp(cmdCwd, DB);
    if (root && !existsSync(flag)) {
      deny(
        `CodeGraph index at ${root}. Query it first: codegraph_explore (projectPath "${root}") or \`codegraph explore "<symbols or question>"\`. rg/fd unlock for the rest of the session after one CodeGraph call.`,
      );
    }
  }

  allow();
}

allow();
