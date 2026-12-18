import { describe, expect, it } from "vitest";
import { isStagingLocation } from "./StagingBanner";

describe("isStagingLocation", () => {
  it("is true on the staging hostname and port only", () => {
    expect(isStagingLocation({ hostname: "sprout-staging.jetfoundry.io", port: "" })).toBe(true);
    expect(isStagingLocation({ hostname: "127.0.0.1", port: "3110" })).toBe(true);
    expect(isStagingLocation({ hostname: "sprout.jetfoundry.io", port: "" })).toBe(false);
    expect(isStagingLocation({ hostname: "127.0.0.1", port: "3100" })).toBe(false);
  });
});
