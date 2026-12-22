/**
 * Credential store for the API connectors.
 *
 * Every provider keeps its settings in one `api_credentials` row:
 *  - `access_token` holds the primary secret (token, API key or refresh token),
 *  - `ad_account_id` / `page_id` mirror the main account ids for quick reads,
 *  - `metadata` (JSONB) holds the full field set, including the secrets.
 *
 * Optional columns the live table does not have are dropped one at a time and
 * reported, so a missing `metadata` column degrades to a visible warning
 * instead of a failed save. Reading and writing use the service-role client;
 * no token ever reaches the browser.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { CONNECTORS, type ConnectorId } from "@/lib/connectors/registry";
import { isRecord } from "@/lib/connectors/http.server";
import type { ConnectorConfig } from "@/lib/connectors/types";

type Tables = Database["public"]["Tables"];
type CredentialRow = Tables["api_credentials"]["Row"];
type CredentialInsert = Tables["api_credentials"]["Insert"];

const EXPECTED_COLUMNS = [
  "id",
  "provider",
  "access_token",
  "ad_account_id",
  "page_id",
  "instagram_account_id",
  "sync_frequency",
  "test_status",
  "test_message",
  "last_tested_at",
  "last_sync_at",
  "metadata",
] as const;

const REQUIRED_COLUMNS = new Set([
  "id",
  "provider",
  "access_token",
  "sync_frequency",
  "test_status",
]);

function missingColumnFrom(message: string): string | null {
  const match =
    /Could not find the '([^']+)' column/i.exec(message) ??
    /column ["']?([a-z0-9_]+)["']? of relation/i.exec(message) ??
    /column [a-z0-9_]*api_credentials[.:]([a-z0-9_]+) does not exist/i.exec(message);
  return match?.[1] ?? null;
}

export function credentialsColumnMessage(missing: string[]): string {
  const list = [...new Set(missing)].join(", ");
  const plural = new Set(missing).size > 1;
  return `api_credentials is missing ${plural ? "columns" : "a column"}: ${list}. Add ${
    plural ? "them" : "it"
  } in Supabase (Table Editor or SQL Editor) and reload — connectors store their settings there.`;
}

function credentialTableError(message: string): Error {
  const column = missingColumnFrom(message);
  if (column) return new Error(credentialsColumnMessage([column]));
  if (
    /api_credentials/i.test(message) &&
    /(does not exist|schema cache|could not find)/i.test(message)
  ) {
    return new Error(
      "The api_credentials table is not available. Create it in Supabase (admin-only RLS) with provider, access_token, ad_account_id, sync_frequency, test_status and metadata columns.",
    );
  }
  return new Error(message);
}

/** The secret that identifies this provider, kept in `access_token`. */
function primarySecret(config: ConnectorConfig): string {
  return (
    config.accessToken?.trim() ||
    config.apiKey?.trim() ||
    config.refreshToken?.trim() ||
    config.developerToken?.trim() ||
    ""
  );
}

function mainAccountId(config: ConnectorConfig): string {
  return (
    config.customerId?.trim() ||
    config.propertyId?.trim() ||
    config.adAccountId?.trim() ||
    config.phoneNumberId?.trim() ||
    config.businessAccountId?.trim() ||
    ""
  );
}

function secondaryId(config: ConnectorConfig): string {
  return config.channelId?.trim() || config.handle?.trim() || config.profileId?.trim() || "";
}

export function cleanConnectorConfig(config: ConnectorConfig): ConnectorConfig {
  const clean: ConnectorConfig = {};
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === "string" && value.trim()) {
      clean[key as keyof ConnectorConfig] = value.trim() as never;
    }
  }
  return clean;
}

export async function readCredentialRow(provider: string): Promise<CredentialRow | null> {
  const { data, error } = await supabaseAdmin
    .from("api_credentials")
    .select("*")
    .eq("provider", provider)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw credentialTableError(error.message);
  return data ?? null;
}

/** Full saved configuration: JSONB metadata first, dedicated columns as backstop. */
export function configFromRow(row: CredentialRow | null): ConnectorConfig {
  if (!row) return {};
  const config: ConnectorConfig = {};
  if (row.access_token) config.accessToken = row.access_token;
  if (row.ad_account_id) config.adAccountId = row.ad_account_id;
  if (row.page_id) config.channelId = row.page_id;
  if (row.instagram_account_id) config.profileId = row.instagram_account_id;
  if (
    row.sync_frequency === "Daily" ||
    row.sync_frequency === "Hourly" ||
    row.sync_frequency === "Manual"
  ) {
    config.syncFrequency = row.sync_frequency;
  }

  const metadata: unknown = row.metadata;
  if (isRecord(metadata)) {
    const saved = cleanConnectorConfig(metadata as ConnectorConfig);
    return { ...config, ...saved };
  }
  return config;
}

