# claudex

`claudex` is a local-only bridge that launches Claude Code against a small Anthropic-compatible BFF, then runs the actual work through `codex exec --json`.

This is intentionally a compatibility subset, not a full Anthropic API clone. It supports text requests, streaming responses, basic auth, visible Codex event summaries, and a native `/codex/exec` endpoint for debugging.

## Install

```sh
npm run build
sh install.sh
```

Add `~/.local/bin` to your shell profile once if needed:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

## Usage

```sh
cd /path/to/your-repo
claudex
```

Management commands:

```sh
claudex --status
claudex --log
claudex --stop
claudex --restart
claudex --doctor
```

## Configuration

Common environment variables:

```sh
export CLAUDEX_TOKEN="local-dev-token"
export CLAUDEX_CODEX_REASONING_EFFORT="high"
export CLAUDEX_DISPLAY_EVENTS="summary"
```

Supported display modes are `quiet`, `summary`, `inline`, and `raw`.

The default workspace is the current Git repository root. If no Git root exists, it falls back to the current directory. To override:

```sh
CLAUDEX_WORKSPACE_ROOT=/path/to/repo claudex
```

## Uninstall

```sh
sh uninstall.sh
```

To remove cache/config too:

```sh
sh uninstall.sh --purge
```
