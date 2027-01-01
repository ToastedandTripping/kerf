/**
 * The whole job's first recording is the reference for every later change to the job. Made
 * after such a change, it would hold the change and nothing could show it. record.sh is run
 * here in a small repository of its own, with stand-ins for npx and cargo.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

// Every step starts git or a shell, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const SCRIPT = "src-tauri/tests/whole_job/record.sh";
const ENGINE = "src-tauri/src/commands/gcode.rs";
const FILES = ["requests.json", "replies.json", "job.gcode"].map(
  (name) => `src-tauri/tests/whole_job/${name}`
);
const REAL_SCRIPT = readFileSync(resolve(__dirname, "../../../..", SCRIPT), "utf8");

const engine = (product: string, tests: string) =>
  `fn ${product}() {}\n\n#[cfg(test)]\nmod golden_tests {\n    fn ${tests}() {}\n}\n`;

let root = "";
let repo = "";
let env: NodeJS.ProcessEnv = {};

function put(name: string, text: string, mode?: number): void {
  const path = join(repo, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
}

function run(command: string, args: string[]) {
  const done = spawnSync(command, args, { cwd: repo, env, encoding: "utf8" });
  if (done.error) throw done.error;
  return done;
}

function git(...args: string[]): string {
  const done = run("git", args);
  expect(done.status, `git ${args.join(" ")}: ${done.stderr}`).toBe(0);
  return done.stdout.trim();
}

function commit(): void {
  git("add", "-A");
  git("commit", "-q", "-m", "a step");
}

const recordedFiles = () => FILES.filter((name) => existsSync(join(repo, name)));

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "record-whole-job-")));
  repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);

  // A git hook that runs the suite sets GIT_DIR and others, which would point at the real one.
  env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/.test(name)));
  Object.assign(env, {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  });

  const folder = "src-tauri/tests/whole_job";
  writeFileSync(
    join(bin, "npx"),
    `#!/bin/sh\ncase "$RECORD_WHOLE_JOB" in\n` +
      `requests) echo new >${folder}/requests.json ;;\n` +
      `job) echo new >${folder}/job.gcode ;;\nesac\n`,
    { mode: 0o755 }
  );
  writeFileSync(join(bin, "cargo"), `#!/bin/sh\necho new >${folder}/replies.json\n`, {
    mode: 0o755,
  });

  git("init", "-q");
  put("src/app.ts", "base\n");
  put("src/lib/__tests__/a.test.ts", "base\n");
  put("src-tauri/src/engine/fill.rs", "base\n");
  put(ENGINE, engine("product", "tests"));
  commit();

  const base = /^BASE=[0-9a-f]{40}$/m;
  expect(REAL_SCRIPT).toMatch(base);
  put(SCRIPT, REAL_SCRIPT.replace(base, `BASE=${git("rev-parse", "HEAD")}`));
  commit();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the first recording of the whole job", () => {
  it("is made when only tests have changed since the base", () => {
    put("src/lib/__tests__/a.test.ts", "changed\n");
    put("src/lib/__tests__/b.test.ts", "new\n");
    put(ENGINE, engine("product", "other_tests"));
    commit();
    const done = run("sh", [SCRIPT]);
    expect(done.status, done.stderr).toBe(0);
    expect(recordedFiles()).toEqual(FILES);
  });

  it.each([
    ["the app", "src/app.ts", "changed\n"],
    ["the engine", "src-tauri/src/engine/fill.rs", "changed\n"],
    ["the command above its tests", ENGINE, engine("changed", "tests")],
  ])("is refused once %s has changed", (_, name, text) => {
    put(name, text);
    commit();
    const done = run("sh", [SCRIPT]);
    expect(done.status).toBe(1);
    expect(done.stderr).toContain(name);
    expect(recordedFiles()).toEqual([]);
  });
});

describe("a later recording of the whole job", () => {
  beforeEach(() => {
    for (const name of FILES) put(name, "old\n");
    commit();
    put("src/app.ts", "changed\n");
    commit();
  });

  it("never writes over the one that is there", () => {
    expect(run("sh", [SCRIPT]).status).toBe(1);
    for (const name of FILES) expect(readFileSync(join(repo, name), "utf8")).toBe("old\n");
  });

  it("is made on changed code once the old one is deleted, so git shows the difference", () => {
    for (const name of FILES) rmSync(join(repo, name));
    const done = run("sh", [SCRIPT]);
    expect(done.status, done.stderr).toBe(0);
    expect(git("diff", "--name-only").split("\n").sort()).toEqual([...FILES].sort());
  });
});