async function writeCredential(payload: CredentialInsert, id: number | null): Promise<string[]> {
  const write = async (value: Record<string, unknown>) =>
    id === null
      ? await supabaseAdmin.from("api_credentials").insert(value as CredentialInsert)
      : await supabaseAdmin
          .from("api_credentials")
          .update(value as CredentialInsert)
          .eq("id", id);

  const current: Record<string, unknown> = { ...payload };
  const missing: string[] = [];

  for (let attempt = 0; attempt < EXPECTED_COLUMNS.length + 1; attempt += 1) {
    const result = await write(current);
    if (!result.error) return [...new Set(missing)];

    const column = missingColumnFrom(result.error.message);
    if (!column) throw credentialTableError(result.error.message);
    if (REQUIRED_COLUMNS.has(column) || !(column in current)) {
      throw new Error(credentialsColumnMessage([...new Set([...missing, column])]));
    }

    missing.push(column);
    delete current[column];
  }

  throw new Error(credentialsColumnMessage([...new Set(missing)]));
}

export interface SaveCredentialsInput {
  id: ConnectorId;
  config: ConnectorConfig;
  testStatus: string;
  testMessage: string | null;
  lastSyncAt?: string | null;
}

/**
 * Merge `config` into the saved row and stamp the test result. Empty values are
 * ignored, so leaving a masked field blank keeps the saved secret.
 */
export async function saveConnectorCredentials(
  input: SaveCredentialsInput,
): Promise<{ missingColumns: string[]; row: CredentialRow | null }> {
  const definition = CONNECTORS[input.id];
  const existing = await readCredentialRow(definition.provider);
  const merged: ConnectorConfig = {
    ...configFromRow(existing),
    ...cleanConnectorConfig(input.config),
  };
  if (input.config.syncFrequency) merged.syncFrequency = input.config.syncFrequency;

  const secret = primarySecret(merged);
  if (!secret) throw new Error("A token, API key or refresh token is required before saving.");

  const payload: CredentialInsert = {
    provider: definition.provider,
    access_token: secret,
    ad_account_id: mainAccountId(merged) || existing?.ad_account_id || null,
    page_id: secondaryId(merged) || existing?.page_id || null,
    sync_frequency: merged.syncFrequency ?? definition.defaultFrequency,
    test_status: input.testStatus,
    test_message: input.testMessage,
    last_tested_at: new Date().toISOString(),
  };
  if (input.lastSyncAt !== undefined) payload.last_sync_at = input.lastSyncAt;
  payload.metadata = merged as Json;

  const missingColumns = await writeCredential(payload, existing?.id ?? null);
  return { missingColumns, row: await readCredentialRow(definition.provider) };
}

/** Stamp the sync time after a successful run. */
export async function recordConnectorSync(provider: string, lastSyncAt: string): Promise<string[]> {
  const existing = await readCredentialRow(provider);
  if (!existing) return [];
  const missing: string[] = [];
  const patch: Record<string, unknown> = { last_sync_at: lastSyncAt };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { error } = await supabaseAdmin
      .from("api_credentials")
      .update(patch as CredentialInsert)
      .eq("id", existing.id);
    if (!error) return missing;
    const column = missingColumnFrom(error.message);
    if (!column) return missing;
    missing.push(column);
    delete patch[column];
  }
  return missing;
}

/** Which expected columns the live table does not have. */
export async function detectMissingCredentialColumns(): Promise<string[]> {
  let columns: string[] = [...EXPECTED_COLUMNS];
  const missing: string[] = [];

  for (let attempt = 0; attempt < EXPECTED_COLUMNS.length + 1; attempt += 1) {
    if (!columns.length) return missing;
    const { error } = await supabaseAdmin
      .from("api_credentials")
      .select(columns.join(","))
      .limit(1);
    if (!error) return missing;
    if (!/(does not exist|schema cache|could not find)/i.test(error.message)) return missing;
    const column = missingColumnFrom(error.message);
    if (!column || !columns.includes(column)) return missing;
    missing.push(column);
    columns = columns.filter((name) => name !== column);
  }
  return missing;
}
