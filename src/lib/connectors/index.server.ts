/**
 * Dispatcher for the non-Meta connectors: one place that loads saved
 * credentials, runs a provider test or sync, and keeps `api_credentials` and
 * `api_connections` in step.
 */
import { CONNECTORS, type ConnectorId } from "@/lib/connectors/registry";
import {
  cleanConnectorConfig,
  configFromRow,
  credentialsColumnMessage,
  detectMissingCredentialColumns,
  readCredentialRow,
  recordConnectorSync,
  saveConnectorCredentials,
} from "@/lib/connectors/credentials.server";
import {
  describeError,
  type ProviderSyncResult,
  type SyncContext,
} from "@/lib/connectors/shared.server";
import type {
  ConnectorConfig,
  ConnectorState,
  ConnectorSyncSummary,
  ConnectorTestResult,
} from "@/lib/connectors/types";
import { defaultFrequency } from "@/lib/connectors/types";
import { loadContext, markConnection, syncWindow } from "@/lib/connectors/write.server";

import * as googleAds from "@/lib/connectors/providers/google-ads.server";
import * as ga4 from "@/lib/connectors/providers/ga4.server";
import * as youtube from "@/lib/connectors/providers/youtube.server";
import * as snapchat from "@/lib/connectors/providers/snapchat.server";
import * as x from "@/lib/connectors/providers/x.server";
import * as tiktok from "@/lib/connectors/providers/tiktok.server";
import * as whatsapp from "@/lib/connectors/providers/whatsapp.server";
import * as website from "@/lib/connectors/providers/website.server";

interface ProviderModule {
  test: (config: ConnectorConfig) => Promise<ConnectorTestResult>;
  sync: (config: ConnectorConfig, context: SyncContext) => Promise<ProviderSyncResult>;
}

const PROVIDERS: Record<ConnectorId, ProviderModule> = {
  google_ads: googleAds,
  ga4,
  youtube,
  snapchat,
  x,
  tiktok,
  whatsapp,
  website,
};

/** Fields a provider needs before a test can run (optional ones are excluded). */
function missingFields(id: ConnectorId, config: ConnectorConfig): string[] {
  return CONNECTORS[id].fields
    .filter((field) => !field.optional)
    .filter((field) => {
      const value = config[field.key];
      return typeof value !== "string" || !value.trim();
    })
    .map((field) => field.label);
}

async function requireConfig(id: ConnectorId): Promise<ConnectorConfig> {
  const definition = CONNECTORS[id];
  let row;
  try {
    row = await readCredentialRow(definition.provider);
  } catch (err) {
    throw new Error(describeError(err, "Could not read saved credentials."));
  }
  const config = configFromRow(row);
  const missing = missingFields(id, config);
  if (!row || missing.length) {
    throw new Error(
      `${definition.name} is not configured yet. Open Configure and save the ${missing.join(", ") || "credentials"} first.`,
    );
  }
  return config;
}

export async function testConnectorInternal(
  id: ConnectorId,
  input: ConnectorConfig,
): Promise<ConnectorTestResult> {
  const definition = CONNECTORS[id];
  let row;
  try {
    row = await readCredentialRow(definition.provider);
  } catch (err) {
    return {
      ok: false,
      message: "Connection failed",
      error: describeError(err, "Could not read saved credentials."),
      checks: [],
      details: [],
      warnings: [],
      avatarDataUrl: null,
      saved: false,
      credentialsWarning: null,
    };
  }

  const config: ConnectorConfig = {
    ...configFromRow(row),
    ...cleanConnectorConfig(input, id),
  };
  const missing = missingFields(id, config);
  if (missing.length) {
    return {
      ok: false,
      message: "Connection failed",
      error: `Enter the ${missing.join(", ")} before testing.`,
      checks: [],
      details: [],
      warnings: [],
      avatarDataUrl: null,
      saved: false,
      credentialsWarning: null,
    };
  }

  const result = await PROVIDERS[id].test(config);
  const syncFrequency = defaultFrequency(config.syncFrequency ?? definition.defaultFrequency);

  try {
    const { missingColumns } = await saveConnectorCredentials({
      id,
      config: { ...config, syncFrequency },
      testStatus: result.ok ? "valid" : "invalid",
      testMessage: result.ok
        ? result.warnings.join(" · ") || null
        : (result.error ?? "Test failed"),
    });

    if (result.ok) {
      await markConnection({
        id,
        status: "Connected",
        accountsLinked: 1,
        syncFrequency,
        lastSyncAt: null,
      });
    }

    return {
      ...result,
      saved: result.ok,
      credentialsWarning: missingColumns.length ? credentialsColumnMessage(missingColumns) : null,
    };
  } catch (err) {
    // The provider answered but the row could not be stored: say so plainly.
    return {
      ...result,
      saved: false,
      credentialsWarning: describeError(err, "Credentials could not be saved."),
    };
  }
}

