/**
 * Small shared pieces used by every provider module: the sync context and the
 * shapes a test or sync returns.
 */
import type { ConnectorRowCount, ConnectorTestResult } from "@/lib/connectors/types";
import type { CampaignRow, CountryRow } from "@/lib/connectors/write.server";

export interface SyncContext {
  from: string;
  to: string;
  campaigns: CampaignRow[];
  countries: CountryRow[];
  countryCodes: Set<string>;
  defaultCountry: string | null;
  warnings: string[];
}

export interface ProviderSyncResult {
  rows: ConnectorRowCount[];
  accountsLinked: number;
  warnings: string[];
  notes: string[];
}

export function okTest(
  message: string,
  input: {
    checks?: ConnectorTestResult["checks"];
    details?: ConnectorTestResult["details"];
    warnings?: string[];
    avatarDataUrl?: string | null;
  } = {},
): ConnectorTestResult {
  return {
    ok: true,
    message,
    error: null,
    checks: input.checks ?? [],
    details: input.details ?? [],
    warnings: input.warnings ?? [],
    avatarDataUrl: input.avatarDataUrl ?? null,
    saved: false,
    credentialsWarning: null,
  };
}

export function failTest(error: string, warnings: string[] = []): ConnectorTestResult {
  return {
    ok: false,
    message: "Connection failed",
    error,
    checks: [],
    details: [],
    warnings,
    avatarDataUrl: null,
    saved: false,
    credentialsWarning: null,
  };
}

export function describeError(err: unknown, fallback = "Unknown API error"): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export const numberOr = (value: unknown, fallback = 0): number => {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
};

export const stringOr = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

/** `2026-10-31T12:00:00+0000` and `2026-10-31` both become `2026-10-31`. */
export const dayOf = (value: string | undefined | null): string | null => {
  if (!value) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString().slice(0, 10);
};
