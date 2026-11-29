# ~/.gemini

Personal Google Antigravity configuration. The `.gitignore` is an allowlist: only the files below are tracked; credentials (`.env`, OAuth files), conversations, caches and other plugins stay local.

| Path | Purpose |
|------|---------|
| `GEMINI.md` | Global instructions. Includes the shared rules from `~/.claude/rules/`. |
| `settings.json` | Antigravity settings. |
| `config/config.json`, `config/hooks.json`, `config/mcp_config.json` | Agent config, hook registration, MCP servers. |
| `config/skills.json` | Loads the shared skills (`typescript`, `vitest`, `react`, `rust`, `review`, `code-design`, `code-readability`, `agents-bootstrap`) from `~/.claude/skills`. Absolute path: on Windows agy rejects `~/` entries ("must be an absolute path") despite its docs. |
| `config/plugins/claude-parity/` | Mirrors Claude Code guards: sensitive-path reads, CodeGraph-first search, shell file-I/O, git push and destructive-git confirmation (`git-guardrails.mjs`), `gh` bot attribution (`agent-gh-token.mjs`), skills loaded before code edits (`skills-first.mjs`), Prettier on edit. |

Orca runs Antigravity with `%APPDATA%/orca/antigravity-chat/config` as its config root. The four `config/*.json` files are NTFS hardlinks between both roots (`claude-parity`'s SessionStart hook re-links them if an editor or `git checkout` breaks a link); `skills/` and `plugins/` there are symlinks to this repo.

## Redaction

`.gitattributes` runs `config/config.json` through a `redact-hostname` clean filter, so commits store `"remoteControlHostname": "REDACTED"` while the working file keeps the real value. The filter is per-clone git config; `claude-parity`'s SessionStart hook sets it when missing.

## Single source

Shared rules, skills, the git guardrail (`git-guardrails.mjs`), `gh` bot attribution (`agent-gh-token.mjs`) and the skills gate (`skills-first.mjs`) live in `~/.claude` (separate repo) and are loaded from there, so Claude orchestrators and Antigravity workers stay aligned. Edit them in `~/.claude`, not here. The `inrixia-gemini` GitHub App needs the same permissions as `inrixia-claude` (listed in `~/.claude/README.md` under "Create the Apps", including `workflows` write and `actions` write); `node ~/.claude/hooks/setup-gh-apps.mjs` fails when either installation lacks one.

## Testing

Run `npm i && npm test` in a clone or worktree to run the `claude-parity` hook tests with Vitest. The live `~/.gemini` directory never needs `npm i` or `node_modules`.
