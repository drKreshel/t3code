// oxlint-disable effecttsgo/node-builtin-import -- Runs the real bash script against SQLite files on disk.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const quote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;
const databases = ["state.sqlite", "statev2.sqlite", "fork.sqlite"];
let root: string;
let data: string;
let backup: string;
let functions: string;

beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-stable-backup-"));
  data = NodePath.join(root, "data");
  backup = NodePath.join(root, "backups");
  NodeFS.mkdirSync(data);
  const script = NodeFS.readFileSync(new URL("./stable-app.sh", import.meta.url), "utf8");
  functions = NodePath.join(root, "functions.sh");
  // Source the real command functions without invoking the CLI entry point.
  NodeFS.writeFileSync(functions, script.slice(0, script.indexOf('\ncase "${1:-}" in\n')));
});

afterEach(() => {
  NodeFS.chmodSync(data, 0o755);
  NodeFS.rmSync(root, { recursive: true, force: true });
});

function run(command: string, running: boolean) {
  return NodeChildProcess.execFileSync(
    "bash",
    [
      "-c",
      [
        `source ${quote(functions)}`,
        `DATA_DIR=${quote(data)}`,
        `BACKUP_ROOT=${quote(backup)}`,
        `PROFILE_DIR=${quote(NodePath.join(root, "profile"))}`,
        `LEGACY_PROFILE_DIR=${quote(NodePath.join(root, "legacy-profile"))}`,
        `APP_PATH=${quote(NodePath.join(root, "app"))}`,
        `PREVIOUS_APP_DIR=${quote(NodePath.join(root, "previous-app"))}`,
        `stable_app_running() { return ${running ? 0 : 1}; }`,
        command,
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
}

function createDatabase(file: string) {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(data, file));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE payload (value TEXT)");
  db.prepare("INSERT INTO payload VALUES (?)").run(file);
  return db;
}

function savedBackup() {
  return NodePath.join(backup, NodeFS.readdirSync(backup)[0]!);
}

function assertPayload(directory: string, file: string) {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(directory, file), { readOnly: true });
  try {
    expect(db.prepare("SELECT value FROM payload").get()?.value).toBe(file);
  } finally {
    db.close();
  }
}

describe("stable app backups", () => {
  it("backs up closed WAL databases without creating files beside the sources", () => {
    for (const file of databases) createDatabase(file).close();
    const storage = NodePath.join(root, "profile", "Local Storage", "leveldb");
    NodeFS.mkdirSync(storage, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(storage, "layout.log"), "folder assignments");
    NodeFS.chmodSync(data, 0o555);

    run("cmd_backup", false);

    const saved = savedBackup();
    for (const file of databases) {
      assertPayload(saved, file);
      expect(NodeFS.existsSync(NodePath.join(data, `${file}-wal`))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(data, `${file}-shm`))).toBe(false);
    }
    expect(
      NodeFS.readFileSync(NodePath.join(saved, "Local Storage", "leveldb", "layout.log"), "utf8"),
    ).toBe("folder assignments");
  });

  it("includes committed WAL rows while the app is running", () => {
    const connections = databases.map(createDatabase);
    try {
      expect(databases.every((file) => NodeFS.existsSync(NodePath.join(data, `${file}-wal`)))).toBe(
        true,
      );
      run("cmd_backup", true);
      for (const file of databases) assertPayload(savedBackup(), file);
      expect(NodeFS.existsSync(NodePath.join(savedBackup(), "Local Storage"))).toBe(false);
    } finally {
      for (const db of connections) db.close();
    }
  });

  it("copies a sound database again when its first copy reads as malformed", () => {
    for (const file of databases) createDatabase(file).close();
    const failedOnce = NodePath.join(root, "failed-once");

    const output = run(
      [
        // The restart on 2026-11-29 failed once like this on a database that later checked clean.
        `sqlite3() { if [[ "$2" == *statev2* && "$3" == VACUUM* && ! -e ${quote(failedOnce)} ]]; then touch ${quote(failedOnce)}; echo "Error: stepping, database disk image is malformed (11)" >&2; return 1; fi; command sqlite3 "$@"; }`,
        "cmd_backup",
      ].join("\n"),
      false,
    );

    expect(output).toContain("statev2.sqlite passed SQLite's integrity check; copying it again");
    expect(output).not.toContain("Backup failed");
    for (const file of databases) assertPayload(savedBackup(), file);
  });

  it("names a damaged database in the restart notification and installs nothing", () => {
    for (const file of databases) {
      const db = createDatabase(file);
      db.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) INSERT INTO payload SELECT hex(randomblob(500)) FROM n",
      );
      db.close();
    }
    // Page 2 is the payload table's root; garbage there is what SQLite calls malformed.
    const statev2 = NodeFS.openSync(NodePath.join(data, "statev2.sqlite"), "r+");
    NodeFS.writeSync(statev2, Buffer.alloc(4096, 0xff), 0, 4096, 4096);
    NodeFS.closeSync(statev2);

    const output = run(
      [
        "T3_STABLE_DETACHED=1",
        "RESTART_DELAY=0",
        "latest_zip() { echo prepared.zip; }",
        "reopen_app() { return 0; }",
        'notify() { echo "notification: $1"; }',
        "cmd_restart",
      ].join("\n"),
      false,
    );

    expect(output).toContain("statev2.sqlite failed SQLite's integrity check");
    // The check must read the closed file; an open error is not evidence of damage.
    expect(output).not.toContain("unable to open database file");
    expect(output).toContain(
      "notification: Update cancelled: a T3 Code database failed its integrity check.",
    );
    expect(NodeFS.existsSync(backup) ? NodeFS.readdirSync(backup) : []).not.toContainEqual(
      expect.stringMatching(/^\d{8}-\d{6}$/),
    );
  });

  it("keeps the install failure in the notification if reopening also fails", () => {
    const output = run(
      [
        "T3_STABLE_DETACHED=1",
        "RESTART_DELAY=0",
        "latest_zip() { echo prepared.zip; }",
        "cmd_install() { return 1; }",
        "reopen_app() { return 1; }",
        'notify() { echo "notification: $1"; }',
        "cmd_restart",
      ].join("\n"),
      false,
    );
    expect(output).toContain("Update failed; the previous app was kept.");
    expect(output).not.toContain("Installed, but T3 Code did not reopen.");
  });
});

