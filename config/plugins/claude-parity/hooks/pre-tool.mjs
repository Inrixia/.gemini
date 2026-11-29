// Antigravity PreToolUse hook (claude-parity):
// Mirrors ~/.claude/settings.json & ~/.claude/hooks/{codegraph-first.mjs,bash-file-io.mjs,agent-gh-token.mjs}:
// - Sensitive path guard (.env, ~/.ssh, ~/.aws, ~/.gnupg, ~/.config/gh-agent-bots, *.generated.*) on file read tools.
// - CodeGraph-first indexing & search gate in git repos/worktrees before rg/grep/fd/find
//   (supports eager MCP, lazy ACP call_mcp_tool, and CLI `codegraph explore`).
// - Shell file-I/O guard on run_command/shell (directing single-file reads/edits/writes to view_file,
//   replace_file_content, write_to_file while allowing orca, codegraph, rg, fd, sg, jq, bulk ops).
// - Records edited target file per conversation so PostToolUse can run Prettier even in ACP mode.
// - Asks before git push and destructive git (~/.claude/hooks/git-guardrails.mjs).
// - Refreshes the Gemini bot's gh token; asks before gh pr merge; denies the user's gh/git credentials.
// - Denies code edits until code-design, code-readability and the file's language skills are loaded (~/.claude/hooks/skills-first.mjs).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const claudeHooksUrl = pathToFileURL(join(homedir(), ".claude", "hooks")).href;
const { checkGh, checkPersonalGh, ghConfigDir, ghInvocations, hasBotGhConfigDir } = await import(
  `${claudeHooksUrl}/agent-gh-token.mjs`
);
const { checkShellFileIo } = await import(`${claudeHooksUrl}/bash-file-io.mjs`);
const {
  builtIndexReason,
  CODEGRAPH_DB,
  ensureIndexed,
  isCodegraphCommand,
  isSearchCommand,
  searchGateReason,
} = await import(`${claudeHooksUrl}/codegraph-first.mjs`);
const { findUp } = await import(`${claudeHooksUrl}/findUp.mjs`);
const { check: checkGitGuardrails, checkPersonalGit, hasGitPush } = await import(
  `${claudeHooksUrl}/git-guardrails.mjs`
);
const { readHookInput, safeId } = await import(`${claudeHooksUrl}/hookIo.mjs`);
const { checkEdit, recordLoad } = await import(`${claudeHooksUrl}/skills-first.mjs`);

const READ_TOOLS = new Set(["view_file", "read_file", "client_view_file"]);
export const EDIT_TOOLS = new Set([
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
  "create_file",
  "edit_file",
  "write_file",
  "client_create_file",
  "client_edit_file",
]);

const ENV_FILE = /^\.env(\..+)?$/i;
const SAFE_ENV_FILE = /^\.env\.(example|sample|template|test)$/i;
const CREDENTIAL_DIR = /\/(\.ssh|\.aws|\.gnupg|\.config\/gh-agent-bots)(\/|$)/i;
const GENERATED_FILE = /\.generated\.[^/]+$/i;
const CODEGRAPH_NAME = /codegraph/i;
const BACKSLASH = /\\/g;

const respond = (obj) => {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
};
const allow = () => respond({ decision: "allow" });
const deny = (reason) => respond({ decision: "deny", reason });
const ask = (reason) => respond({ decision: "ask", reason });

const getReadTarget = (toolInput) =>
  toolInput.Path ??
  toolInput.AbsolutePath ??
  toolInput.absolute_path ??
  toolInput.FilePath ??
  toolInput.file_path ??
  toolInput.path ??
  null;

export const getEditTarget = (toolInput, baseCwd = process.cwd()) => {
  const raw =
    toolInput.Path ??
    toolInput.TargetFile ??
    toolInput.target_file ??
    toolInput.FilePath ??
    toolInput.file_path ??
    toolInput.path;
  return raw ? resolve(baseCwd, String(raw)) : null;
};

export const lastEditMarkerPath = (convKey) => join(tmpdir(), "agy-last-edit", `${convKey}.json`);

const codegraphFlagPath = (convKey) => join(tmpdir(), "agy-codegraph-first", convKey);

export const unlockCodegraphSearch = (convKey) => {
  const flag = codegraphFlagPath(convKey);
  mkdirSync(dirname(flag), { recursive: true });
  writeFileSync(flag, "");
};

export const isCodegraphToolCall = (tool, args = {}) => {
  const isCodegraphServer = String(args.ServerName ?? "").toLowerCase() === "codegraph";
  const isCodegraphTool = CODEGRAPH_NAME.test(String(args.ToolName ?? ""));
  const isLazyCodegraph = tool === "call_mcp_tool" && (isCodegraphServer || isCodegraphTool);
  return CODEGRAPH_NAME.test(tool) || isLazyCodegraph;
};

