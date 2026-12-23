import { describe, expect, it } from "vitest";
import { assertNoSecret, findSecret, redactSecrets } from "./secrets";

const header = "Authorization: Bearer abcdefghijklmnopqrstuvwx0123";

describe("secret patterns", () => {
  it("refuses a bearer token and removes it from transcripts", () => {
    expect(findSecret(header)).toBe("bearer token");
    expect(() => assertNoSecret("auth", `Send ${header} with every call.`)).toThrow(/bearer token/);
    expect(redactSecrets(`curl -H "${header}" api`)).toBe('curl -H "Authorization: [removed: bearer token]" api');
  });

  it("leaves prose about bearer tokens and short values alone", () => {
    expect(findSecret("The API expects a Bearer token in the Authorization header.")).toBeNull();
    expect(findSecret("Authorization: Bearer <token>")).toBeNull();
    expect(findSecret("We use bearer authentication-mechanisms-everywhere here.")).toBeNull();
    expect(findSecret("Bearer /api/v1/accounts/settings/notifications")).toBeNull();
    expect(findSecret("bearer abcdefghijklmnopqrstuvwx0123")).toBe("bearer token");
  });
});
