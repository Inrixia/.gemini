// Antigravity SessionStart & ACP PreInvocation(1) hook (claude-parity):
// - Self-heals NTFS hardlinks between ~/.gemini/config and %APPDATA%/orca/antigravity-chat/config
//   in case an external editor's atomic save unlinked one side.
//   Also sets the per-clone hostname redaction filter (.gitattributes) in ~/.claude and ~/.gemini.
// - Auto-indexes the workspace's git repository in the background with CodeGraph if unindexed.
// - On Standalone SessionStart, injects Ultracave + Ponytail instructions dynamically
//   (in Orca ACP PreInvocation, GEMINI.md already carries ULTRACAVE + PONYTAIL and ACP ignores injectSteps).
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const claudeHooksUrl = pathToFileURL(join(homedir(), ".claude", "hooks")).href;
const { startBackgroundIndex } = await import(`${claudeHooksUrl}/codegraph-first.mjs`);
const { readHookInput } = await import(`${claudeHooksUrl}/hookIo.mjs`);

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;
const REDACT_CLEAN = `sed -E 's/("remoteControlHostname": *")[^"]*"/\\1REDACTED"/'`;

/** Return the highest semver subdirectory inside `cacheDir`, ignoring files, or null. */
export const findLatestPonytailDir = (cacheDir) => {
  if (!existsSync(cacheDir)) return null;

  const versions = readdirSync(cacheDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

  const latest = versions.at(-1);
  return latest ? join(cacheDir, latest) : null;
};

/** Heal a bidirectional hardlink pair, keeping the newer file when unlinked. */
export const healHardlinkPair = (sourcePath, linkedPath) => {
  try {
    const hasSource = existsSync(sourcePath);
    const hasLinked = existsSync(linkedPath);

    if (!hasSource && !hasLinked) return;
    if (hasSource && !hasLinked) {
      linkSync(sourcePath, linkedPath);
      return;
    }
    if (!hasSource && hasLinked) {
      linkSync(linkedPath, sourcePath);
      return;
    }

    const sourceStat = statSync(sourcePath);
    const linkedStat = statSync(linkedPath);
    if (!sourceStat.ino || !linkedStat.ino || sourceStat.ino === linkedStat.ino) return;

    const [newer, older] =
      sourceStat.mtimeMs >= linkedStat.mtimeMs ? [sourcePath, linkedPath] : [linkedPath, sourcePath];
    unlinkSync(older);
    linkSync(newer, older);
  } catch {
    // Ignore transient lock errors
  }
};

const syncHardlinkDir = (srcDir, dstDir) => {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });

  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const sourcePath = join(srcDir, entry.name);
    const linkedPath = join(dstDir, entry.name);

    if (entry.isDirectory()) {
      syncHardlinkDir(sourcePath, linkedPath);
      continue;
    }
    if (!entry.isFile()) continue;

    try {
      if (!existsSync(linkedPath)) {
        linkSync(sourcePath, linkedPath);
      } else if (statSync(sourcePath).ino !== statSync(linkedPath).ino) {
        unlinkSync(linkedPath);
        linkSync(sourcePath, linkedPath);
      }
    } catch {
      // Ignore transient lock errors
    }
  }
};

const healHardlinks = (home) => {
  const geminiConfigDir = join(home, ".gemini", "config");
  const appDataDir = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  const orcaConfigDir = join(appDataDir, "orca", "antigravity-chat", "config");
  if (!existsSync(geminiConfigDir) || !existsSync(orcaConfigDir)) return;

  for (const fileName of ["config.json", "mcp_config.json", "hooks.json", "skills.json"]) {
    healHardlinkPair(join(geminiConfigDir, fileName), join(orcaConfigDir, fileName));
  }

  const skillsDestDir = join(geminiConfigDir, "skills");
  for (const skillName of ["orca-cli", "orca-computer-use", "orchestration", "caveman-cloud"]) {
    syncHardlinkDir(join(home, ".agents", "skills", skillName), join(skillsDestDir, skillName));
  }

  const ponytailCacheDir = join(home, ".claude", "plugins", "cache", "ponytail", "ponytail");
  const latestPonytailDir = findLatestPonytailDir(ponytailCacheDir);
  if (!latestPonytailDir) return;

  for (const skillName of ["ponytail", "ponytail-audit", "ponytail-debt", "ponytail-review"]) {
    syncHardlinkDir(join(latestPonytailDir, "skills", skillName), join(skillsDestDir, skillName));
  }
};

