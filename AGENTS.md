# AGENTS.md

## Project

`claudex` is a local-only Claude Code to Codex CLI bridge.

The deliverable is an installable single-file executable at `dist/claudex`, generated from `src/claudex.js`.

## Engineering Rules

- Keep runtime dependencies at zero unless there is a strong reason to change this.
- Keep the CLI installable and uninstallable with POSIX `sh`.
- Keep code, comments, commit messages, identifiers, and technical documentation in English.
- Preserve local-only defaults: listen on `127.0.0.1`, require auth for POST endpoints, and scope server state per workspace.
- Do not default to `danger-full-access`; require an explicit opt-in guard for dangerous sandbox settings.
- Use `codex exec --json` as the default runner until app-server support is intentionally designed and tested.
- Do not map Codex command execution, file changes, or reasoning events into Anthropic `tool_use` or `thinking_delta`; expose them as normal text summaries or logs.
- Regenerate `dist/claudex` with `npm run build` after changing `src/claudex.js`.

## Verification

Run these before committing behavior changes:

```sh
npm run check
npm test
npm run build
node --check dist/claudex
```

For installer changes, also verify:

```sh
CLAUDEX_BIN_DIR=/tmp/claudex-install-test sh install.sh
/tmp/claudex-install-test/claudex --version
CLAUDEX_BIN_DIR=/tmp/claudex-install-test sh uninstall.sh
```
