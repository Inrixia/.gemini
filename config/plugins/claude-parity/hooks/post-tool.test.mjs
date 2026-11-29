import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";

const PRE_TOOL_PATH = join(import.meta.dirname, "pre-tool.mjs");
const POST_TOOL_PATH = join(import.meta.dirname, "post-tool.mjs");
const SOURCE_HOOKS_DIR = process.env.CLAUDE_HOOKS_DIR ?? join(homedir(), ".claude", "hooks");

describe("post-tool", () => {
  let tempRoot;
  let homeDir;
  let repoDir;
  let conversationId;

  const runHook = (hookPath, payload, spawnCwd = tempRoot) => {
    const result = spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId, cwd: repoDir, ...payload }),
      cwd: spawnCwd,
      encoding: "utf8",
      env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir },
    });
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout);
  };

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "post-tool-e2e-"));
    homeDir = join(tempRoot, "home");
    repoDir = join(tempRoot, "repo");

    cpSync(SOURCE_HOOKS_DIR, join(homeDir, ".claude", "hooks"), { recursive: true });
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    writeFileSync(join(repoDir, ".prettierrc"), "{}\n");
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    conversationId = `post-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  });

  afterEach(() => {
    rmSync(join(tmpdir(), "agy-last-edit", `${conversationId}.json`), { force: true });
    rmSync(join(tmpdir(), "agy-codegraph-first", conversationId), { force: true });
  });

  test("formats edited file on direct edit tool with relative target path", () => {
    const target = join(repoDir, "direct.js");
    writeFileSync(target, "const  a=1");

    runHook(POST_TOOL_PATH, { toolCall: { name: "replace_file_content", args: { TargetFile: "direct.js" } } });

    expect(readFileSync(target, "utf8")).toBe("const a = 1;\n");
  });

  test("formats ACP edit when both pre-tool and post-tool run on stepIdx 0", () => {
    const target = join(repoDir, "step0.json");
    runHook(PRE_TOOL_PATH, {
      toolCall: { name: "write_to_file", args: { TargetFile: "step0.json" } },
      stepIdx: 0,
    });
    writeFileSync(target, '{"a":1}');

    runHook(POST_TOOL_PATH, { stepIdx: 0 });

    expect(readFileSync(target, "utf8")).toBe('{ "a": 1 }\n');
  });

  test("ignores stale stepIdx 0 marker when post-tool runs on a different stepIdx", () => {
    const target = join(repoDir, "stale-zero.json");
    runHook(PRE_TOOL_PATH, {
      toolCall: { name: "write_to_file", args: { TargetFile: "stale-zero.json" } },
      stepIdx: 0,
    });
    writeFileSync(target, '{"a":1}');

    runHook(POST_TOOL_PATH, { stepIdx: 1 });

    expect(readFileSync(target, "utf8")).toBe('{"a":1}');
  });

  test("ignores stale non-zero marker when post-tool runs on stepIdx 0", () => {
    const target = join(repoDir, "stale-nonzero.json");
    runHook(PRE_TOOL_PATH, {
      toolCall: { name: "write_to_file", args: { TargetFile: "stale-nonzero.json" } },
      stepIdx: 2,
    });
    writeFileSync(target, '{"a":1}');

    runHook(POST_TOOL_PATH, { stepIdx: 0 });

    expect(readFileSync(target, "utf8")).toBe('{"a":1}');
  });

  test("unlocks CodeGraph flag for compound codegraph CLI but not echo", () => {
    const flag = join(tmpdir(), "agy-codegraph-first", conversationId);

    runHook(POST_TOOL_PATH, { toolCall: { name: "run_command", args: { CommandLine: "echo codegraph explore x" } } });
    expect(existsSync(flag)).toBe(false);

    runHook(POST_TOOL_PATH, {
      toolCall: { name: "run_command", args: { CommandLine: "cd sub && codegraph explore x" } },
    });
    expect(existsSync(flag)).toBe(true);
  });
});
