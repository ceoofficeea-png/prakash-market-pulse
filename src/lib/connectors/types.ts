/**
 * Shared shapes for the API connectors. Client-safe: no credentials, no calls.
 */
import type { ConnectorId, FieldKey, SyncFrequency } from "@/lib/connectors/registry";

export type ConnectorConfig = Partial<Record<FieldKey, string>> & {
  syncFrequency?: SyncFrequency;
};

export interface ConnectorCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface ConnectorDetail {
  label: string;
  value: string;
}

export interface ConnectorTestResult {
  ok: boolean;
  message: string;
  error: string | null;
  checks: ConnectorCheck[];
  details: ConnectorDetail[];
  warnings: string[];
  /** Re-served server-side for providers whose CDN is blocked in India. */
  avatarDataUrl: string | null;
  saved: boolean;
  credentialsWarning: string | null;
}

export interface ConnectorRowCount {
  table: string;
  count: number;
}

export interface ConnectorSyncSummary {
  ok: true;
  provider: ConnectorId;
  label: string;
  totalRows: number;
  rows: ConnectorRowCount[];
  accountsLinked: number;
  lastSyncAt: string;
  warnings: string[];
  notes: string[];
}

export interface ConnectorState {
  configured: boolean;
  testStatus: string | null;
  testMessage: string | null;
  lastTestedAt: string | null;
  lastSyncAt: string | null;
  syncFrequency: SyncFrequency;
  /** Non-secret saved values, so the dialog can prefill them. */
  config: ConnectorConfig;
  /** Which secret fields already have a saved value. */
  secretsSaved: Partial<Record<FieldKey, boolean>>;
  missingColumns: string[];
  error: string | null;
}

export const defaultFrequency = (value: string | null | undefined): SyncFrequency =>
  value === "Hourly" || value === "Manual" || value === "Daily" ? value : "Daily";