export async function syncConnectorInternal(id: ConnectorId): Promise<ConnectorSyncSummary> {
  const definition = CONNECTORS[id];
  const config = await requireConfig(id);
  const syncFrequency = defaultFrequency(config.syncFrequency ?? definition.defaultFrequency);

  const { campaigns, countries } = await loadContext();
  const { from, to } = syncWindow();
  const context: SyncContext = {
    from,
    to,
    campaigns,
    countries,
    countryCodes: new Set(countries.map((country) => country.code)),
    defaultCountry: countries[0]?.code ?? null,
    warnings: [],
  };

  const result = await PROVIDERS[id].sync(config, context).catch((err: unknown) => {
    throw new Error(`${definition.name} sync failed: ${describeError(err, "unknown error")}`);
  });

  const lastSyncAt = new Date().toISOString();
  const warnings = [...result.warnings];

  await markConnection({
    id,
    status: "Connected",
    accountsLinked: result.accountsLinked,
    syncFrequency,
    lastSyncAt,
  });

  const missingColumns = await recordConnectorSync(definition.provider, lastSyncAt);
  if (missingColumns.length) warnings.push(credentialsColumnMessage(missingColumns));

  const rows = result.rows.filter((row) => row.count > 0);
  return {
    ok: true,
    provider: id,
    label: definition.name,
    totalRows: rows.reduce((sum, row) => sum + row.count, 0),
    rows: result.rows,
    accountsLinked: result.accountsLinked,
    lastSyncAt,
    warnings,
    notes: result.notes,
  };
}

export async function getConnectorStateInternal(id: ConnectorId): Promise<ConnectorState> {
  const definition = CONNECTORS[id];
  let row;
  try {
    row = await readCredentialRow(definition.provider);
  } catch (err) {
    return {
      configured: false,
      testStatus: null,
      testMessage: null,
      lastTestedAt: null,
      lastSyncAt: null,
      syncFrequency: defaultFrequency(definition.defaultFrequency),
      config: {},
      secretsSaved: {},
      missingColumns: [],
      error: describeError(err, "Could not read the saved credentials."),
    };
  }

  const saved = configFromRow(row);
  const config: ConnectorConfig = {};
  const secretsSaved: ConnectorState["secretsSaved"] = {};
  for (const field of definition.fields) {
    const value = saved[field.key];
    if (field.secret) {
      secretsSaved[field.key] = Boolean(value);
      continue;
    }
    if (typeof value === "string" && value) config[field.key] = value;
    else if (field.defaultValue) config[field.key] = field.defaultValue;
  }

  const missingColumns = await detectMissingCredentialColumns().catch(() => []);

  return {
    configured: Boolean(row),
    testStatus: row?.test_status ?? null,
    testMessage: row?.test_message ?? null,
    lastTestedAt: row?.last_tested_at ?? null,
    lastSyncAt: row?.last_sync_at ?? null,
    syncFrequency: defaultFrequency(row?.sync_frequency ?? definition.defaultFrequency),
    config,
    secretsSaved,
    missingColumns,
    error: null,
  };
}
