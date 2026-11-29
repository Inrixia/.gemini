// Antigravity SessionStart & ACP PreInvocation(1) hook (claude-parity):
// - Self-heals NTFS hardlinks between ~/.gemini/config and %APPDATA%/orca/antigravity-chat/config
//   in case an external editor's atomic save unlinked one side.
//   Also sets the per-clone hostname redaction filter (.gitattributes) in ~/.claude and ~/.gemini.
// - Auto-indexes the workspace's git repository in the background with CodeGraph if unindexed.
// - On Standalone SessionStart, injects Ultracave + Ponytail instructions dynamically
//   (in Orca ACP PreInvocation, GEMINI.md already carries ULTRACAVE + PONYTAIL and ACP ignores injectSteps).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const { findUp } = await import(pathToFileURL(join(homedir(), ".claude", "hooks", "findUp.mjs")).href);

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;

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
}

const healHardlinks = (home) => {
  const geminiConfigDir = join(home, ".gemini", "config");
  const orcaConfigDir = join(home, "AppData", "Roaming", "orca", "antigravity-chat", "config");
  if (!existsSync(geminiConfigDir) || !existsSync(orcaConfigDir)) return;

  for (const fileName of ["config.json", "mcp_config.json", "hooks.json", "skills.json"]) {
    const geminiFile = join(geminiConfigDir, fileName);
    const orcaFile = join(orcaConfigDir, fileName);

    try {
      const hasGeminiFile = existsSync(geminiFile);
      const hasOrcaFile = existsSync(orcaFile);

      if (hasGeminiFile && !hasOrcaFile) {
        linkSync(geminiFile, orcaFile);
      } else if (!hasGeminiFile && hasOrcaFile) {
        linkSync(orcaFile, geminiFile);
      } else if (hasGeminiFile && hasOrcaFile) {
        const geminiStat = statSync(geminiFile);
        const orcaStat = statSync(orcaFile);

        if (geminiStat.ino && orcaStat.ino && geminiStat.ino !== orcaStat.ino) {
          if (geminiStat.mtimeMs >= orcaStat.mtimeMs) {
            unlinkSync(orcaFile);
            linkSync(geminiFile, orcaFile);
          } else {
            unlinkSync(geminiFile);
            linkSync(orcaFile, geminiFile);
          }
        }
      }
    } catch {
      // Ignore transient lock errors
    }
  }

  const skillsDestDir = join(geminiConfigDir, "skills");
  for (const skillName of ["orca-cli", "orca-computer-use", "orchestration", "caveman-cloud"]) {
    syncHardlinkDir(join(home, ".agents", "skills", skillName), join(skillsDestDir, skillName));
  }

  const ponytailCacheDir = join(home, ".claude", "plugins", "cache", "ponytail", "ponytail");
  if (!existsSync(ponytailCacheDir)) return;

  const latestVersion = readdirSync(ponytailCacheDir).sort().at(-1);
  if (!latestVersion) return;

  for (const skillName of ["ponytail", "ponytail-audit", "ponytail-debt", "ponytail-review"]) {
    syncHardlinkDir(join(ponytailCacheDir, latestVersion, "skills", skillName), join(skillsDestDir, skillName));
  }
}

// Public config repos: git config is per clone, so re-apply the .gitattributes hostname-redaction
// filter wherever it is missing.
const REDACT_CLEAN = `sed -E 's/("remoteControlHostname": *")[^"]*"/\\1REDACTED"/'`;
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
}

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

let payload = {};
try {
  payload = JSON.parse(raw.replace(/^\uFEFF/, ""));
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

// CodeGraph background auto-index on git root
const startDir = payload.cwd || payload.workspacePaths?.[0] || process.cwd();
const gitRoot = startDir ? findUp(startDir, ".git") : null;
const codegraphCli = join(dirname(process.execPath), "node_modules", "@colbymchenry", "codegraph", "npm-shim.js");
let startedIndex = false;

if (gitRoot && !existsSync(join(gitRoot, ".codegraph", "codegraph.db")) && existsSync(codegraphCli)) {
  try {
    mkdirSync(dirname(join(gitRoot, ".codegraph")), { recursive: true });
    spawn(process.execPath, [codegraphCli, "init", "-y", "--local-only", gitRoot], {
      stdio: "ignore",
      windowsHide: true,
      detached: true,
    }).unref();
    startedIndex = true;
  } catch {
    // Fail open
  }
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

// Ponytail mode sync (reads ~/.claude/.ponytail-active and latest cached ponytail hooks)
try {
  const ponytailCacheDir = join(home, ".claude", "plugins", "cache", "ponytail", "ponytail");
  if (existsSync(ponytailCacheDir)) {
    const versions = readdirSync(ponytailCacheDir).sort();
    const latestVersion = versions.at(-1);
    if (latestVersion) {
      const req = createRequire(import.meta.url);
      const hooksDir = join(ponytailCacheDir, latestVersion, "hooks");
      const { readMode } = req(join(hooksDir, "ponytail-runtime.js"));
      const { getPonytailInstructions } = req(join(hooksDir, "ponytail-instructions.js"));
      const mode = readMode();
      if (mode && mode !== "off") {
        const ponytailText = getPonytailInstructions(mode);
        if (ponytailText) notes.push(ponytailText.trim());
      }
    }
  }
} catch {
  // Fail open if ponytail is uninstalled
}

if (startedIndex && gitRoot) {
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
