#!/usr/bin/env node
"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const VERSION = "0.1.0";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const DISPLAY_MODES = new Set(["quiet", "summary", "inline", "raw"]);
const SANDBOX_MODES = new Set(["read-only", "workspace-write", "danger-full-access"]);
const REASONING_EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh"]);

function main() {
  if (process.env.CLAUDEX_INTERNAL_SERVER === "1" || process.argv.includes("--server")) {
    runServer().catch((error) => {
      log(`server fatal: ${error.stack || error.message}`);
      process.exit(1);
    });
    return;
  }

  runCli(process.argv.slice(2)).catch((error) => {
    console.error(`claudex: ${error.message}`);
    process.exit(1);
  });
}

async function runCli(args) {
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    console.log(`claudex ${VERSION}`);
    return;
  }

  const config = createCliConfig();
  const token = readOrCreateToken(config);

  if (args.includes("--doctor")) {
    await doctor(config, token);
    return;
  }
  if (args.includes("--status")) {
    await status(config, token);
    return;
  }
  if (args.includes("--stop")) {
    await stopServer(config);
    return;
  }
  if (args.includes("--restart")) {
    await stopServer(config, { quiet: true });
    await ensureServer(config, token);
    await status(config, token);
    return;
  }
  if (args.includes("--log")) {
    await tailLog(config);
    return;
  }

  await ensureServer(config, token);
  await launchClaude(config, token, args);
}

function printHelp() {
  console.log(`claudex ${VERSION}

Usage:
  claudex [claude args...]
  claudex --status
  claudex --log
  claudex --stop
  claudex --restart
  claudex --doctor

Environment:
  CLAUDEX_TOKEN
  CLAUDEX_PORT
  CLAUDEX_WORKSPACE_ROOT
  CLAUDEX_CODEX_BIN
  CLAUDEX_CLAUDE_BIN
  CLAUDEX_CODEX_MODEL
  CLAUDEX_CODEX_REASONING_EFFORT
  CLAUDEX_DISPLAY_EVENTS
`);
}

function createCliConfig() {
  const workspaceRoot = resolveWorkspaceRoot(
    process.env.CLAUDEX_WORKSPACE_ROOT || discoverWorkspaceRoot(process.cwd()),
  );
  const workspaceHash = hashText(workspaceRoot).slice(0, 12);
  const host = normalizeHost(process.env.CLAUDEX_HOST || "127.0.0.1");
  const port = normalizePort(process.env.CLAUDEX_PORT, workspaceHash);
  const stateDir = getWorkspaceStateDir(workspaceRoot, workspaceHash);
  const url = `http://${host}:${port}`;

  return {
    workspaceRoot,
    workspaceHash,
    host,
    port,
    url,
    stateDir,
    logFile: path.join(stateDir, "server.log"),
    metaFile: path.join(stateDir, "server.json"),
    tokenFile: path.join(stateDir, "token"),
    scriptPath: fs.realpathSync(__filename),
    codexBin: process.env.CLAUDEX_CODEX_BIN || "codex",
    claudeBin: process.env.CLAUDEX_CLAUDE_BIN || "claude",
  };
}

function createServerConfig() {
  const workspaceRoot = resolveWorkspaceRoot(process.env.CLAUDEX_WORKSPACE_ROOT || process.cwd());
  const workspaceHash = process.env.CLAUDEX_WORKSPACE_HASH || hashText(workspaceRoot).slice(0, 12);
  const host = normalizeHost(process.env.CLAUDEX_HOST || "127.0.0.1");
  const port = Number(process.env.CLAUDEX_PORT || "0");
  const token = process.env.CLAUDEX_TOKEN || "";
  if (!token) {
    throw new Error("CLAUDEX_TOKEN is required for server mode");
  }

  const displayMode = normalizeDisplayMode(process.env.CLAUDEX_DISPLAY_EVENTS || "summary");
  const eventOutputLimit = normalizePositiveInt(process.env.CLAUDEX_EVENT_OUTPUT_LIMIT, 1200);
  const sandbox = normalizeSandbox(process.env.CLAUDEX_SANDBOX || "workspace-write");
  const reasoningEffort = normalizeReasoningEffort(
    process.env.CLAUDEX_CODEX_REASONING_EFFORT || "high",
  );

  return {
    workspaceRoot,
    workspaceHash,
    host,
    port,
    token,
    displayMode,
    eventOutputLimit,
    sandbox,
    approval: process.env.CLAUDEX_CODEX_APPROVAL || "never",
    reasoningEffort,
    codexBin: process.env.CLAUDEX_CODEX_BIN || "codex",
    codexModel: process.env.CLAUDEX_CODEX_MODEL || "",
    codexProfile: process.env.CLAUDEX_CODEX_PROFILE || "",
    codexSearch: process.env.CLAUDEX_CODEX_SEARCH === "1",
    maxBodyBytes: normalizePositiveInt(process.env.CLAUDEX_MAX_BODY_BYTES, 10 * 1024 * 1024),
    readyFile: process.env.CLAUDEX_READY_FILE || "",
  };
}

