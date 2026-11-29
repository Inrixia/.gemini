import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const HOOK_PATH = join(import.meta.dirname, "pre-tool.mjs");
const SOURCE_HOOKS_DIR = process.env.CLAUDE_HOOKS_DIR ?? join(homedir(), ".claude", "hooks");
const REQUIRED_SKILLS = ["code-design", "code-readability", "typescript"];

describe("pre-tool skills-first gate", () => {
  let tempRoot;
  let homeDir;
  let repoDir;
  let conversationId;

  const runHook = (name, args) => {
    const result = spawnSync(process.execPath, [HOOK_PATH], {
      input: JSON.stringify({ toolCall: { name, args }, conversationId, cwd: repoDir }),
      encoding: "utf8",
      env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir },
    });
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout);
  };

  const skillPath = (skill) => join(homeDir, ".claude", "skills", skill, "SKILL.md");

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "pre-tool-e2e-"));
    homeDir = join(tempRoot, "home");
    repoDir = join(tempRoot, "repo");
    conversationId = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    cpSync(SOURCE_HOOKS_DIR, join(homeDir, ".claude", "hooks"), { recursive: true });
    for (const skill of REQUIRED_SKILLS) {
      const skillDir = join(homeDir, ".claude", "skills", skill);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "");
    }
    mkdirSync(join(repoDir, ".git"), { recursive: true });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
    rmSync(join(tmpdir(), "skills-first", conversationId), { force: true });
    rmSync(join(tmpdir(), "agy-last-edit", `${conversationId}.json`), { force: true });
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
});
