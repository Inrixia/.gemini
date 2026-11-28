// Antigravity SessionStart & ACP PreInvocation(1) hook (claude-parity):
// 1. Self-heals NTFS hardlinks between ~/.gemini/config and %APPDATA%/orca/antigravity-chat/config
//    in case an external editor's atomic save unlinked one side.
//    Also sets the per-clone hostname redaction filter (.gitattributes) in ~/.claude and ~/.gemini.
// 2. Auto-indexes the workspace's git repository in the background with CodeGraph if unindexed.
// 3. On Standalone SessionStart, injects Ultracave + Ponytail instructions dynamically
//    (in Orca ACP PreInvocation, GEMINI.md already carries ULTRACAVE + PONYTAIL and ACP ignores injectSteps).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

function syncHardlinkDir(srcDir, dstDir) {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const s = join(srcDir, entry.name);
    const d = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      syncHardlinkDir(s, d);
    } else if (entry.isFile()) {
      try {
        if (!existsSync(d)) {
          linkSync(s, d);
        } else if (statSync(s).ino !== statSync(d).ino) {
          unlinkSync(d);
          linkSync(s, d);
        }
      } catch {
        // Ignore transient lock errors
      }
    }
  }
}

function healHardlinks(home) {
  const stdCfg = join(home, ".gemini", "config");
  const orcaCfg = join(home, "AppData", "Roaming", "orca", "antigravity-chat", "config");
  if (!existsSync(stdCfg) || !existsSync(orcaCfg)) return;
  for (const name of ["config.json", "mcp_config.json", "hooks.json", "skills.json"]) {
    const a = join(stdCfg, name);
    const b = join(orcaCfg, name);
    try {
      if (existsSync(a) && !existsSync(b)) {
        linkSync(a, b);
      } else if (!existsSync(a) && existsSync(b)) {
        linkSync(b, a);
      } else if (existsSync(a) && existsSync(b)) {
        const sa = statSync(a);
        const sb = statSync(b);
        if (sa.ino && sb.ino && sa.ino !== sb.ino) {
          if (sa.mtimeMs >= sb.mtimeMs) {
            unlinkSync(b);
            linkSync(a, b);
          } else {
            unlinkSync(a);
            linkSync(b, a);
          }
        }
      }
    } catch {
      // Ignore transient lock errors
    }
  }

  const skillsDst = join(stdCfg, "skills");
  for (const s of ["orca-cli", "orca-computer-use", "orchestration", "caveman-cloud"]) {
    syncHardlinkDir(join(home, ".agents", "skills", s), join(skillsDst, s));
  }
  const ptBase = join(home, ".claude", "plugins", "cache", "ponytail", "ponytail");
  if (existsSync(ptBase)) {
    const latest = readdirSync(ptBase).sort().at(-1);
    if (latest) {
      for (const s of ["ponytail", "ponytail-audit", "ponytail-debt", "ponytail-review"]) {
        syncHardlinkDir(join(ptBase, latest, "skills", s), join(skillsDst, s));
      }
    }
  }
}

// Public config repos: git config is per clone, so re-apply the .gitattributes hostname-redaction
// filter wherever it is missing.
const REDACT_CLEAN = `sed -E 's/("remoteControlHostname": *")[^"]*"/\\1REDACTED"/'`;
function ensureRepoConfig(home) {
  for (const repo of [join(home, ".claude"), join(home, ".gemini")]) {
    try {
      if (!existsSync(join(repo, ".gitattributes"))) continue;
      if (readFileSync(join(repo, ".git", "config"), "utf8").includes('[filter "redact-hostname"]')) continue;
      const set = (key, value) =>
        execFileSync("git", ["-C", repo, "config", "--local", key, value], { stdio: "ignore", windowsHide: true, timeout: 5000 });
      set("filter.redact-hostname.clean", REDACT_CLEAN);
      set("filter.redact-hostname.smudge", "cat");
    } catch {
      // Not a git clone, or git unavailable
    }
  }
}

function findUp(dir, marker) {
  let cur = resolve(dir);
  for (;;) {
    if (existsSync(join(cur, marker))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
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

// 1. Ultracave session injection (Standalone Antigravity SessionStart)
const ultracavePaths = [
  join(home, ".gemini", "config", "skills", "ultracave", "SKILL.md"),
  join(home, ".claude", "skills", "ultracave", "SKILL.md"),
];
for (const p of ultracavePaths) {
  if (existsSync(p)) {
    try {
      const content = readFileSync(p, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, "").trim();
      if (content) notes.push(`ULTRACAVE ACTIVE for whole session:\n\n${content}`);
      break;
    } catch {
      // Ignore read errors
    }
  }
}

// 2. Ponytail mode sync (reads ~/.claude/.ponytail-active and latest cached ponytail hooks)
try {
  const ptBase = join(home, ".claude", "plugins", "cache", "ponytail", "ponytail");
  if (existsSync(ptBase)) {
    const versions = readdirSync(ptBase).sort();
    const latest = versions.at(-1);
    if (latest) {
      const req = createRequire(import.meta.url);
      const hooksDir = join(ptBase, latest, "hooks");
      const { readMode } = req(join(hooksDir, "ponytail-runtime.js"));
      const { getPonytailInstructions } = req(join(hooksDir, "ponytail-instructions.js"));
      const mode = readMode();
      if (mode && mode !== "off") {
        const ptText = getPonytailInstructions(mode);
        if (ptText) notes.push(ptText.trim());
      }
    }
  }
} catch {
  // Fail open if ponytail is uninstalled
}

if (startedIndex && gitRoot) {
  notes.push(
    `CodeGraph index for ${gitRoot} is building in the background (seconds). Query codegraph_explore (projectPath "${gitRoot}") or \`codegraph explore "<symbols or question>"\` before rg/fd.`,
  );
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