function normalizeHost(host) {
  if (!LOOPBACK_HOSTS.has(host) && process.env.CLAUDEX_ALLOW_NON_LOOPBACK !== "1") {
    throw new Error(`Refusing non-loopback host ${host}. Set CLAUDEX_ALLOW_NON_LOOPBACK=1 to override.`);
  }
  return host;
}

function normalizePort(value, workspaceHash) {
  if (value !== undefined && value !== "") {
    const port = Number(value);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid CLAUDEX_PORT: ${value}`);
    }
    return port;
  }
  const base = normalizePositiveInt(process.env.CLAUDEX_PORT_BASE, 18787);
  const offset = Number.parseInt(workspaceHash.slice(0, 4), 16) % 20000;
  return base + offset;
}

function normalizeDisplayMode(mode) {
  if (!DISPLAY_MODES.has(mode)) {
    throw new Error(`Invalid CLAUDEX_DISPLAY_EVENTS: ${mode}`);
  }
  return mode;
}

function normalizeSandbox(mode) {
  if (!SANDBOX_MODES.has(mode)) {
    throw new Error(`Invalid CLAUDEX_SANDBOX: ${mode}`);
  }
  if (mode === "danger-full-access" && process.env.CLAUDEX_ALLOW_DANGER_FULL_ACCESS !== "1") {
    throw new Error("Refusing danger-full-access. Set CLAUDEX_ALLOW_DANGER_FULL_ACCESS=1 to override.");
  }
  return mode;
}

function normalizeReasoningEffort(value) {
  if (!REASONING_EFFORTS.has(value)) {
    throw new Error(`Invalid CLAUDEX_CODEX_REASONING_EFFORT: ${value}`);
  }
  return value;
}

function normalizePositiveInt(value, fallback) {
  if (value === undefined || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected positive integer, got ${value}`);
  }
  return parsed;
}

function discoverWorkspaceRoot(cwd) {
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (git.status === 0 && git.stdout.trim()) {
    return git.stdout.trim();
  }
  return cwd;
}

