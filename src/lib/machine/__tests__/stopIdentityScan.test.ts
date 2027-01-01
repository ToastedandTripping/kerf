// @vitest-environment node
/**
 * The source shape the stop outcome relies on. It reads source and edits
 * nothing.
 *
 * "Stopped" is shown only when the ledger saw every request that could write or
 * stop. That holds while (a) every native stop runs inside a command TypeScript
 * posts through the ledger, (b) no new native code writes to the port, and
 * (c) every such command goes through `invokeMachine`. A change to any list
 * below is a change to that argument, not a test chore.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { ESLint } from "eslint";

const ROOT = process.cwd();
const RUST_ROOT = join(ROOT, "src-tauri/src");
const TS_ROOT = join(ROOT, "src");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const posix = (from: string, path: string) => relative(from, path).split(sep).join("/");

// ── Rust ────────────────────────────────────────────────────────────────────

interface RustFile {
  name: string;
  production: string[];
  tests: string[];
}

/** Production is everything before the first `#[cfg(test)]` that opens a test
 *  module. `//` comments are dropped. */
function splitRust(name: string, source: string): RustFile {
  const lines = source.split("\n").map((line) => line.replace(/\/\/.*$/, ""));
  const boundary = lines.findIndex((line, i) => {
    if (line.trim() !== "#[cfg(test)]") return false;
    let next = i + 1;
    while (lines[next]?.trim().startsWith("#[")) next++;
    return /^\s*(pub(\([^)]*\))?\s+)?mod\s+\w+/.test(lines[next] ?? "");
  });
  return boundary === -1
    ? { name, production: lines, tests: [] }
    : { name, production: lines.slice(0, boundary), tests: lines.slice(boundary) };
}

const rustFiles = walk(RUST_ROOT)
  .filter((path) => path.endsWith(".rs") && !path.endsWith("_tests.rs"))
  .map((path) => splitRust(posix(RUST_ROOT, path), readFileSync(path, "utf8")));

const FN_DECL = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/;

/** Every production match of `pattern`, as "file function token" with a count.
 *  Sites are named by their function, so moving lines changes nothing. A
 *  function's own declaration is not a use of its name. */
function sites(pattern: RegExp): { uses: Map<string, number>; declared: string[] } {
  const uses = new Map<string, number>();
  const declared: string[] = [];
  for (const file of rustFiles) {
    let enclosing = "(top level)";
    for (const line of file.production) {
      const decl = line.match(FN_DECL)?.[1];
      if (decl) enclosing = decl;
      let ownName = decl;
      for (const [token] of line.matchAll(pattern)) {
        if (token === ownName) {
          declared.push(`${file.name} ${token}`);
          ownName = undefined;
          continue;
        }
        const key = `${file.name} ${enclosing} ${token}`;
        uses.set(key, (uses.get(key) ?? 0) + 1);
      }
    }
  }
  return { uses, declared };
}

type Site = [file: string, fn: string, token: string, count: number];

const expected = (list: Site[]) =>
  new Map(list.map(([file, fn, token, count]) => [`${file} ${fn} ${token}`, count]));

/** Who can own a native stop: one line per place. */
const STOP_CALLERS: Site[] = [
  ["commands/serial.rs", "serial_connect_inner", "disconnect_inner", 1],
  ["commands/serial.rs", "serial_disconnect", "disconnect_inner_with_job", 1],
  ["commands/serial.rs", "disconnect_inner", "disconnect_inner_with_job", 1],
  ["commands/serial.rs", "disconnect_inner_with_job", "serial_stop_inner", 1],
  ["commands/serial.rs", "serial_stream_job_inner", "serial_stop_inner", 1],
  ["commands/serial.rs", "serial_abort_job", "serial_stop_inner", 1],
  ["commands/serial.rs", "serial_stop", "serial_stop_inner", 1],
  // The conditional stop has one caller: Kerf going away.
  ["commands/window_close.rs", "stop_at_exit", "serial_stop_if_unsettled", 1],
  // The body that sends the reset: reached by a claimed stop only.
  ["commands/serial.rs", "serial_stop_inner", "send_claimed_stop", 1],
  ["commands/serial.rs", "serial_stop_if_unsettled", "send_claimed_stop", 1],
];

/** Every production write call: one line per place. The first block writes to
 *  the port; a new line there needs the ledger to account for it. */
