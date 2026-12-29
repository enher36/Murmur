import { expect, it } from "vitest";
import { endpoint } from "../src/translation/providers.js";

it("preserves compatible API versions and OpenAI gateways", () => {
  for (const path of ["/api/v3", "/api/paas/v4", "/v1beta/openai", "/v1beta", "/v2-preview"]) {
    expect(endpoint({ baseUrl: "https://example.org" + path + "/", protocol: "openai" }).pathname)
      .toBe(path + "/chat/completions");
  }
});
