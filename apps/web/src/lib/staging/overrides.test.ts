import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuthenticatedEmail } from "../auth";
import { sendEmail } from "../email";

const H = "cf-access-authenticated-user-email";
const req = (email?: string) => new Request("http://localhost/", { headers: email ? { [H]: email } : {} });

// Staging runs from the prod checkout, whose .env.local may set
// DEV_BYPASS_AUTH=true and a real RESEND_API_KEY (docs/muse-tester.md).
describe("staging overrides of local .env values", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ignores DEV_BYPASS_AUTH on staging: the Access email is the identity", () => {
    vi.stubEnv("DEV_BYPASS_AUTH", "true");
    vi.stubEnv("ALLOWED_EMAILS", "owner@x.y,tester@x.y");
    expect(getAuthenticatedEmail(req("tester@x.y"))).toBe("owner@x.y");
    vi.stubEnv("SPROUT_ENV", "staging");
    expect(getAuthenticatedEmail(req("tester@x.y"))).toBe("tester@x.y");
    expect(getAuthenticatedEmail(req())).toBeNull();
  });

  it("never sends email on staging, even with an API key", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("SPROUT_ENV", "staging");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await sendEmail({ subject: "s", html: "h" })).toEqual({ sent: false, id: null });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