function resolveWorkspaceRoot(workspaceRoot) {
  const resolved = path.resolve(workspaceRoot);
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Workspace root is not a directory: ${resolved}`);
  }
  return fs.realpathSync(resolved);
}

function getWorkspaceStateDir(workspaceRoot, workspaceHash) {
  const cacheBase = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  const baseName = path.basename(workspaceRoot).replace(/[^a-zA-Z0-9._-]/g, "_") || "workspace";
  return path.join(cacheBase, "claudex", `${baseName}-${workspaceHash}`);
}

function hashText(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function readOrCreateToken(config) {
  if (process.env.CLAUDEX_TOKEN) {
    return process.env.CLAUDEX_TOKEN;
  }
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  try {
    const token = fs.readFileSync(config.tokenFile, "utf8").trim();
    if (token) {
      return token;
    }
  } catch {
    // Missing token file is expected on first run.
  }
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(config.tokenFile, `${token}\n`, { mode: 0o600 });
  return token;
}

async function ensureServer(config, token) {
  const health = await getHealth(config);
  if (health.ok) {
    if (health.body.workspace_hash !== config.workspaceHash) {
      throw new Error(`Port ${config.port} is already serving a different workspace`);
    }
    return;
  }

  cleanupStalePid(config);
  await startServer(config, token);
}

async function getHealth(config) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1000);
    const response = await fetch(`${config.url}/healthz`, { signal: controller.signal });
    clearTimeout(timeout);
    if (!response.ok) {
      return { ok: false, body: null };
    }
    return { ok: true, body: await response.json() };
  } catch {
    return { ok: false, body: null };
  }
}

function cleanupStalePid(config) {
  const meta = readJsonFile(config.metaFile);
  if (!meta || !meta.pid) {
    return;
  }
  if (isPidRunning(meta.pid)) {
    try {
      process.kill(meta.pid, "SIGTERM");
    } catch {
      // Ignore stale process cleanup failures.
    }
  }
}

async function startServer(config, token) {
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  const out = fs.openSync(config.logFile, "a");
  const env = {
    ...process.env,
    CLAUDEX_INTERNAL_SERVER: "1",
    CLAUDEX_WORKSPACE_ROOT: config.workspaceRoot,
    CLAUDEX_WORKSPACE_HASH: config.workspaceHash,
    CLAUDEX_HOST: config.host,
    CLAUDEX_PORT: String(config.port),
    CLAUDEX_TOKEN: token,
  };

  const child = spawn(process.execPath, [config.scriptPath, "--server"], {
    detached: true,
    stdio: ["ignore", out, out],
    env,
  });
  child.unref();

  writeJsonFile(config.metaFile, {
    pid: child.pid,
    url: config.url,
    workspace_root: config.workspaceRoot,
    workspace_hash: config.workspaceHash,
    log_file: config.logFile,
    started_at: new Date().toISOString(),
  });

  for (let i = 0; i < 60; i += 1) {
    const health = await getHealth(config);
    if (health.ok && health.body.workspace_hash === config.workspaceHash) {
      return;
    }
    await sleep(200);
  }

  throw new Error(`BFF failed to start at ${config.url}. See ${config.logFile}`);
}

async function status(config) {
  const health = await getHealth(config);
  const meta = readJsonFile(config.metaFile);
  console.log(JSON.stringify(
    {
      ok: health.ok,
      url: config.url,
      workspace_root: config.workspaceRoot,
      workspace_hash: config.workspaceHash,
      pid: meta && meta.pid ? meta.pid : null,
      log_file: config.logFile,
    },
    null,
    2,
  ));
}

async function stopServer(config, options = {}) {
  const meta = readJsonFile(config.metaFile);
  if (!meta || !meta.pid) {
    if (!options.quiet) {
      console.log("No claudex server metadata found for this workspace.");
    }
    return;
  }
  if (isPidRunning(meta.pid)) {
    process.kill(meta.pid, "SIGTERM");
    for (let i = 0; i < 20; i += 1) {
      if (!isPidRunning(meta.pid)) {
        break;
      }
      await sleep(100);
    }
  }
  try {
    fs.unlinkSync(config.metaFile);
  } catch {
    // Ignore missing metadata.
  }
  if (!options.quiet) {
    console.log(`Stopped claudex server pid=${meta.pid}`);
  }
}

async function tailLog(config) {
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(config.logFile, "a"));
  await new Promise((resolve, reject) => {
    const child = spawn("tail", ["-n", "120", "-f", config.logFile], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0 || code === null) {
        resolve();
      } else {
        reject(new Error(`tail exited with ${code}`));
      }
    });
  });
}

async function doctor(config, token) {
  const checks = [];
  checks.push(checkVersion("node", [process.execPath, ["--version"]]));
  checks.push(checkVersion("codex", [config.codexBin, ["--version"]]));
  checks.push(checkVersion("claude", [config.claudeBin, ["--version"]]));
  checks.push(checkVersion("codex login", [config.codexBin, ["login", "status"]]));
  checks.push({
    name: "workspace",
    ok: true,
    detail: config.workspaceRoot,
  });
  checks.push({
    name: "token",
    ok: Boolean(token),
    detail: process.env.CLAUDEX_TOKEN ? "from env" : config.tokenFile,
  });

  let failed = false;
  for (const check of checks) {
    if (!check.ok) {
      failed = true;
    }
    console.log(`${check.ok ? "ok" : "fail"} ${check.name}: ${check.detail}`);
  }
  if (failed) {
    process.exitCode = 1;
  }
}

function checkVersion(name, command) {
  const [bin, args] = command;
  const result = spawnSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return {
    name,
    ok: result.status === 0,
    detail: (result.stdout || result.stderr || "").trim().split("\n")[0] || `exit ${result.status}`,
  };
}

async function launchClaude(config, token, args) {
  const env = {
    ...process.env,
    ANTHROPIC_BASE_URL: config.url,
    ANTHROPIC_AUTH_TOKEN: token,
    ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH || "false",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS:
      process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS || "1",
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK:
      process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK || "1",
    API_TIMEOUT_MS: process.env.API_TIMEOUT_MS || "600000",
  };
  delete env.ANTHROPIC_API_KEY;

  const child = spawn(config.claudeBin, args, {
    stdio: "inherit",
    env,
    cwd: process.cwd(),
  });
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = code || 0;
      resolve();
    });
  });
}

async function runServer() {
  const config = createServerConfig();
  const server = http.createServer((req, res) => {
    handleRequest(req, res, config).catch((error) => {
      log(`request error: ${error.stack || error.message}`);
      if (!res.headersSent) {
        sendJson(res, error.statusCode || 500, {
          error: {
            type: "claudex_error",
            message: error.message,
          },
        });
      } else {
        res.end();
      }
    });
  });

  process.on("SIGTERM", () => server.close(() => process.exit(0)));
  process.on("SIGINT", () => server.close(() => process.exit(0)));

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : config.port;
  if (config.readyFile) {
    writeJsonFile(config.readyFile, {
      url: `http://${config.host}:${actualPort}`,
      port: actualPort,
      workspace_hash: config.workspaceHash,
    });
  }
  log(`claudex server listening on http://${config.host}:${actualPort}`);
}

