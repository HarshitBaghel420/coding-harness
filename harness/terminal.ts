import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
export function continuousSnow(): () => void {
  if (!process.stdout.isTTY || process.env.SNOW_ANIMATION === "false" || process.env.NO_COLOR) return () => {};
  let frame = 0;
  const paint = () => {
    const rows = process.stdout.rows || 24;
    const width = Math.max(1, (process.stdout.columns || 80) - 1);
    if (rows < 8) return;
    const flakes = Array.from({ length: width }, (_, x) => (x + frame) % 13 === 0 ? "*" : (x + frame * 2) % 19 === 0 ? "." : " ").join("");
    process.stdout.write(`\x1b7\x1b[1;${rows - 1}r\x1b[${rows};1H\x1b[96m${flakes}\x1b[0m\x1b8`);
    frame++;
  };
  const timer = setInterval(paint, 180);
  timer.unref();
  const stop = () => {
    clearInterval(timer);
    process.stdout.write("\x1b7\x1b[r\x1b[999;1H\x1b[2K\x1b8");
    process.off("exit", stop);
  };
  process.once("exit", stop);
  return stop;
}
export async function snowIntro(): Promise<void> {
  if (!process.stdout.isTTY || process.env.SNOW_ANIMATION === "false" || process.env.NO_COLOR) return;
  process.stdout.write("\x1b[2J\x1b[H");
  await new Promise<void>(resolve => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./snow-animation.mjs", import.meta.url)), String(Math.max(10, Math.min(process.stdout.columns || 70, 100) - 1))], { stdio: ["ignore", "inherit", "ignore"], env: {} });
    const timer = setTimeout(() => { child.kill(); resolve(); }, 1800);
    const done = () => { clearTimeout(timer); resolve(); };
    child.on("error", done); child.on("close", done);
  });
}

const color = (n: number, s: string) => process.env.NO_COLOR ? s : `\x1b[${n}m${s}\x1b[0m`;
export function welcome(workdir: string, model: string): void {
  const width = Math.min(process.stdout.columns || 80, 100);
  const center = (s: string) => " ".repeat(Math.max(0, Math.floor((width - s.length) / 2))) + s;
  process.stdout.write("\x1b[2J\x1b[H");
  process.stdout.write(color(90, "  SNOW HARNESS                                      cli-snow\n"));
  process.stdout.write("\n\n\n" + color(96, center("❄  S N O W")) + "\n" + color(97, center("H A R N E S S")) + "\n\n");
  process.stdout.write(center("Inspect · Plan · Edit · Test") + "\n\n");
  process.stdout.write(color(90, `  ${workdir}\n  ${model}\n\n`));
  process.stdout.write("  /plan read-only   /build edit   /new fresh chat   /help commands\n");
  process.stdout.write(color(90, "  ↑↓ history · Tab complete commands · Ctrl+C exit\n\n"));
}
export function terminalInput() {
  const commands = ["/approvals", "/provider", "/model", "/help", "/plan", "/build", "/new", "/clear", "/tokens", "/compact", "/exit"];
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true,
    completer: (line: string) => [commands.filter(c => c.startsWith(line)), line] });
  const queue: string[] = [];
  let waiting: ((line: string | null) => void) | undefined;
  let closed = false;
  rl.on("line", line => { if (waiting) { const resolve = waiting; waiting = undefined; resolve(line); } else queue.push(line); });
  rl.on("close", () => { closed = true; waiting?.(null); waiting = undefined; });
  rl.on("SIGINT", () => { rl.close(); process.stdout.write("\n"); process.exit(0); });
  return {
    nextLine: () => queue.length ? Promise.resolve(queue.shift()!) : closed ? Promise.resolve(null) : new Promise<string | null>(resolve => { waiting = resolve; }),
    prompt: (mode: string) => { rl.setPrompt(color(96, `  ${mode} ❯ `)); rl.prompt(); },
    close: () => rl.close(),
  };
}
