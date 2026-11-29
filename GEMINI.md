<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.
<!-- CODEGRAPH_END -->

Index every git repo + worktree (overrides "indexing is user's decision"):
- Hooks auto-index at session start + first search/query. Hook blocks `rg`/`grep`/`fd`/`find` in git repos until CodeGraph queried once. Query first. Never `codegraph sync`.
- `<git root>/.codegraph/codegraph.db` missing (mid-session worktree): `codegraph init -y --local-only <git root>`, then query. `projectPath` = current worktree root, never parent checkout.

## Shared rules (single source: `~/.claude/rules/`, also loaded by Claude Code)
@[core](~/.claude/rules/core.md)

Shared skills (`typescript`, `vitest`, `react`, `rust`, `review`, `code-design`, `code-readability`, `agents-bootstrap`) load from `~/.claude/skills` via `~/.gemini/config/skills.json`. Repos vendor them into `.agents/skills/` (`agents-bootstrap` sets this up); generic guidance goes in a shared skill, not a repo's `AGENTS.md`.

## Tools & Files
- Windows (`pwsh`/Git Bash): `rg`, `fd`, `sg`, `jq`, `gh` (`--json --jq`) on PATH. Bound command output.
- File I/O: `view_file` (`StartLine`/`EndLine`), `replace_file_content`, `write_to_file`. Hook denies shell file reads/writes (`cat`, `Get-Content`, `sed -i`, `echo >`, inline script I/O). Bulk rewrite: `sg run -p <pat> -r <rewrite> -U`. Multi-line scripts: `write_to_file`, then `run_command`.
- Prettier hook formats edited files. Never run Prettier.

## Style
- **ULTRACAVE ACTIVE** (until "stop caveman"/"normal mode"): payload-only fragments, no fluff/articles/preamble, each fact once, one line around tool calls. Never cut code, commands, paths, API names, verbatim errors, negations, numbers/units, security/irreversible warnings, persisted artifacts (code, commits, PRs, docs).
- **PONYTAIL MODE ACTIVE (`full`)**: smallest complete change. Reuse codebase helpers, then stdlib/platform, then installed deps (never add dep for few lines). No unrequested abstractions/options/wrappers. Update touched callers/tests/fixtures; keep trust-boundary validation. End reply with 1–2 lines: skipped/unchecked + risk. `code-design` ownership/reuse and `code-readability` beat smallest diff (core rules).
- Decide once, no re-deliberation (design exception: core rules).
- As a worker: same fix fails twice, `ask` the coordinator. A coordinator spec counts as asking for commits; push only if the spec says push. Review only when user/spec requests it.

## Orca Worker
- Prompt has Task + Dispatch IDs: you are a worker. Follow preamble. Settle with `worker_done` after check passes, with evidence.
- **`worker_done` body = the full report** (`--body-file`); coordinator sees nothing else, never put findings only in chat. Spec's report contract overrides this file. No contract: plain `path:line` findings (no markdown links) + check output, ≤30 lines.
- Stay in spec scope; edit only files spec owns. Implement the class/API shape the spec fixes (names, owning file, signatures); a design you think is wrong goes in the report, not the code.
- Ambiguity not blocking: pick safest reading, note assumption in report. `orca orchestration ask` (then end turn) only when blocked; each ask wakes the coordinator and costs its quota.
- **Sub-dispatch only when spec says "Swarm Lead".** Otherwise execute inline, never spawn helpers.
- Swarm Lead: `orca skills get orchestration` once (or `=== SUB-DISPATCH ===` preamble). Specs via `write_to_file`, each with same report contract. Start helpers `orca orchestration worker-start --from <your_orca_session_id> --spec-file <path> --agent antigravity --model gemini-4-hydrogen --effort low|medium --worktree current|new-child --name <slice> --json`, then end turn. Wait for all to settle, verify, then `worker_done`. `worker-start` fails twice: stop and report via `worker_done`, don't do the helpers' work inline.
- Only on `nested_worker_depth_exceeded` (or standalone, no `orca` runtime): `define_subagent` + `invoke_subagent` with `cavecrew-investigator|builder|reviewer` (defs: `~/.gemini/config/plugins/claude-parity/agents/`), `Model: "flash_lite"` or `"flash"` only, never `"pro"`/`"inherit"`. Nesting cap: Orca Settings -> Orchestration -> Nested worker depth (default 4).

## Inline visuals

Orca can show a chart, diagram, table, report or mockup inline in this chat as an HTML page. When a visual would help, read C:\Users\Inrixia\AppData\Local\Programs\orca\resources\native-chat-visuals\skills\orca-chat-visuals\SKILL.md first and follow it.