async function handleRequest(req, res, config) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  if (req.method === "GET" && url.pathname === "/healthz") {
    sendJson(res, 200, {
      ok: true,
      version: VERSION,
      pid: process.pid,
      workspace_root: config.workspaceRoot,
      workspace_hash: config.workspaceHash,
      display_mode: config.displayMode,
    });
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 404, { error: { type: "not_found", message: "Not found" } });
    return;
  }

  requireAuth(req, config);

  if (url.pathname === "/v1/messages") {
    await handleAnthropicMessages(req, res, config);
    return;
  }
  if (url.pathname === "/v1/messages/count_tokens") {
    await handleCountTokens(req, res, config);
    return;
  }
  if (url.pathname === "/codex/exec") {
    await handleNativeCodexExec(req, res, config);
    return;
  }

  sendJson(res, 404, { error: { type: "not_found", message: "Not found" } });
}

function requireAuth(req, config) {
  const authorization = req.headers.authorization || "";
  const bearer = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice("bearer ".length).trim()
    : "";
  const apiKey = req.headers["x-api-key"] || "";
  if (bearer === config.token || apiKey === config.token) {
    return;
  }
  const error = new Error("Unauthorized");
  error.statusCode = 401;
  throw error;
}

async function handleCountTokens(req, res, config) {
  const body = await readJsonBody(req, config.maxBodyBytes);
  const prompt = buildAnthropicPrompt(body);
  sendJson(res, 200, { input_tokens: estimateTokens(prompt) });
}

async function handleAnthropicMessages(req, res, config) {
  const body = await readJsonBody(req, config.maxBodyBytes);
  const prompt = buildAnthropicPrompt(body);
  if (!prompt) {
    sendJson(res, 400, { error: { type: "invalid_request_error", message: "messages are required" } });
    return;
  }

  if (body.stream === true) {
    await streamAnthropicResponse(req, res, body, prompt, config);
    return;
  }

  const result = await runCodex({
    config,
    cwd: config.workspaceRoot,
    prompt,
    visible: true,
  });
  sendJson(res, 200, createAnthropicMessage(body, result.visibleText, result.usage));
}

