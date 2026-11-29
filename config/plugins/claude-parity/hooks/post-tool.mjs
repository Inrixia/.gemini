// Antigravity PostToolUse hook (claude-parity):
// - Unlocks CodeGraph search flag after any codegraph MCP or CLI tool succeeds.
// - Auto-formats edited/written files with Prettier when the project has a Prettier config
//   (supports both Standalone Antigravity toolCall payload and Orca ACP stepIdx handoff).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const CONFIGS = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.json5",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.toml",
].concat(["js", "cjs", "mjs", "ts"].flatMap((ext) => [`.prettierrc.${ext}`, `prettier.config.${ext}`]));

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

const CODEGRAPH_NAME = /codegraph/i;
const CODEGRAPH_CMD = /^\s*codegraph(\.cmd|\.exe)?\s/i;
const IGNORED_PATH = /[\\/](node_modules|\.git)[\\/]/;

const hasPrettierKey = (pkg) => {
  try {
    return "prettier" in JSON.parse(readFileSync(pkg, "utf8"));
  } catch {
    return false;
  }
};

const safeId = (id) => String(id || "default").replace(/[^a-zA-Z0-9._-]/g, "_");

const done = () => {
  process.stdout.write("{}");
  process.exit(0);
};

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

let payload = {};
try {
  payload = JSON.parse(raw.replace(/^\uFEFF/, ""));
} catch {
  done();
}

const tool = payload.toolCall?.name ?? "";
const args = payload.toolCall?.args ?? {};
const convKey = safeId(payload.conversationId);

const isCodegraphServer = String(args.ServerName ?? "").toLowerCase() === "codegraph";
const isCodegraphTool = CODEGRAPH_NAME.test(String(args.ToolName ?? ""));
const isLazyCodegraph = tool === "call_mcp_tool" && (isCodegraphServer || isCodegraphTool);
const isDirectCodegraph = CODEGRAPH_NAME.test(tool);
const isShellTool = tool === "run_command" || tool === "shell";
const isCodegraphCli = isShellTool && CODEGRAPH_CMD.test(args.CommandLine ?? args.command ?? "");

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
const markerPath = join(tmpdir(), "agy-last-edit", `${convKey}.json`);

if (EDIT_TOOLS.has(tool)) {
  targetFile = args.Path ?? args.TargetFile ?? args.target_file ?? args.FilePath ?? args.file_path ?? args.path ?? null;
  try {
    if (existsSync(markerPath)) unlinkSync(markerPath);
  } catch {
    // Ignore
  }
} else if (!tool && existsSync(markerPath)) {
  try {
    const saved = JSON.parse(readFileSync(markerPath, "utf8"));
    unlinkSync(markerPath);
    if (!payload.stepIdx || !saved.stepIdx || payload.stepIdx === saved.stepIdx) {
      targetFile = saved.file;
    }
  } catch {
    // Ignore
  }
}

if (targetFile && !payload.error) {
  if (IGNORED_PATH.test(targetFile) || !existsSync(targetFile)) done();

  let root = dirname(targetFile);
  for (;;) {
    if (CONFIGS.some((c) => existsSync(join(root, c))) || hasPrettierKey(join(root, "package.json"))) break;
    const up = dirname(root);
    if (up === root || existsSync(join(root, ".git"))) done();
    root = up;
  }

  let pkgPath;
  try {
    pkgPath = createRequire(join(root, "noop.js")).resolve("prettier/package.json");
  } catch {
    pkgPath = join(dirname(process.execPath), "node_modules", "prettier", "package.json");
    if (!existsSync(pkgPath)) done();
  }

  try {
    const { bin } = JSON.parse(readFileSync(pkgPath, "utf8"));
    const binPath = join(dirname(pkgPath), typeof bin === "string" ? bin : bin.prettier);
    execFileSync(process.execPath, [binPath, "--write", "--ignore-unknown", "--log-level", "silent", targetFile], {
      cwd: root,
      stdio: "ignore",
      windowsHide: true,
      timeout: 15000,
    });
  } catch {
    // Leave as-is on mid-edit syntax error
  }
}

done();
