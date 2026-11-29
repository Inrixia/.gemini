import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";

const HOOK_PATH = join(import.meta.dirname, "pre-tool.mjs");
const SOURCE_HOOKS_DIR = process.env.CLAUDE_HOOKS_DIR ?? join(homedir(), ".claude", "hooks");
const REQUIRED_SKILLS = ["code-design", "code-readability", "typescript"];

describe("pre-tool", () => {
  let tempRoot;
  let homeDir;
  let repoDir;
  let indexedRepo;
  let conversationId;

  const runHook = (name, args, extra = {}) => {
    const result = spawnSync(process.execPath, [HOOK_PATH], {
      input: JSON.stringify({ toolCall: { name, args }, conversationId, cwd: repoDir, ...extra }),
      encoding: "utf8",
      env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir },
    });
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout);
  };

  const skillPath = (skill) => join(homeDir, ".claude", "skills", skill, "SKILL.md");

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "pre-tool-e2e-"));
    homeDir = join(tempRoot, "home");
    repoDir = join(tempRoot, "repo");
    indexedRepo = join(tempRoot, "indexed-repo");

    cpSync(SOURCE_HOOKS_DIR, join(homeDir, ".claude", "hooks"), { recursive: true });
    for (const skill of REQUIRED_SKILLS) {
      const skillDir = join(homeDir, ".claude", "skills", skill);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "");
    }
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    mkdirSync(join(indexedRepo, ".git"), { recursive: true });
    mkdirSync(join(indexedRepo, ".codegraph"), { recursive: true });
    writeFileSync(join(indexedRepo, ".codegraph", "codegraph.db"), "");
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    conversationId = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  });

  afterEach(() => {
    rmSync(join(tmpdir(), "skills-first", conversationId), { force: true });
    rmSync(join(tmpdir(), "agy-last-edit", `${conversationId}.json`), { force: true });
    rmSync(join(tmpdir(), "agy-codegraph-first", conversationId), { force: true });
  });

  test("denies editing a code file until required skills are loaded", () => {
    const decision = runHook("replace_file_content", { TargetFile: join(repoDir, "a.ts") });

    expect(decision.decision).toBe("deny");
    expect(decision.reason).toMatch(/view_file each:/);
    expect(decision.reason).toContain("code-design");
  });

  test("allows writing a non-code file without loading skills", () => {
    const decision = runHook("write_to_file", { TargetFile: join(repoDir, "notes.md") });

    expect(decision.decision).toBe("allow");
  });

  test("keeps denying until every required skill is viewed", () => {
    runHook("view_file", { AbsolutePath: skillPath("code-design") });

    const decision = runHook("replace_file_content", { TargetFile: join(repoDir, "a.ts") });

    expect(decision.decision).toBe("deny");
    expect(decision.reason).toContain("code-readability");
    expect(decision.reason).toContain("typescript");
  });

  test("allows editing a code file after viewing every required SKILL.md", () => {
    for (const skill of REQUIRED_SKILLS) {
      runHook("view_file", { AbsolutePath: skillPath(skill) });
    }

    const decision = runHook("replace_file_content", { TargetFile: join(repoDir, "a.ts") });

    expect(decision.decision).toBe("allow");
  });

  test.for([
    [".env", "deny"],
    [".env.example", "allow"],
    [".ssh/id_rsa", "deny"],
    ["schema.generated.ts", "deny"],
  ])("read-path guard %s -> %s", ([target, expected]) => {
    const decision = runHook("view_file", { AbsolutePath: join(repoDir, target) });

    expect(decision.decision).toBe(expected);
  });

  test.for([
    "cat a.ts",
    "cat package.json | jq .version",
  ])("denies shell file I/O with Antigravity hint: %s", (cmd) => {
    const decision = runHook("run_command", { CommandLine: cmd });

    expect(decision.decision).toBe("deny");
    expect(decision.reason).toContain("view_file");
  });

  test("asks before compound cd && git push via hasGitPush", () => {
    const decision = runHook("run_command", { CommandLine: "cd r && git push" });

    expect(decision.decision).toBe("ask");
    expect(decision.reason).toContain("Confirm git push");
  });

  test("does not gate a heredoc line starting with git push", () => {
    const decision = runHook("run_command", { CommandLine: "git commit -F - <<'EOF'\ngit push\nEOF" });

    expect(decision.decision).toBe("allow");
  });

  test("denies personal gh auth and allows non-gh echo", () => {
    const personal = runHook("run_command", { CommandLine: "GH_TOKEN=tok gh pr list" });
    const missingBotEnv = runHook("run_command", { CommandLine: "gh pr list" });
    const echoGh = runHook("run_command", { CommandLine: "echo gh" });

    expect(personal.decision).toBe("deny");
    expect(personal.reason).toContain("personal account");
    expect(missingBotEnv.decision).toBe("deny");
    expect(missingBotEnv.reason).toContain("GH_CONFIG_DIR");
    expect(echoGh.decision).toBe("allow");
  });

  test("blocks compound search in an indexed repo until CodeGraph is queried", () => {
    const blocked = runHook("run_command", { CommandLine: "cd sub && rg foo" }, { cwd: indexedRepo });
    expect(blocked.decision).toBe("deny");
    expect(blocked.reason).toMatch(/Query it first/);
    expect(blocked.reason).toMatch(/rg\/fd unlock/);

    const explore = runHook(
      "call_mcp_tool",
      { ServerName: "codegraph", ToolName: "codegraph_explore", Arguments: { projectPath: indexedRepo } },
      { cwd: indexedRepo },
    );
    expect(explore.decision).toBe("allow");

    const unlocked = runHook("run_command", { CommandLine: "cd sub && rg foo" }, { cwd: indexedRepo });
    expect(unlocked.decision).toBe("allow");
  });
});