async function streamAnthropicResponse(req, res, body, prompt, config) {
  const id = `msg_${crypto.randomBytes(12).toString("hex")}`;
  const state = createEventState();
  let usage = null;
  let finished = false;
  const controller = new AbortController();

  req.on("close", () => {
    if (!finished) {
      controller.abort();
    }
  });

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  });

  sendSse(res, "message_start", {
    type: "message_start",
    message: {
      id,
      type: "message",
      role: "assistant",
      model: body.model || "claudex-codex",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
  sendSse(res, "content_block_start", {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });

  try {
    await runCodex({
      config,
      cwd: config.workspaceRoot,
      prompt,
      signal: controller.signal,
      onEvent(event) {
        const text = codexEventToVisibleText(event, config, state);
        usage = codexUsage(event) || usage;
        if (text) {
          sendSse(res, "content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text },
          });
        }
      },
    });
    sendSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    sendSse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: usageToAnthropic(usage),
    });
    sendSse(res, "message_stop", { type: "message_stop" });
  } catch (error) {
    sendSse(res, "error", {
      type: "error",
      error: { type: "claudex_error", message: error.message },
    });
  } finally {
    finished = true;
    res.end();
  }
}

async function handleNativeCodexExec(req, res, config) {
  const body = await readJsonBody(req, config.maxBodyBytes);
  if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
    sendJson(res, 400, { error: { type: "invalid_request_error", message: "prompt is required" } });
    return;
  }
  const cwd = body.cwd ? resolveCwdWithinWorkspace(body.cwd, config.workspaceRoot) : config.workspaceRoot;

  if (body.stream === true) {
    res.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    await runCodex({
      config,
      cwd,
      prompt: body.prompt,
      onEvent(event) {
        res.write(`${JSON.stringify(event)}\n`);
      },
    });
    res.end();
    return;
  }

  const result = await runCodex({
    config,
    cwd,
    prompt: body.prompt,
    visible: true,
  });
  sendJson(res, 200, {
    ok: true,
    final_text: result.agentText,
    visible_text: result.visibleText,
    usage: result.usage || null,
    events: result.events,
  });
}

function createAnthropicMessage(body, text, usage) {
  return {
    id: `msg_${crypto.randomBytes(12).toString("hex")}`,
    type: "message",
    role: "assistant",
    model: body.model || "claudex-codex",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: usageToAnthropic(usage),
  };
}

function usageToAnthropic(usage) {
  return {
    input_tokens: usage && Number.isFinite(usage.input_tokens) ? usage.input_tokens : 0,
    output_tokens: usage && Number.isFinite(usage.output_tokens) ? usage.output_tokens : 0,
  };
}

async function runCodex(options) {
  const { config, cwd, prompt, onEvent, signal, visible = false } = options;
  const args = buildCodexArgs(config, cwd);
  const child = spawn(config.codexBin, args, {
    cwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdoutBuffer = "";
  let stderrBuffer = "";
  const events = [];
  const agentState = createEventState();
  const visibleState = createEventState();
  let agentText = "";
  let visibleText = "";
  let usage = null;
  let closed = false;

  const abort = () => {
    if (!closed) {
      child.kill("SIGTERM");
    }
  };
  if (signal) {
    if (signal.aborted) {
      abort();
    } else {
      signal.addEventListener("abort", abort, { once: true });
    }
  }

  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      try {
        const event = JSON.parse(line);
        events.push(event);
        usage = codexUsage(event) || usage;
        const agentDelta = codexAgentText(event, agentState);
        const visibleDelta = visible ? codexEventToVisibleText(event, config, visibleState) : "";
        agentText += agentDelta;
        visibleText += visibleDelta;
        if (onEvent) {
          onEvent(event);
        }
      } catch (error) {
        log(`invalid codex jsonl: ${line}`);
      }
    }
  });

  child.stderr.on("data", (chunk) => {
    stderrBuffer += chunk.toString("utf8");
    const lines = stderrBuffer.split(/\r?\n/);
    stderrBuffer = lines.pop() || "";
    for (const line of lines) {
      if (line.trim()) {
        log(`codex stderr: ${line}`);
      }
    }
  });

  child.stdin.end(prompt);

  const exitCode = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      closed = true;
      resolve(code);
    });
  });

  if (stdoutBuffer.trim()) {
    try {
      const event = JSON.parse(stdoutBuffer);
      events.push(event);
      usage = codexUsage(event) || usage;
      const agentDelta = codexAgentText(event, agentState);
      const visibleDelta = visible ? codexEventToVisibleText(event, config, visibleState) : "";
      agentText += agentDelta;
      visibleText += visibleDelta;
      if (onEvent) {
        onEvent(event);
      }
    } catch {
      log(`invalid codex jsonl: ${stdoutBuffer}`);
    }
  }

  if (exitCode !== 0) {
    throw new Error(`codex exited with ${exitCode}`);
  }

  return { events, agentText, visibleText, usage };
}

