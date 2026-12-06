import { describe, expect, it } from "vitest";
import { kisBase, kisIsMock, signalsMode } from "./signals-env";

describe("signals-env", () => {
  it("kisIsMock checks the hostname only", () => {
    expect(kisIsMock({ KIS_BASE_URL: "https://openapivts.koreainvestment.com:29443" })).toBe(true);
    expect(kisIsMock({ KIS_BASE_URL: "https://openapi.koreainvestment.com:9443/?openapivts" })).toBe(false);
    expect(kisIsMock({ KIS_BASE_URL: "https://evil.example/openapivts" })).toBe(false);
    expect(kisIsMock({ KIS_BASE_URL: "not a url" })).toBe(false);
    expect(kisIsMock({})).toBe(false);
  });

  it("kisBase drops trailing slashes", () => {
    expect(kisBase({ KIS_BASE_URL: "https://openapivts.koreainvestment.com:29443/" })).toBe(
      "https://openapivts.koreainvestment.com:29443",
    );
    expect(kisBase({ KIS_BASE_URL: "https://openapivts.koreainvestment.com:29443//" })).toBe(
      "https://openapivts.koreainvestment.com:29443",
    );
    expect(kisBase({})).toBe("https://openapi.koreainvestment.com:9443");
  });

  it("signalsMode defaults to shadow", () => {
    expect(signalsMode({})).toBe("shadow");
    expect(signalsMode({ SIGNALS_MODE: "garbage" })).toBe("shadow");
    expect(signalsMode({ SIGNALS_MODE: "live" })).toBe("live");
    expect(signalsMode({ SIGNALS_MODE: "off" })).toBe("off");
  });
});
