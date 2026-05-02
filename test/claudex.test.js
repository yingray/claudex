"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const test = require("node:test");

const claudex = require("../src/claudex");

test("buildAnthropicPrompt keeps user text and omits thinking blocks", () => {
  const prompt = claudex.buildAnthropicPrompt({
    messages: [
      {
        role: "user",
        content: [
          { type: "thinking", text: "hidden" },
          { type: "text", text: "Fix the failing test." },
        ],
      },
    ],
  });

  assert.match(prompt, /Fix the failing test/);
  assert.doesNotMatch(prompt, /hidden/);
  assert.match(prompt, /Do not emit Anthropic tool_use/);
});

test("codex event mapping emits command summary and agent text", () => {
  const config = { displayMode: "summary", eventOutputLimit: 200 };
  const state = claudex.createEventState();
  const started = claudex.codexEventToVisibleText(
    {
      type: "item.started",
      item: {
        id: "cmd1",
        type: "command_execution",
        command: "bash -lc npm test",
        status: "in_progress",
      },
    },
    config,
    state,
  );
  const message = claudex.codexEventToVisibleText(
    {
      type: "item.completed",
      item: { id: "msg1", type: "agent_message", text: "Done" },
    },
    config,
    state,
  );

  assert.match(started, /\[codex:bash\]/);
  assert.match(started, /npm test/);
  assert.equal(message, "Done");
});

test("workspace path validation rejects paths outside root", () => {
  assert.equal(claudex.isSubPath("/tmp/root/a", "/tmp/root"), true);
  assert.equal(claudex.isSubPath("/tmp/root-other", "/tmp/root"), false);
});

test("server streams Anthropic SSE from fake Codex JSONL", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claudex-test-"));
  const workspace = path.join(tmp, "repo");
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.join(workspace, ".git"));

  const fakeCodex = path.join(tmp, "fake-codex.js");
  fs.writeFileSync(
    fakeCodex,
    `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t1" }));
  console.log(JSON.stringify({ type: "item.started", item: { id: "cmd1", type: "command_execution", command: "bash -lc ls", status: "in_progress" } }));
  console.log(JSON.stringify({ type: "item.completed", item: { id: "cmd1", type: "command_execution", status: "completed", exit_code: 0 } }));
  console.log(JSON.stringify({ type: "item.completed", item: { id: "msg1", type: "agent_message", text: "Fake final" } }));
  console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 2 } }));
});
`,
    { mode: 0o755 },
  );

  const readyFile = path.join(tmp, "ready.json");
  const server = spawn(process.execPath, [path.join(__dirname, "..", "src", "claudex.js"), "--server"], {
    env: {
      ...process.env,
      CLAUDEX_INTERNAL_SERVER: "1",
      CLAUDEX_WORKSPACE_ROOT: workspace,
      CLAUDEX_HOST: "127.0.0.1",
      CLAUDEX_PORT: "0",
      CLAUDEX_TOKEN: "test-token",
      CLAUDEX_CODEX_BIN: fakeCodex,
      CLAUDEX_READY_FILE: readyFile,
      CLAUDEX_DISPLAY_EVENTS: "summary",
    },
    stdio: ["ignore", "ignore", "ignore"],
  });
  t.after(() => server.kill("SIGTERM"));

  const ready = await waitForJsonFile(readyFile);
  const response = await fetch(`${ready.url}/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-sonnet-bridge",
      stream: true,
      messages: [{ role: "user", content: "hello" }],
    }),
  });

  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /event: message_start/);
  assert.match(text, /\[codex:bash\]/);
  assert.match(text, /Fake final/);
  assert.match(text, /event: message_stop/);

  const native = await fetch(`${ready.url}/codex/exec`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({ prompt: "hello" }),
  });
  assert.equal(native.status, 200);
  const nativeJson = await native.json();
  assert.equal(nativeJson.final_text, "Fake final");
  assert.match(nativeJson.visible_text, /Fake final/);
});

async function waitForJsonFile(filePath) {
  for (let i = 0; i < 50; i += 1) {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}