function buildCodexArgs(config, cwd) {
  const args = [
    "exec",
    "--json",
    "--cd",
    cwd,
    "--sandbox",
    config.sandbox,
    "-a",
    config.approval,
    "-c",
    `model_reasoning_effort="${config.reasoningEffort}"`,
  ];
  if (config.codexModel) {
    args.push("--model", config.codexModel);
  }
  if (config.codexProfile) {
    args.push("--profile", config.codexProfile);
  }
  if (config.codexSearch) {
    args.push("--search");
  }
  args.push("-");
  return args;
}

function buildAnthropicPrompt(body) {
  const lines = [
    "This request was forwarded from Claude Code through claudex.",
    "Use Codex native capabilities to complete the user's coding task in the current workspace.",
    "Do not emit Anthropic tool_use or thinking blocks.",
  ];

  if (process.env.CLAUDEX_FORWARD_SYSTEM === "1" && body.system) {
    lines.push(`<client_system>\n${normalizeAnthropicContent(body.system)}\n</client_system>`);
  }

  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      const role = message && message.role ? String(message.role).toUpperCase() : "UNKNOWN";
      const content = normalizeAnthropicContent(message ? message.content : "");
      if (content.trim()) {
        lines.push(`<${role.toLowerCase()}>\n${content}\n</${role.toLowerCase()}>`);
      }
    }
  }

  if (Array.isArray(body.tools) && body.tools.length > 0) {
    lines.push("[claudex note] Client tool schemas were supplied but are not forwarded as a tool loop.");
  }

  return lines.join("\n\n").trim();
}

function normalizeAnthropicContent(content) {
  if (content === null || content === undefined) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map(normalizeAnthropicBlock).filter(Boolean).join("\n");
  }
  if (typeof content === "object") {
    return normalizeAnthropicBlock(content);
  }
  return String(content);
}

function normalizeAnthropicBlock(block) {
  if (!block || typeof block !== "object") {
    return "";
  }
  if (block.type === "text" && typeof block.text === "string") {
    return block.text;
  }
  if (block.type === "tool_result") {
    return `[tool_result ${block.tool_use_id || ""}]\n${normalizeAnthropicContent(block.content)}`;
  }
  if (block.type === "tool_use") {
    return `[tool_use ${block.name || ""}]\n${safeJson(block.input || {})}`;
  }
  if (block.type === "image" || block.type === "document") {
    return `[unsupported ${block.type} block omitted]`;
  }
  if (block.type === "thinking" || block.type === "redacted_thinking") {
    return "";
  }
  if (typeof block.text === "string") {
    return block.text;
  }
  return safeJson(block);
}

function createEventState() {
  return {
    agentTextById: new Map(),
    summarizedItems: new Set(),
  };
}

function codexEventToVisibleText(event, config, state) {
  if (config.displayMode === "raw") {
    return `\n\n[codex:raw]\n${truncate(safeJson(event), config.eventOutputLimit)}\n`;
  }
  const agent = codexAgentText(event, state);
  const summary = summarizeCodexEvent(event, config, state);
  return `${summary}${agent}`;
}

function codexAgentText(event, state) {
  const item = event && event.item ? event.item : null;
  if (!item || item.type !== "agent_message") {
    return "";
  }
  const id = item.id || "agent_message";
  const text = typeof item.text === "string" ? item.text : extractTextFromContent(item.content);
  if (!text) {
    return "";
  }
  const previous = state.agentTextById.get(id) || "";
  if (text.startsWith(previous)) {
    const delta = text.slice(previous.length);
    state.agentTextById.set(id, text);
    return delta;
  }
  state.agentTextById.set(id, previous + text);
  return text;
}

