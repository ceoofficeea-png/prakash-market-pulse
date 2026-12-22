import { describe, expect, it } from "vitest";

import {
  allowedConnectorHosts,
  assertAllowedConnectorUrl,
  OutboundUrlError,
} from "@/lib/connectors/url-guard.server";

describe("connector URL guard", () => {
  it("allows the company website and its subdomains", () => {
    expect(() => assertAllowedConnectorUrl("https://www.prakashpump.com/")).not.toThrow();
    expect(() => assertAllowedConnectorUrl("https://prakashpump.com/api/telemetry")).not.toThrow();
    expect(allowedConnectorHosts()).toContain("prakashpump.com");
  });

  it("rejects other public hosts", () => {
    expect(() => assertAllowedConnectorUrl("https://example.com/feed")).toThrow(OutboundUrlError);
  });

  it("rejects private and loopback addresses", () => {
    for (const url of [
      "http://localhost:3000/",
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/",
      "http://192.168.1.1/",
      "http://[::1]/",
    ]) {
      expect(() => assertAllowedConnectorUrl(url)).toThrow();
    }
  });

  it("rejects unsupported protocols and embedded credentials", () => {
    expect(() => assertAllowedConnectorUrl("file:///etc/passwd")).toThrow();
    expect(() => assertAllowedConnectorUrl("gopher://www.prakashpump.com/")).toThrow();
    expect(() => assertAllowedConnectorUrl("https://user:pass@www.prakashpump.com/")).toThrow();
  });

  it("does not accept lookalike domains", () => {
    expect(() => assertAllowedConnectorUrl("https://prakashpump.com.evil.test/")).toThrow();
    expect(() => assertAllowedConnectorUrl("https://notprakashpump.com/")).toThrow();
  });
});
