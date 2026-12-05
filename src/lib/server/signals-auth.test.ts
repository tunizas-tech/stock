import { describe, expect, it } from "vitest";
import { signalsBearerOk } from "./signals-auth";

const env = { SIGNALS_TOKEN: "sig", SIGNALS_EXPLAIN_TOKEN: "exp" };

describe("signals-auth", () => {
  it("explain token opens only explain-claim", () => {
    expect(signalsBearerOk("POST", "/api/signals/explain-claim", "Bearer exp", env)).toBe(true);
    expect(signalsBearerOk("POST", "/api/signals/check", "Bearer exp", env)).toBe(false);
    expect(signalsBearerOk("GET", "/api/signals/summary", "Bearer exp", env)).toBe(false);
    expect(signalsBearerOk("GET", "/api/signals/explain-claim", "Bearer exp", env)).toBe(false);
  });

  it("signals token does not open explain-claim or agent routes", () => {
    expect(signalsBearerOk("POST", "/api/signals/check", "Bearer sig", env)).toBe(true);
    expect(signalsBearerOk("POST", "/api/signals/ack", "Bearer sig", env)).toBe(true);
    expect(signalsBearerOk("GET", "/api/signals/summary", "Bearer sig", env)).toBe(true);
    expect(signalsBearerOk("GET", "/api/signals/health", "Bearer sig", env)).toBe(true);
    expect(signalsBearerOk("POST", "/api/signals/explain-claim", "Bearer sig", env)).toBe(false);
    expect(signalsBearerOk("POST", "/api/journal/agent", "Bearer sig", env)).toBe(false);
    expect(signalsBearerOk("GET", "/api/signals/check", "Bearer sig", env)).toBe(false); // 메서드 불일치
    expect(signalsBearerOk("POST", "/api/signals/check/", "Bearer sig", env)).toBe(false); // 완전 일치
  });

  it("empty env closes", () => {
    expect(signalsBearerOk("POST", "/api/signals/check", "Bearer ", { SIGNALS_TOKEN: "" })).toBe(false);
    expect(signalsBearerOk("POST", "/api/signals/check", "Bearer sig", {})).toBe(false);
    expect(signalsBearerOk("POST", "/api/signals/explain-claim", "Bearer exp", { SIGNALS_TOKEN: "sig" })).toBe(false);
    expect(signalsBearerOk("POST", "/api/signals/check", null, env)).toBe(false);
  });
});