describe("restarting the stable app", () => {
  it("keeps the Mac awake from before the app quits", () => {
    const awake = quote(NodePath.join(root, "awake"));
    const output = run(
      [
        "T3_STABLE_DETACHED=1",
        "RESTART_DELAY=1",
        "latest_zip() { echo prepared.zip; }",
        `caffeinate() { echo "$*" > ${awake}; }`,
        `quit_app() { echo "awake: $(cat ${awake})"; return 1; }`,
        "notify() { :; }",
        "(cmd_restart) || true",
      ].join("\n"),
      true,
    );
    expect(output).toMatch(/awake: -i -s -w \d+/);
  });
});

describe("quitting the stable app", () => {
  // `ps -axo ppid=,comm=` and `ps -axo pid=,ppid=,comm=` as macOS prints them.
  const quit = (backendRuns: boolean) =>
    run(
      [
        `APP_PATH="/Applications/$APP_NAME"`,
        `EXE="$APP_PATH/Contents/MacOS/\${APP_NAME%.app}"`,
        `killed=${quote(NodePath.join(root, "killed"))}`,
        `stable_app_running() { [ ! -e "$killed" ]; }`,
        `ask_app_to_quit() { :; }`,
        `sleep() { :; }`,
        `kill() { echo "kill $*"; [ "$1" != -KILL ] || touch "$killed"; }`,
        `ps() {`,
        `  case "$2" in`,
        `    pid=*) echo " 4242     1 $EXE"; ${backendRuns ? `echo " 4243  4242 $EXE"` : ":"} ;;`,
        `    ppid=*) echo "    1 $EXE"; ${backendRuns ? `echo " 4242 $EXE"` : ":"} ;;`,
        `  esac`,
        `}`,
        `if quit_app; then echo quit; else echo "still running"; fi`,
      ].join("\n"),
      true,
    );

  it("ends a main process that outlives its backend", () => {
    const output = quit(false);
    expect(output).toContain("kill -KILL 4242");
    expect(output).toMatch(/\nquit\n$/);
  });

  it("never force-ends the app while its backend runs", () => {
    const output = quit(true);
    expect(output).toContain("kill -TERM 4242");
    expect(output).not.toContain("-KILL");
    expect(output).toMatch(/still running\n$/);
  });
});
