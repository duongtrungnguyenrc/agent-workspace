import { spawn, spawnSync } from "node:child_process";
import { codexRuntime, claudeRuntime } from "./adapters.ts";
import type { RuntimeDefinition, RuntimeLaunch, RunningRuntime } from "./types.ts";

const SAFE_ENV = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TERM", "COLORTERM", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME"];
const RUNTIME_ENV = new Set(["OPENAI_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "AWS_REGION", "AWS_PROFILE"]);

function environment(extra: Record<string, string> = {}) {
  const safe: Record<string, string> = {};
  for (const key of SAFE_ENV) if (process.env[key]) safe[key] = String(process.env[key]);
  for (const [key, value] of Object.entries(extra)) if (RUNTIME_ENV.has(key)) safe[key] = value;
  return { ...safe, VIBE_KANBAN_RUNTIME: "1", NO_COLOR: "1" };
}

export function createRuntimeManager(persistence: any, options: { runtimes?: RuntimeDefinition[]; killAfterMs?: number; withLaunchConfig?:(input:{runtimeId:string;model:string},action:(config:{model?:string;environment?:Record<string,string>})=>any)=>Promise<any>; onHeartbeat?:(session:any)=>void } = {}) {
  const definitions = new Map((options.runtimes || [codexRuntime, claudeRuntime]).map((item) => [item.id, item]));
  const running = new Map<string, RunningRuntime>();
  const emit = (session: any, type: string, payload: any) => {
    if (type === "runtime.resume") { persistence.updateSession(session.id, payload); persistence.appendEvent(session.runId,"runtime.resume",payload); return; }
    if (type === "usage.updated") { persistence.saveUsage(session.runId, payload); return; }
    if (type === "tool.activity") { persistence.saveTool({ ...payload, runId: session.runId }); return; }
    if (type === "input.requested") { persistence.requestInput(session.id, payload); return; }
    persistence.appendEvent(session.runId, type, payload);
  };
  const detected = (definition: RuntimeDefinition) => {
    const result = spawnSync(definition.executable, definition.detectArgs, { encoding: "utf8", timeout: 3000, env: environment() });
    return { id: definition.id, name: definition.name, executable: definition.executable, available: !result.error && result.status === 0, version: String(result.stdout || result.stderr || "").trim(), supportsResume: true, supportsStructuredEvents: true };
  };
  return {
    list() { return [...definitions.values()].map(detected); },
    active() { return [...running.keys()].map((id) => persistence.session(id)); },
    async launch(input: RuntimeLaunch) {
      if (running.has(input.sessionId)) throw new Error("runtime session is already active");
      const session = persistence.session(input.sessionId);
      const workspace = persistence.workspace(session.workspaceId);
      const definition = definitions.get(session.runtimeId);
      if (!definition) throw new Error("runtime is not supported");
      if (!detected(definition).available) throw new Error(`${definition.name} runtime is unavailable`);
      const launchWith = (resolved: { model?: string; environment?: Record<string,string> } = {}) => {
      persistence.transitionSession(session.id, "starting", { resumeId: input.resumeId });
      const child = spawn(definition.executable, definition.buildArgs({ ...input, model: resolved.model || input.model, workspace }), { cwd: workspace.root, env: environment(resolved.environment || input.environment), stdio: ["pipe", "pipe", "pipe"] });
      const heartbeat = setInterval(() => options.onHeartbeat?.(session), 30_000); heartbeat.unref();
      let stdout = ""; let stderr = ""; let stopping = false;
      const consume = (channel: "stdout" | "stderr", chunk: Buffer) => {
        options.onHeartbeat?.(session);
        if (channel === "stderr") { stderr += chunk.toString(); while (stderr.includes("\n")) { const [line, ...rest] = stderr.split("\n"); stderr = rest.join("\n"); if (line) emit(session, "output.delta", { channel, delta: line }); } return; }
        stdout += chunk.toString(); while (stdout.includes("\n")) { const [line, ...rest] = stdout.split("\n"); stdout = rest.join("\n"); for (const event of definition.parseLine(line)) emit(session, event.type, event.payload); }
      };
      const runtime: RunningRuntime = {
        sessionId: session.id,
        process: child,
        input(value) { if (!child.stdin.destroyed) child.stdin.write(`${definition.encodeInput?.(value) || value}\n`); },
        async cancel() { if (child.exitCode !== null) return; stopping = true; child.kill("SIGTERM"); await new Promise<void>((resolve) => { const timer=setTimeout(()=>{if(child.exitCode===null)child.kill("SIGKILL");resolve();},options.killAfterMs||3000);child.once("exit",()=>{clearTimeout(timer);resolve();}); }); },
      };
      running.set(session.id, runtime);
      const detach = persistence.attachRuntime(session.id, { input: (value: string) => runtime.input(value), cancel: () => runtime.cancel() });
      child.once("spawn", () => { persistence.transitionSession(session.id, "running", { processId: child.pid }); if(definition.promptOnStdin)runtime.input(input.prompt); });
      child.stdout.on("data", (chunk) => consume("stdout", chunk)); child.stderr.on("data", (chunk) => consume("stderr", chunk));
      child.once("error", (error) => emit(session, "run.error", { code: "runtime_unavailable", message: error.message, retryable: false }));
      child.once("close", (code) => { clearInterval(heartbeat);running.delete(session.id);detach();if (stdout.trim()) for (const event of definition.parseLine(stdout.trim())) emit(session,event.type,event.payload); if (stderr.trim()) emit(session,"output.delta",{channel:"stderr",delta:stderr.trim()}); const current=persistence.session(session.id); if (!["completed","failed","cancelled"].includes(current.status)){const terminal=stopping?"cancelled":code===0&&current.status!=="waiting_for_input"?"completed":"failed";persistence.transitionSession(session.id,terminal);} });
      return persistence.session(session.id);
      };
      return input.model&&options.withLaunchConfig ? options.withLaunchConfig({runtimeId:session.runtimeId,model:input.model},launchWith) : launchWith();
    },
    async cancel(sessionId: string) { const runtime=running.get(sessionId); if (!runtime) return persistence.cancelRun(persistence.session(sessionId).runId); const session=persistence.session(sessionId); if (["running","waiting_for_input"].includes(session.status)) persistence.transitionSession(sessionId,"stopping"); else if (session.status==="starting") persistence.transitionSession(sessionId,"cancelled"); await runtime.cancel(); return persistence.session(sessionId); },
    input(sessionId: string, value: string) { const runtime=running.get(sessionId); if (!runtime) throw new Error("runtime session is not connected"); runtime.input(value); return { delivered: true }; },
    close: async () => { await Promise.all([...running.values()].map((runtime) => { const session=persistence.session(runtime.sessionId); if (["running","waiting_for_input"].includes(session.status)) persistence.transitionSession(runtime.sessionId,"stopping"); else if (session.status==="starting") persistence.transitionSession(runtime.sessionId,"cancelled"); return runtime.cancel(); })); },
  };
}