const checkReadPath = (rawPath, cwd = process.cwd()) => {
  if (!rawPath) return null;
  const normalizedPath = resolve(cwd, String(rawPath)).replace(BACKSLASH, "/");
  const fileName = basename(normalizedPath);

  if (ENV_FILE.test(fileName) && !SAFE_ENV_FILE.test(fileName)) {
    return "Reading .env files is blocked by security policy.";
  }
  if (CREDENTIAL_DIR.test(normalizedPath)) {
    return "Reading ~/.ssh, ~/.aws, ~/.gnupg, or ~/.config/gh-agent-bots is blocked by security policy.";
  }
  if (GENERATED_FILE.test(fileName)) {
    return "Reading *.generated.* files is blocked; inspect source definitions instead.";
  }
  return null;
};

if (import.meta.main) {
  let payload = {};
  try {
    payload = await readHookInput();
  } catch {
    allow();
  }

  const tool = payload.toolCall?.name ?? "";
  const args = payload.toolCall?.args ?? {};
  const convKey = safeId(payload.conversationId);
  const baseCwd = payload.cwd || payload.workspacePaths?.[0] || process.cwd();

  // Sensitive path protection on file read tools
  if (READ_TOOLS.has(tool)) {
    const readPath = getReadTarget(args);
    const deniedReason = checkReadPath(readPath, baseCwd);
    if (deniedReason) deny(deniedReason);

    if (readPath) recordLoad(convKey, { path: resolve(baseCwd, String(readPath)) });
    allow();
  }

  // CodeGraph MCP tool calls (both eager `*codegraph*` and lazy ACP `call_mcp_tool` envelope)
  if (isCodegraphToolCall(tool, args)) {
    const hasInnerArgs = tool === "call_mcp_tool" && typeof args.Arguments === "object" && args.Arguments !== null;
    const innerArgs = hasInnerArgs ? args.Arguments : args;
    const target = resolve(baseCwd, innerArgs.projectPath ?? innerArgs.path ?? ".");
    ensureIndexed(target);

    unlockCodegraphSearch(convKey);
    allow();
  }

  // File edit/write tools: block credential edits & record target path for PostToolUse Prettier
  if (EDIT_TOOLS.has(tool)) {
    const target = getEditTarget(args, baseCwd);
    if (target) {
      const normalizedTarget = target.replace(BACKSLASH, "/");
      if (CREDENTIAL_DIR.test(normalizedTarget)) {
        deny("Modifying ~/.ssh, ~/.aws, ~/.gnupg, or ~/.config/gh-agent-bots is blocked by security policy.");
      }

      const skillsReason = checkEdit(convKey, normalizedTarget, "gemini");
      if (skillsReason) deny(skillsReason);

      try {
        const markerPath = lastEditMarkerPath(convKey);
        mkdirSync(dirname(markerPath), { recursive: true });
        writeFileSync(markerPath, JSON.stringify({ file: target, stepIdx: payload.stepIdx ?? null }));
      } catch {
        // Ignore temp state errors
      }
    }
    allow();
  }

  // Shell commands (run_command / shell)
  if (tool === "run_command" || tool === "shell") {
    const cmd = String(args.CommandLine ?? args.command_line ?? args.command ?? "");
    const cmdCwd = resolve(baseCwd, args.Cwd ?? args.cwd ?? ".");

    // Agents never act as the user's GitHub account: deny before any ask
    const personalReason = checkPersonalGit(cmd) ?? checkPersonalGh(cmd);
    if (personalReason) deny(personalReason);

    // Confirmation gate: any git push (mirrors Claude's `Bash(git push *)` ask rule) and destructive git
    const gitReason = checkGitGuardrails(cmd);
    if (gitReason) ask(gitReason);
    if (hasGitPush(cmd)) ask("Confirm git push.");

    // gh as the Gemini bot: refresh its token; ask for gh pr merge.
    // Antigravity shells run without a profile or env config, so each gh command sets GH_CONFIG_DIR inline.
    const ghReason = await checkGh(cmd, "gemini");
    if (ghReason) ask(ghReason);
    if (ghInvocations(cmd).length && !hasBotGhConfigDir(cmd)) {
      deny(
        `Run gh as inrixia-gemini[bot]: start the command with $env:GH_CONFIG_DIR="${ghConfigDir("gemini")}"; (bash: GH_CONFIG_DIR="..." gh ...).`,
      );
    }

    // Shell file-I/O guard
    const ioReason = checkShellFileIo(cmd, "gemini");
    if (ioReason) deny(ioReason);

    // CodeGraph CLI or search gate inside git repos
    const isCodegraphCli = isCodegraphCommand(cmd);
    const isSearch = isSearchCommand(cmd);
    if (isCodegraphCli || isSearch) {
      const { gitRoot, built } = ensureIndexed(cmdCwd);
      if (built && !isCodegraphCli) {
        deny(builtIndexReason(gitRoot));
      }
      if (isCodegraphCli) {
        unlockCodegraphSearch(convKey);
        allow();
      }
      const missingGitIndex = Boolean(gitRoot && !existsSync(join(gitRoot, CODEGRAPH_DB)));
      const indexRoot = missingGitIndex ? null : (gitRoot ?? findUp(cmdCwd, CODEGRAPH_DB));
      if (indexRoot && !existsSync(codegraphFlagPath(convKey))) {
        deny(searchGateReason(indexRoot, "rg/fd"));
      }
    }

    allow();
  }

  allow();
}
