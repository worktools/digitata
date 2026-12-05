import assert from "node:assert/strict";
import test from "node:test";
import { changedCodes, snapshotCodes } from "./snapshot.ts";

function makeSnapshot(body: string, extraCode = "println |before") {
  return [
    "{}",
    "  :files $ {}",
    "    |app.server $ %{} 'FileEntry",
    "      :defs $ {}",
    "        'parse-modules $ %{} 'CodeEntry",
    "          :code $ quote $ defn parse-modules () nil",
    `          :tests $ [] $ %{} 'TestEntry (:name |cr) (:code $ quote $ ${body})`,
    "        'start-server! $ %{} 'CodeEntry",
    `          :code $ quote $ defn start-server! () (${extraCode})`,
    "",
  ].join("\n");
}

test("snapshotCodes and changedCodes handle bare CR inside quoted Cirru strings", () => {
  // Literal 0x0d inside a quoted string, matching Rust calcit snapshot output.
  const testExpr = 'assert= |ok "|one\\n\r\\n"';
  const before = makeSnapshot(testExpr, "println |old");
  const after = makeSnapshot(testExpr, "println |new");

  const parsed = snapshotCodes(before);
  assert.equal(parsed.size, 2);
  const parseModules = parsed.get("app.server/parse-modules");
  assert.ok(parseModules?.tests);
  assert.deepEqual(parseModules.tests, [["|cr", ["assert=", "|ok", "|one\n\r\n"]]]);

  const changes = changedCodes(before, after);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].key, "app.server/start-server!");
  assert.deepEqual(changes[0].old, ["defn", "start-server!", [], ["println", "|old"]]);
  assert.deepEqual(changes[0].new, ["defn", "start-server!", [], ["println", "|new"]]);
});

test("snapshotCodes handles CRLF line endings", () => {
  const crlf = makeSnapshot('assert= |ok "|ok"', "println |crlf").replace(/\n/g, "\r\n");
  const parsed = snapshotCodes(crlf);
  assert.equal(parsed.size, 2);
  assert.deepEqual(parsed.get("app.server/start-server!")?.code, ["defn", "start-server!", [], ["println", "|crlf"]]);
});