// Public config repos: git config is per clone, so re-apply the .gitattributes hostname-redaction
// filter wherever it is missing.
const ensureRepoConfig = (home) => {
  for (const repo of [join(home, ".claude"), join(home, ".gemini")]) {
    try {
      if (!existsSync(join(repo, ".gitattributes"))) continue;
      if (readFileSync(join(repo, ".git", "config"), "utf8").includes('[filter "redact-hostname"]')) continue;

      const gitOptions = { stdio: "ignore", windowsHide: true, timeout: 5000 };
      const setGitConfig = (key, value) => {
        execFileSync("git", ["-C", repo, "config", "--local", key, value], gitOptions);
      };
      setGitConfig("filter.redact-hostname.clean", REDACT_CLEAN);
      setGitConfig("filter.redact-hostname.smudge", "cat");
    } catch {
      // Not a git clone, or git unavailable
    }
  }
};

/** Read active Ponytail instructions from the latest cached plugin version, or null. */
export const readPonytailNote = (home) => {
  try {
    const ponytailCacheDir = join(home, ".claude", "plugins", "cache", "ponytail", "ponytail");
    const latestDir = findLatestPonytailDir(ponytailCacheDir);
    if (!latestDir) return null;

    const req = createRequire(import.meta.url);
    const hooksDir = join(latestDir, "hooks");
    const { readMode } = req(join(hooksDir, "ponytail-runtime.js"));
    const { getPonytailInstructions } = req(join(hooksDir, "ponytail-instructions.js"));

    const mode = readMode();
    if (!mode || mode === "off") return null;

    const ponytailText = getPonytailInstructions(mode);
    return ponytailText ? ponytailText.trim() : null;
  } catch {
    return null;
  }
};

if (import.meta.main) {
  let payload = {};
  try {
    payload = await readHookInput();
  } catch {
    // Proceed with defaults
  }

  // In ACP PreInvocation, only run once on invocationNum === 1
  if (typeof payload.invocationNum === "number" && payload.invocationNum > 1) {
    process.stdout.write("{}");
    process.exit(0);
  }

  const isAcpPreInvocation = typeof payload.invocationNum === "number";
  const home = homedir();
  healHardlinks(home);
  ensureRepoConfig(home);

  const startDir = payload.cwd || payload.workspacePaths?.[0] || process.cwd();
  let gitRoot = null;
  try {
    gitRoot = startBackgroundIndex(startDir);
  } catch {
    // Fail open
  }

  // ACP SDK does not support injectSteps yet (logs a warning if present); GEMINI.md supplies Ultracave + Ponytail.
  if (isAcpPreInvocation) {
    process.stdout.write("{}");
    process.exit(0);
  }

  const notes = [];

  // Ultracave session injection (Standalone Antigravity SessionStart)
  const ultracavePaths = [
    join(home, ".gemini", "config", "skills", "ultracave", "SKILL.md"),
    join(home, ".claude", "skills", "ultracave", "SKILL.md"),
  ];
  for (const ultracavePath of ultracavePaths) {
    if (!existsSync(ultracavePath)) continue;
    try {
      const content = readFileSync(ultracavePath, "utf8").replace(FRONTMATTER, "").trim();
      if (content) notes.push(`ULTRACAVE ACTIVE for whole session:\n\n${content}`);
      break;
    } catch {
      // Ignore read errors
    }
  }

  const ponytailNote = readPonytailNote(home);
  if (ponytailNote) notes.push(ponytailNote);

  if (gitRoot) {
    const status = `CodeGraph index for ${gitRoot} is building in the background (seconds).`;
    const queryHint = `Query codegraph_explore (projectPath "${gitRoot}") or \`codegraph explore "<symbols or question>"\` before rg/fd.`;
    notes.push(`${status} ${queryHint}`);
  }

  if (notes.length > 0) {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: notes.join("\n\n---\n\n"),
            },
          },
        ],
      }),
    );
  } else {
    process.stdout.write("{}");
  }
}
