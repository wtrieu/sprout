import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLAUDE_LOGIN_EXPIRED_MESSAGE, callClaude, claudeLoggedIn, isClaudeAuthFailure } from "./claudeCli";

// The real envelope the CLI printed when its OAuth login lapsed (trimmed).
const EXPIRED =
  '{"type":"result","is_error":true,"terminal_reason":"api_error","result":"Failed to authenticate: OAuth session expired and could not be refreshed"}';

const prevBin = process.env.CLAUDE_BIN;
afterEach(() => {
  if (prevBin === undefined) delete process.env.CLAUDE_BIN;
  else process.env.CLAUDE_BIN = prevBin;
});

/** A stand-in `claude` that prints `stdout` and exits with `code`, logging each call. */
const fakeClaude = (stdout: string, code: number) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-claude-"));
  const log = path.join(dir, "calls");
  const bin = path.join(dir, "claude");
  fs.writeFileSync(path.join(dir, "out"), stdout);
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${log}"\ncat "${dir}/out"\nexit ${code}\n`, { mode: 0o755 });
  process.env.CLAUDE_BIN = bin;
  return { calls: () => fs.readFileSync(log, "utf8").trim().split("\n") };
};

describe("isClaudeAuthFailure", () => {
  it("recognises the expired-OAuth envelope and leaves other failures alone", () => {
    expect(isClaudeAuthFailure(EXPIRED)).toBe(true);
    expect(isClaudeAuthFailure("Not logged in · Please run /login")).toBe(true);
    expect(isClaudeAuthFailure("model claude-x not_found")).toBe(false);
    expect(isClaudeAuthFailure("overloaded")).toBe(false);
  });
});

describe("callClaude on an expired login", () => {
  it("throws the actionable message and does not retry on the fallback model", () => {
    const fake = fakeClaude(EXPIRED, 1);
    expect(() => callClaude("P", { model: "claude-fable-5" })).toThrow(CLAUDE_LOGIN_EXPIRED_MESSAGE);
    expect(fake.calls()).toHaveLength(1);
  });
});

describe("claudeLoggedIn", () => {
  it("reads loggedIn from `claude auth status`", () => {
    fakeClaude('{"loggedIn": false, "authMethod": "none"}', 0);
    expect(claudeLoggedIn()).toBe(false);
    fakeClaude('{"loggedIn": true}', 0);
    expect(claudeLoggedIn()).toBe(true);
  });

  it("is null when the output can't be read or the CLI is missing", () => {
    fakeClaude("garbage", 0);
    expect(claudeLoggedIn()).toBeNull();
    process.env.CLAUDE_BIN = "/nonexistent/claude";
    expect(claudeLoggedIn()).toBeNull();
  });
});
