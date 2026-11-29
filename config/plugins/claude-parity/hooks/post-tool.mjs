// Antigravity PostToolUse hook (claude-parity):
// - Unlocks CodeGraph search flag after any codegraph MCP or CLI tool succeeds.
// - Auto-formats edited/written files with Prettier when the project has a Prettier config
//   (supports both Standalone Antigravity toolCall payload and Orca ACP stepIdx handoff).
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EDIT_TOOLS, getEditTarget, lastEditMarkerPath } from "./pre-tool.mjs";

const claudeHooksUrl = pathToFileURL(join(homedir(), ".claude", "hooks")).href;
const { isCodegraphCommand } = await import(`${claudeHooksUrl}/codegraph-first.mjs`);
const { readHookInput, safeId } = await import(`${claudeHooksUrl}/hookIo.mjs`);
const { formatFile } = await import(`${claudeHooksUrl}/prettier-format.mjs`);

const CODEGRAPH_NAME = /codegraph/i;

const done = () => {
  process.stdout.write("{}");
  process.exit(0);
};

if (import.meta.main) {
  let payload = {};
  try {
    payload = await readHookInput();
  } catch {
    done();
  }

  const tool = payload.toolCall?.name ?? "";
  const args = payload.toolCall?.args ?? {};
  const convKey = safeId(payload.conversationId);
  const baseCwd = payload.cwd || payload.workspacePaths?.[0] || process.cwd();

  const isCodegraphServer = String(args.ServerName ?? "").toLowerCase() === "codegraph";
  const isCodegraphTool = CODEGRAPH_NAME.test(String(args.ToolName ?? ""));
  const isLazyCodegraph = tool === "call_mcp_tool" && (isCodegraphServer || isCodegraphTool);
  const isDirectCodegraph = CODEGRAPH_NAME.test(tool);
  const isShellTool = tool === "run_command" || tool === "shell";
  const shellCmd = String(args.CommandLine ?? args.command_line ?? args.command ?? "");
  const isCodegraphCli = isShellTool && isCodegraphCommand(shellCmd);

  if (isDirectCodegraph || isLazyCodegraph || isCodegraphCli) {
    try {
      const flagDir = join(tmpdir(), "agy-codegraph-first");
      mkdirSync(flagDir, { recursive: true });
      writeFileSync(join(flagDir, convKey), "");
    } catch {
      // Ignore
    }
    done();
  }

  let targetFile = null;
  const markerPath = lastEditMarkerPath(convKey);

  if (EDIT_TOOLS.has(tool)) {
    targetFile = getEditTarget(args, baseCwd);
    try {
      if (existsSync(markerPath)) unlinkSync(markerPath);
    } catch {
      // Ignore
    }
  } else if (!tool && existsSync(markerPath)) {
    try {
      const saved = JSON.parse(readFileSync(markerPath, "utf8"));
      unlinkSync(markerPath);
      if (payload.stepIdx == null || saved.stepIdx == null || payload.stepIdx === saved.stepIdx) {
        targetFile = saved.file;
      }
    } catch {
      // Ignore
    }
  }

  if (targetFile && !payload.error) {
    formatFile(targetFile);
  }

  done();
}