const WRITES: Site[] = [
  ["commands/serial.rs", "write_probe", "write_all(", 1],
  ["commands/serial.rs", "serial_connect_inner", "write_all(", 1],
  ["commands/serial.rs", "serial_send_inner", "write_all(", 3],
  ["commands/serial.rs", "send_byte_inner", "write_all(", 1],
  ["commands/serial.rs", "send_claimed_stop", "write_all(", 2],
  ["commands/serial_pump.rs", "run_buffered_pump_noted", "write_all(", 1],
  // The recorder's port: it passes on the write it was given, and adds none.
  ["commands/serial_recorder.rs", "write", ".write(", 1],
  // Formatting and other writes that never reach the port.
  ["engine/limits.rs", "fmt", "write!(", 2],
  ["commands/serial_recorder.rs", "why", "write!(", 1],
];

describe("Rust: who can stop, and who can write", () => {
  it("finds the test-module boundary (positive control)", () => {
    const serial = rustFiles.find((f) => f.name === "commands/serial.rs")!;
    expect(serial.tests[0].trim()).toBe("#[cfg(test)]");
    expect(serial.tests[1]).toMatch(/^mod tests/);
    const after = serial.tests.join("\n").match(/(serial_stop_inner|disconnect_inner\w*)\(/g);
    expect(after!.length).toBeGreaterThanOrEqual(5);
  });

  it("has exactly the known stop callers, by every mention of the five names", () => {
    const found = sites(
      /\b(serial_stop_inner|serial_stop_if_unsettled|send_claimed_stop|disconnect_inner_with_job|disconnect_inner)\b/g
    );
    expect(found.uses).toEqual(expected(STOP_CALLERS));
    expect(found.declared.sort()).toEqual([
      "commands/serial.rs disconnect_inner",
      "commands/serial.rs disconnect_inner_with_job",
      "commands/serial.rs send_claimed_stop",
      "commands/serial.rs serial_stop_if_unsettled",
      "commands/serial.rs serial_stop_inner",
    ]);
  });

  it("has exactly the known write calls", () => {
    expect(sites(/write_all\(|\.write\(|write!\(|writeln!\(/g).uses).toEqual(expected(WRITES));
  });
});

// ── TypeScript ──────────────────────────────────────────────────────────────

const LEDGER = "lib/machine/activityLedger.ts";
const GUARDED = [
  "serial_send",
  "serial_send_byte",
  "serial_job_begin",
  "serial_stream_job",
  "serial_connect",
  "serial_disconnect",
  "serial_abort_job",
];

const sources = walk(TS_ROOT)
  .map((path) => ({ path, name: posix(TS_ROOT, path) }))
  .filter(({ name }) => /\.tsx?$/.test(name))
  .filter(({ name }) => !/(^|\/)__tests__\/|\.test\.tsx?$/.test(name))
  .map(({ path, name }) => {
    const text = readFileSync(path, "utf8");
    return { name, text, ast: ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true) };
  });

interface Literal {
  file: string;
  value: string;
  /** The callee it is the first argument of, or null. */
  callee: string | null;
  node: ts.Node;
}

function literals(wanted: string[]): Literal[] {
  const out: Literal[] = [];
  for (const source of sources) {
    if (source.name === LEDGER) continue;
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node) && wanted.includes(node.text)) {
        const parent = node.parent;
        const callee =
          ts.isCallExpression(parent) && parent.arguments[0] === node
            ? parent.expression.getText()
            : null;
        out.push({ file: source.name, value: node.text, callee, node });
      }
      ts.forEachChild(node, visit);
    };
    visit(source.ast);
  }
  return out;
}

describe("TypeScript: the seam", () => {
  it("posts all seven commands through invokeMachine (ten sites today)", () => {
    const found = literals(GUARDED);
    expect(found.filter((l) => l.callee !== "invokeMachine")).toEqual([]);
    expect(found.map((l) => `${l.file} ${l.value}`).sort()).toEqual(
      [
        "lib/machine/connection.ts serial_abort_job",
        "lib/machine/connection.ts serial_connect",
        // The operator's, and the close of a connect a Disconnect overtook.
        "lib/machine/connection.ts serial_disconnect",
        "lib/machine/connection.ts serial_disconnect",
        "lib/machine/connection.ts serial_send",
        "lib/machine/connection.ts serial_send",
        "lib/machine/connection.ts serial_send",
        "lib/machine/connection.ts serial_send_byte",
        "lib/machine/jobSession.ts serial_job_begin",
        "lib/machine/jobStream.ts serial_stream_job",
      ].sort()
    );
  });

  it("names serial_stop once, dispatched first and recorded at once", () => {
    const found = literals(["serial_stop"]);
    expect(found.map((l) => [l.file, l.callee])).toEqual([["lib/machine/connection.ts", "invoke"]]);

    let statement: ts.Node = found[0].node;
    while (!ts.isBlock(statement.parent)) statement = statement.parent;
    const block = statement.parent as ts.Block;
    const after = block.statements
      .slice(block.statements.indexOf(statement as ts.Statement) + 1)
      .map((s) => s.getText());
    expect(after.slice(0, 2)).toEqual(["sentOn = connId;", "stopReserve();"]);
    expect(after[2]).toBe("attempt = beginStopAttempt(sentOn);");

    let method: ts.Node = block;
    while (!ts.isMethodDeclaration(method)) method = method.parent;
    expect(method.name.getText()).toBe("emergencyStop");
  });

  it("uses the reserve-to-post test hook nowhere outside tests", () => {
    const users = sources.filter((s) => s.text.includes("_testBetweenReserveAndPost"));
    expect(users.map((s) => s.name)).toEqual([LEDGER]);
  });

  it("has one GRBL line normaliser", () => {
    const definition = /\b(function|const|let|var)\s+normalizeGrblLine\b/;
    const defined = sources.filter((s) => definition.test(s.text));
    expect(defined.map((s) => s.name)).toEqual(["lib/machine/grblLine.ts"]);
  });
});

// ── The invoke lint rules ───────────────────────────────────────────────────

const eslint = new ESLint({ cwd: ROOT });
const CORE = '"@tauri-apps/api/core"';

async function restricted(code: string, file = "lib/machine/lintFixture.ts"): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: join(TS_ROOT, file) });
  const fatal = result.messages.filter((m) => m.fatal);
  expect(fatal).toEqual([]);
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.message);
}

