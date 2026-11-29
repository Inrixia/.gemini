import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { findLatestPonytailDir, healHardlinkPair, readPonytailNote } from "./session-start.mjs";

const HOOK_PATH = join(import.meta.dirname, "session-start.mjs");
const SOURCE_HOOKS_DIR = process.env.CLAUDE_HOOKS_DIR ?? join(homedir(), ".claude", "hooks");

const createPonytailVersion = (cacheDir, version, marker, mode = "full") => {
  const hooksDir = join(cacheDir, version, "hooks");
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(join(hooksDir, "ponytail-runtime.js"), `exports.readMode = () => ${JSON.stringify(mode)};\n`);
  writeFileSync(
    join(hooksDir, "ponytail-instructions.js"),
    `exports.getPonytailInstructions = (activeMode) => "PONYTAIL:${marker}:" + activeMode;\n`,
  );
};

describe("session-start", () => {
  let tempRoot;
  let homeDir;
  let appDataDir;

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "session-start-e2e-"));
    homeDir = join(tempRoot, "home");
    appDataDir = join(tempRoot, "custom-appdata");

    cpSync(SOURCE_HOOKS_DIR, join(homeDir, ".claude", "hooks"), { recursive: true });
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  test("findLatestPonytailDir sorts numerically (1.10.0 > 1.9.0) and ignores stray files", () => {
    const cacheDir = join(tempRoot, "ponytail-cache-unit");
    mkdirSync(join(cacheDir, "1.9.0"), { recursive: true });
    mkdirSync(join(cacheDir, "1.10.0"), { recursive: true });
    writeFileSync(join(cacheDir, "9.9.9"), "stray file");

    expect(findLatestPonytailDir(cacheDir)).toBe(join(cacheDir, "1.10.0"));
    expect(findLatestPonytailDir(join(tempRoot, "missing-dir"))).toBeNull();
  });

  test("healHardlinkPair links missing peer and replaces older unlinked file", () => {
    const pairDir = join(tempRoot, "hardlink-pair");
    mkdirSync(pairDir, { recursive: true });

    const first = join(pairDir, "a.json");
    const second = join(pairDir, "b.json");
    writeFileSync(first, "old");
    healHardlinkPair(first, second);
    expect(statSync(first).ino).toBe(statSync(second).ino);

    // Break hardlink and make second newer than first
    rmSync(second);
    writeFileSync(second, "new");
    const past = new Date(Date.now() - 60_000);
    utimesSync(first, past, past);

    healHardlinkPair(first, second);
    expect(readFileSync(first, "utf8")).toBe("new");
    expect(statSync(first).ino).toBe(statSync(second).ino);
  });

  test("readPonytailNote reads active mode from latest version and returns null when off", () => {
    const activeHome = join(tempRoot, "ponytail-active-home");
    const activeCache = join(activeHome, ".claude", "plugins", "cache", "ponytail", "ponytail");
    createPonytailVersion(activeCache, "1.9.0", "OLD");
    createPonytailVersion(activeCache, "1.10.0", "NEW");
    expect(readPonytailNote(activeHome)).toBe("PONYTAIL:NEW:full");

    const offHome = join(tempRoot, "ponytail-off-home");
    const offCache = join(offHome, ".claude", "plugins", "cache", "ponytail", "ponytail");
    createPonytailVersion(offCache, "1.0.0", "OFF", "off");
    expect(readPonytailNote(offHome)).toBeNull();
  });

  test("picks 1.10.0 over 1.9.0 and ignores stray files on SessionStart", () => {
    const cacheDir = join(homeDir, ".claude", "plugins", "cache", "ponytail", "ponytail");
    createPonytailVersion(cacheDir, "1.9.0", "OLD");
    createPonytailVersion(cacheDir, "1.10.0", "NEW");
    writeFileSync(join(cacheDir, "9.9.9"), "stray file");

    const result = spawnSync(process.execPath, [HOOK_PATH], {
      input: JSON.stringify({ cwd: tempRoot }),
      encoding: "utf8",
      env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir, APPDATA: appDataDir },
    });

    expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout);
    const msg = out.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
    expect(msg).toContain("PONYTAIL:NEW:full");
  });

  test("heals config hardlinks honoring process.env.APPDATA", () => {
    const geminiConfig = join(homeDir, ".gemini", "config");
    const orcaConfig = join(appDataDir, "orca", "antigravity-chat", "config");
    mkdirSync(geminiConfig, { recursive: true });
    mkdirSync(orcaConfig, { recursive: true });
    writeFileSync(join(geminiConfig, "config.json"), '{"ok":true}');

    const result = spawnSync(process.execPath, [HOOK_PATH], {
      input: JSON.stringify({ cwd: tempRoot }),
      encoding: "utf8",
      env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir, APPDATA: appDataDir },
    });

    expect(result.status).toBe(0);
    const linked = join(orcaConfig, "config.json");
    expect(existsSync(linked)).toBe(true);
    expect(readFileSync(linked, "utf8")).toBe('{"ok":true}');
    expect(statSync(join(geminiConfig, "config.json")).ino).toBe(statSync(linked).ino);
  });

  test("returns {} on ACP PreInvocation with invocationNum > 1", () => {
    const result = spawnSync(process.execPath, [HOOK_PATH], {
      input: JSON.stringify({ invocationNum: 2, cwd: tempRoot }),
      encoding: "utf8",
      env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir, APPDATA: appDataDir },
    });

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });
});