function summarizeCodexEvent(event, config, state) {
  if (config.displayMode === "quiet") {
    return "";
  }
  const item = event && event.item ? event.item : null;
  if (!item || item.type === "agent_message") {
    return "";
  }
  const id = item.id || `${event.type}:${item.type}:${safeJson(item).slice(0, 40)}`;
  const eventType = event.type || "";
  const mode = config.displayMode;

  if (item.type === "command_execution") {
    if ((eventType.endsWith(".started") || item.status === "in_progress") && !state.summarizedItems.has(`${id}:start`)) {
      state.summarizedItems.add(`${id}:start`);
      return `\n\n[codex:bash]\n${truncate(item.command || item.cmd || "", config.eventOutputLimit)}\n`;
    }
    if ((eventType.endsWith(".completed") || item.status === "completed") && !state.summarizedItems.has(`${id}:done`)) {
      state.summarizedItems.add(`${id}:done`);
      const exitCode = item.exit_code ?? item.exitCode ?? item.code ?? "unknown";
      const output = mode === "inline" && item.output ? `\n${truncate(item.output, config.eventOutputLimit)}` : "";
      return `\n[codex:bash:completed exit=${exitCode}]${output}\n`;
    }
  }

  if (item.type === "file_change" || item.type === "file_change_summary") {
    if (state.summarizedItems.has(`${id}:file`)) {
      return "";
    }
    state.summarizedItems.add(`${id}:file`);
    const filePath = item.path || item.file || item.filename || "";
    const action = item.action || item.status || "changed";
    return `\n[codex:file ${action}] ${truncate(filePath, config.eventOutputLimit)}\n`;
  }

  if (item.type === "plan_update" || item.type === "plan") {
    const text = item.text || item.plan || item.summary || "";
    if (!text || state.summarizedItems.has(`${id}:plan`)) {
      return "";
    }
    state.summarizedItems.add(`${id}:plan`);
    return `\n[codex:plan]\n${truncate(text, config.eventOutputLimit)}\n`;
  }

  if (item.type === "reasoning") {
    const text = item.summary || item.text || "";
    if (!text || state.summarizedItems.has(`${id}:reasoning`)) {
      return "";
    }
    state.summarizedItems.add(`${id}:reasoning`);
    return `\n[codex:reasoning]\n${truncate(text, config.eventOutputLimit)}\n`;
  }

  if (item.type === "web_search" || item.type === "mcp_tool_call") {
    if (state.summarizedItems.has(`${id}:tool`)) {
      return "";
    }
    state.summarizedItems.add(`${id}:tool`);
    const name = item.name || item.query || item.server || item.type;
    return `\n[codex:${item.type}] ${truncate(name, config.eventOutputLimit)}\n`;
  }

  return "";
}

function codexUsage(event) {
  return event && event.usage && typeof event.usage === "object" ? event.usage : null;
}

function extractTextFromContent(content) {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (part && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("");
}

function resolveCwdWithinWorkspace(cwd, workspaceRoot) {
  const resolved = fs.realpathSync(path.resolve(cwd));
  if (!isSubPath(resolved, workspaceRoot)) {
    const error = new Error(`cwd is outside workspace root: ${resolved}`);
    error.statusCode = 400;
    throw error;
  }
  return resolved;
}

function isSubPath(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function readJsonBody(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("Request body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("Invalid JSON body");
    error.statusCode = 400;
    throw error;
  }
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  res.end(`${JSON.stringify(body)}\n`);
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || "").length / 4));
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonFile(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function isPidRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function truncate(value, limit) {
  const text = String(value || "");
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, Math.max(0, limit - 24))}\n[claudex truncated]`;
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

if (require.main === module) {
  main();
}

module.exports = {
  VERSION,
  buildAnthropicPrompt,
  normalizeAnthropicContent,
  codexEventToVisibleText,
  codexAgentText,
  summarizeCodexEvent,
  createEventState,
  isSubPath,
  resolveCwdWithinWorkspace,
  estimateTokens,
  buildCodexArgs,
};