describe("invoke lint rules", () => {
  it.each<[string, string, string]>([
    [
      "a built command name",
      `import { invoke } from ${CORE};\nvoid invoke(\`serial_\${"send"}\`, {});`,
      "invoke: the command name must be a string literal.",
    ],
    [
      "a variable command name",
      `declare const c: string;\ndeclare function invokeMachine(c: string): void;\ninvokeMachine(c);`,
      "invoke: the command name must be a string literal.",
    ],
    [
      "an alias",
      `import { invoke } from ${CORE};\nconst i = invoke;\nvoid i("serial_send", {});`,
      "invoke: call it directly, never pass it around as a value.",
    ],
    [
      "a renamed import",
      `import { invoke as inv } from ${CORE};\nvoid inv("serial_send");`,
      "invoke: do not rename it on import.",
    ],
    [
      "a namespace import",
      `import * as core from ${CORE};\nexport const c = core;`,
      "invoke: import it by name, never through a namespace or a re-export.",
    ],
    [
      "the core through the package root",
      `import { core } from "@tauri-apps/api";\ndeclare const c: string;\nvoid core.invoke(c);`,
      "invoke: import from the core module, never from the package root.",
    ],
    [
      "a dynamic import",
      `export const core = import(${CORE});`,
      "invoke: no dynamic import of the Tauri core.",
    ],
    [
      "the bridge's internals",
      `declare const window: any;\nwindow.__TAURI_INTERNALS__.invoke("serial_send");`,
      "invoke: never reach the bridge's internals.",
    ],
  ])(
    "rejects %s",
    async (_name, code, message) => {
      expect(await restricted(code)).toContain(message);
    },
    60_000
  );

  it("allows a direct literal call, a type query and an object key", async () => {
    const code = `import { invoke } from ${CORE};\nexport type T = typeof invoke;\nvoid invoke<string>("ok_cmd", {});\nexport const q = { invoke: 1 };`;
    expect(await restricted(code)).toEqual([]);
  }, 60_000);

  it("leaves every file that uses the core clean, the ledger by exemption", async () => {
    const users = sources.filter((s) => s.text.includes(`from ${CORE}`));
    expect(users.map((s) => s.name)).toContain(LEDGER);
    for (const user of users) {
      expect([user.name, await restricted(user.text, user.name)]).toEqual([user.name, []]);
    }
  }, 120_000);
});
