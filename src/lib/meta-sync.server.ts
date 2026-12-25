/**
 * Meta (Facebook Pages, Instagram Business, Meta Ads, Instant Forms) Graph API
 * connector and ingestion engine.
 *
 * Server-only: it reads the saved token from `api_credentials` with the service
 * role and writes the module tables with the same client, so an administrator's
 * browser never sees the access token. Every write is idempotent: a re-sync for
 * the same window replaces its own rows instead of duplicating them.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";

type Tables = Database["public"]["Tables"];
type CredentialRow = Tables["api_credentials"]["Row"];
type CredentialInsert = Tables["api_credentials"]["Insert"];
type CampaignRow = Tables["campaigns"]["Row"];
type CountryRow = Tables["countries"]["Row"];

export const META_PROVIDER = "meta";
const GRAPH_VERSION = "v21.0";
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
/** Daily window pulled by a sync, in days (inclusive). */
const WINDOW_DAYS = 30;
const POST_LIMIT = 12;

/* ------------------------------------------------------------------ errors */

export class MetaGraphError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "MetaGraphError";
    this.code = code;
  }
}

/** Add the missing-permission hint when Meta reports a permission failure. */
function describeMetaError(err: unknown, needed?: string): string {
  const base = err instanceof Error ? err.message : "Unknown Meta API error";
  const permissionFailure =
    /permission|privilege|does not have permission|not available for this (object|page)|\(#(10|200|294)\)/i.test(
      base,
    );
  if (needed && permissionFailure) {
    return `${base} — the token is missing the "${needed}" permission.`;
  }
  return base;
}

interface GraphErrorPayload {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
  };
}

async function graphGet<T>(
  path: string,
  params: Record<string, string | number | undefined>,
  token: string,
): Promise<T> {
  const url = new URL(`${GRAPH_BASE}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  url.searchParams.set("access_token", token);

  let response: Response;
  try {
    response = await fetch(url.toString(), { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new MetaGraphError(
      `Could not reach the Meta Graph API (${err instanceof Error ? err.message : "network error"}).`,
    );
  }

  const body = (await response.json().catch(() => ({}))) as T & GraphErrorPayload;
  const apiError = body.error;
  if (!response.ok || apiError) {
    throw new MetaGraphError(
      apiError?.error_user_msg ??
        apiError?.message ??
        `Meta API request failed with HTTP ${response.status}.`,
      apiError?.code,
    );
  }
  return body;
}

/* ------------------------------------------------------------- credentials */

export interface MetaCredential {
  id: number;
  accessToken: string;
  adAccountId: string;
  pageId: string | null;
  instagramAccountId: string | null;
  syncFrequency: string;
}

/** Columns the connector reads and writes on api_credentials. */
const EXPECTED_CREDENTIAL_COLUMNS = [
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
] as const;

/** Without these the connector cannot store or report a Meta connection at all. */
const REQUIRED_CREDENTIAL_COLUMNS = new Set([
  "id",
  "provider",
  "access_token",
  "ad_account_id",
  "sync_frequency",
  "test_status",
]);

/** Name of the column Postgres/PostgREST says is missing, if that is the error. */
function missingColumnFrom(message: string): string | null {
  const match =
    /Could not find the '([^']+)' column/i.exec(message) ??
    /column ["']?([a-z0-9_]+)["']? of relation/i.exec(message) ??
    /column [a-z0-9_]*api_credentials[.:]([a-z0-9_]+) does not exist/i.exec(message);
  return match?.[1] ?? null;
}

function credentialsColumnMessage(missing: string[]): string {
  const list = [...new Set(missing)].join(", ");
  const plural = missing.length > 1;
  return `The api_credentials table is missing ${plural ? "columns" : "a column"}: ${list}. Add ${
    plural ? "them" : "it"
  } in Supabase (Table Editor or SQL Editor) and reload — the connector stores and reports Meta settings in ${
    plural ? "them" : "it"
  }.`;
}

function credentialTableError(message: string): Error {
  const column = missingColumnFrom(message);
  if (column) return new Error(credentialsColumnMessage([column]));
  if (
    /api_credentials/i.test(message) &&
    /(does not exist|schema cache|could not find)/i.test(message)
  ) {
    return new Error(
      "The api_credentials table is not available. Create it in Supabase (admin-only RLS) with the columns provider, access_token, ad_account_id, page_id, instagram_account_id, sync_frequency, test_status, test_message and reload.",
    );
  }
  return new Error(message);
}

export async function readMetaCredential(): Promise<CredentialRow | null> {
  const { data, error } = await supabaseAdmin
    .from("api_credentials")
    .select("*")
    .eq("provider", META_PROVIDER)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw credentialTableError(error.message);
  return data ?? null;
}

/**
 * Probe which of the expected columns are absent. PostgREST names one missing
 * column per response, so the list is built by asking again without it.
 */
async function detectMissingCredentialColumns(): Promise<string[]> {
  const columns: string[] = [...EXPECTED_CREDENTIAL_COLUMNS];
  const missing: string[] = [];

  for (let attempt = 0; attempt < EXPECTED_CREDENTIAL_COLUMNS.length + 1; attempt += 1) {
    if (!columns.length) return missing;
    const { error } = await supabaseAdmin
      .from("api_credentials")
      .select(columns.join(","))
      .limit(1);
    if (!error) return missing;
    if (!/(does not exist|schema cache|could not find)/i.test(error.message)) return missing;

    const column = missingColumnFrom(error.message);
    if (!column) return missing;
    missing.push(column);

    const index = columns.indexOf(column);
    if (index === -1) return missing;
    columns.splice(index, 1);
  }

  return missing;
}

/** Meta Page and Instagram object IDs are numeric only. */
const META_OBJECT_ID = /^\d{5,30}$/;

/** Return the trimmed numeric ID, or null when the value is not a safe ID. */
export function validMetaObjectId(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return META_OBJECT_ID.test(trimmed) ? trimmed : null;
}

/** `act_123` from `123`, `act_123`, ` act_123 ` … Empty when not numeric. */
export function normaliseAdAccountId(value: string): string {
  const digits = value.trim().replace(/^act_/i, "");
  if (!META_OBJECT_ID.test(digits.replace(/\D/g, "")) || /\D/.test(digits)) return "";
  return `act_${digits}`;
}

function activeCredential(row: CredentialRow | null): MetaCredential | null {
  const accessToken = row?.access_token?.trim();
  if (!row || !accessToken) return null;
  return {
    id: row.id,
    accessToken,
    // Saved IDs are validated again on every read: a credential row edited by
    // hand cannot point the Graph API calls at an unexpected object path.
    adAccountId: normaliseAdAccountId(row.ad_account_id ?? ""),
    pageId: validMetaObjectId(row.page_id),
    instagramAccountId: validMetaObjectId(row.instagram_account_id),
    syncFrequency: row.sync_frequency?.trim() || "Daily",
  };
}

export interface SaveCredentialInput {
  accessToken: string | null;
  adAccountId: string;
  pageId: string | null;
  instagramAccountId: string | null;
  syncFrequency: string;
  testStatus: string;
  testMessage: string | null;
  lastTestedAt: string | null;
  lastSyncAt?: string | null | undefined;
}

/**
 * Write the credential row, dropping only optional columns the table does not
 * have and returning their names so the UI can report exactly what is missing.
 * A missing required column is an explicit error, never a silent partial save.
 */
async function writeCredentialRow(payload: CredentialInsert, id: number | null): Promise<string[]> {
  const write = async (value: Record<string, unknown>) =>
    id === null
      ? await supabaseAdmin.from("api_credentials").insert(value as CredentialInsert)
      : await supabaseAdmin
          .from("api_credentials")
          .update(value as CredentialInsert)
          .eq("id", id);

  const current: Record<string, unknown> = { ...payload };
  const missing: string[] = [];

  for (let attempt = 0; attempt < EXPECTED_CREDENTIAL_COLUMNS.length + 1; attempt += 1) {
    const result = await write(current);
    if (!result.error) return [...new Set(missing)];

    const column = missingColumnFrom(result.error.message);
    if (!column) throw credentialTableError(result.error.message);

    if (REQUIRED_CREDENTIAL_COLUMNS.has(column) || !(column in current)) {
      throw new Error(credentialsColumnMessage([...new Set([...missing, column])]));
    }

    // Optional column the table does not have: keep saving the rest and report it.
    missing.push(column);
    delete current[column];
  }

  throw new Error(credentialsColumnMessage([...new Set(missing)]));
}

async function saveCredential(input: SaveCredentialInput): Promise<string[]> {
  const existing = await readMetaCredential();
  const token = input.accessToken ?? existing?.access_token ?? "";
  if (!token) throw new Error("An access token is required before saving Meta credentials.");

  const payload: CredentialInsert = {
    provider: META_PROVIDER,
    access_token: token,
    ad_account_id: input.adAccountId || existing?.ad_account_id || null,
    page_id: input.pageId ?? existing?.page_id ?? null,
    instagram_account_id: input.instagramAccountId ?? existing?.instagram_account_id ?? null,
    sync_frequency: input.syncFrequency,
    test_status: input.testStatus,
    test_message: input.testMessage,
    last_tested_at: input.lastTestedAt,
  };
  if (input.lastSyncAt !== undefined) payload.last_sync_at = input.lastSyncAt;

  return writeCredentialRow(payload, existing?.id ?? null);
}

/* --------------------------------------------------------------- discovery */

interface PageNode {
  id: string;
  name?: string;
  username?: string;
  followers_count?: number;
  access_token?: string;
  instagram_business_account?: { id: string; username?: string; followers_count?: number };
}

export interface DiscoveredPage {
  id: string;
  name: string;
  username: string | null;
  followers: number;
  pageToken: string | null;
  instagram: { id: string; username: string | null; followers: number } | null;
}

export interface PermissionCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface MetaDiscovery {
  userName: string;
  pages: DiscoveredPage[];
  instagram: { id: string; username: string | null; followers: number }[];
  adAccount: { id: string; name: string } | null;
  permissions: PermissionCheck[];
  warnings: string[];
}

function toDiscoveredPage(node: PageNode): DiscoveredPage {
  const ig = node.instagram_business_account;
  return {
    id: node.id,
    name: node.name?.trim() || node.username || node.id,
    username: node.username ?? null,
    followers: Number(node.followers_count ?? ig?.followers_count ?? 0),
    pageToken: node.access_token ?? null,
    instagram: ig
      ? {
          id: ig.id,
          username: ig.username ?? null,
          followers: Number(ig.followers_count ?? 0),
        }
      : null,
  };
}

const PAGE_FIELDS =
  "id,name,username,followers_count,access_token,instagram_business_account{id,username,followers_count}";

async function loadPages(
  token: string,
): Promise<{ pages: DiscoveredPage[]; warning: string | null }> {
  try {
    const res = await graphGet<{ data?: PageNode[] }>(
      "/me/accounts",
      { fields: PAGE_FIELDS, limit: 50 },
      token,
    );
    const pages = (res.data ?? []).map(toDiscoveredPage);
    return {
      pages,
      warning: pages.length
        ? null
        : "The token returned no Facebook Pages. Check that pages_show_list is granted and the system user has the Page assigned.",
    };
  } catch (err) {
    return { pages: [], warning: describeMetaError(err, "pages_show_list") };
  }
}

interface AdAccountNode {
  id: string;
  name?: string;
  account_id?: string;
  account_status?: number;
}

export interface DiscoveredAdAccount {
  id: string;
  name: string;
}

/** Discover every ad account the connected token can access. */
async function loadAdAccounts(
  token: string,
): Promise<{ accounts: DiscoveredAdAccount[]; warning: string | null }> {
  try {
    const res = await graphGet<{ data?: AdAccountNode[] }>(
      "/me/adaccounts",
      { fields: "id,name,account_id,account_status", limit: 100 },
      token,
    );
    const accounts: DiscoveredAdAccount[] = [];
    for (const node of res.data ?? []) {
      const id = normaliseAdAccountId(node.id ?? "");
      if (!id) continue;
      accounts.push({ id, name: node.name ?? node.account_id ?? id });
    }
    return { accounts, warning: null };
  } catch (err) {
    return { accounts: [], warning: describeMetaError(err, "ads_read") };
  }
}

/**
 * Pure ownership check: every configured Meta object ID must be one the
 * connected token actually discovered. Client-supplied IDs are never fetched
 * directly.
 */
export function validateMetaOwnership(
  input: {
    pageId?: string | null;
    instagramAccountId?: string | null;
    adAccountId?: string | null;
  },
  discovered: {
    pages: { id: string; instagram?: { id: string } | null }[];
    adAccounts?: { id: string }[];
    instagram?: { id: string }[];
  },
): { ok: true } | { ok: false; error: string } {
  const pageId = validMetaObjectId(input.pageId);
  if (input.pageId && !pageId) {
    return { ok: false, error: "Facebook Page ID must be a numeric Meta Page ID." };
  }
  if (pageId && !discovered.pages.some((page) => page.id === pageId)) {
    return {
      ok: false,
      error: `Facebook Page ID ${pageId} is not associated with the connected Meta token.`,
    };
  }

  const instagramId = validMetaObjectId(input.instagramAccountId);
  if (input.instagramAccountId && !instagramId) {
    return { ok: false, error: "Instagram Account ID must be a numeric Meta ID." };
  }
  if (instagramId) {
    const linked = discovered.pages.some((page) => page.instagram?.id === instagramId);
    const listed = (discovered.instagram ?? []).some((ig) => ig.id === instagramId);
    if (!linked && !listed) {
      return {
        ok: false,
        error: `Instagram Account ID ${instagramId} is not associated with a discovered Facebook Page for this token.`,
      };
    }
  }

  if (input.adAccountId) {
    const adAccountId = normaliseAdAccountId(input.adAccountId);
    if (!adAccountId) {
      return { ok: false, error: "Meta Ad Account ID must look like act_1234567890." };
    }
    const accounts = discovered.adAccounts ?? [];
    if (!accounts.some((account) => account.id === adAccountId)) {
      return {
        ok: false,
        error: `Meta Ad Account ID ${adAccountId} is not associated with the connected Meta token.`,
      };
    }
  }

  return { ok: true };
}

async function probePermission(
  needed: string,
  run: () => Promise<unknown>,
): Promise<{ ok: boolean; detail: string }> {
  try {
    await run();
    return { ok: true, detail: "Access confirmed" };
  } catch (err) {
    return { ok: false, detail: describeMetaError(err, needed) };
  }
}

/* -------------------------------------------------------------- insights */

interface InsightSeries {
  date: string;
  value: number;
}

function numericValue(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object") {
    const first = Object.values(value as Record<string, unknown>).find(
      (item) => typeof item === "number" && Number.isFinite(item),
    );
    if (typeof first === "number") return first;
  }
  return 0;
}

interface InsightNode {
  name?: string;
  values?: { value?: unknown; end_time?: string }[];
  total_value?: { value?: unknown };
}

async function insightsSeries(
  id: string,
  token: string,
  metric: string,
  from: string,
  to: string,
): Promise<InsightSeries[]> {
  const res = await graphGet<{ data?: InsightNode[] }>(
    `/${id}/insights`,
    { metric, period: "day", since: from, until: to },
    token,
  );
  const points: InsightSeries[] = [];
  for (const node of res.data ?? []) {
    for (const sample of node.values ?? []) {
      const date = sample.end_time?.slice(0, 10);
      if (date) points.push({ date, value: numericValue(sample.value) });
    }
    if (!node.values?.length && node.total_value) {
      points.push({ date: to, value: numericValue(node.total_value.value) });
    }
  }
  return points;
}

async function safeSeries(
  id: string,
  token: string,
  metric: string,
  from: string,
  to: string,
): Promise<InsightSeries[]> {
  try {
    return await insightsSeries(id, token, metric, from, to);
  } catch {
    return [];
  }
}

/** One call per object for several metrics, totalled over the window. */
async function insightTotals(
  id: string,
  token: string,
  metrics: string[],
  from: string,
  to: string,
): Promise<Record<string, number>> {
  try {
    const res = await graphGet<{ data?: InsightNode[] }>(
      `/${id}/insights`,
      { metric: metrics.join(","), period: "day", since: from, until: to },
      token,
    );
    const totals: Record<string, number> = {};
    for (const node of res.data ?? []) {
      if (!node.name) continue;
      const samples = node.values ?? [];
      totals[node.name] = samples.length
        ? samples.reduce((sum, sample) => sum + numericValue(sample.value), 0)
        : numericValue(node.total_value?.value);
    }
    return totals;
  } catch {
    return {};
  }
}

/* -------------------------------------------------------------- date math */

const ISO_DAY = (date: Date) => date.toISOString().slice(0, 10);

function syncWindow(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - WINDOW_DAYS * 86_400_000);
  return { from: ISO_DAY(from), to: ISO_DAY(to) };
}

/* ------------------------------------------------------------ daily rows */

interface DayRow {
  date: string;
  followers: number;
  new_followers: number;
  impressions: number;
  reach: number;
  engagements: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  video_views: number;
  story_views: number;
}

const emptyDay = (date: string): DayRow => ({
  date,
  followers: 0,
  new_followers: 0,
  impressions: 0,
  reach: 0,
  engagements: 0,
  likes: 0,
  comments: 0,
  shares: 0,
  saves: 0,
  clicks: 0,
  video_views: 0,
  story_views: 0,
});

function bucket(days: Map<string, DayRow>, date: string): DayRow {
  const existing = days.get(date);
  if (existing) return existing;
  const created = emptyDay(date);
  days.set(date, created);
  return created;
}

async function replaceAccountDaily(accountId: number, from: string, to: string, rows: DayRow[]) {
  if (!rows.length) return 0;
  const { error: deleteError } = await supabaseAdmin
    .from("social_account_daily")
    .delete()
    .eq("account_id", accountId)
    .eq("data_source", "api")
    .gte("date", from)
    .lte("date", to);
  if (deleteError) throw new Error(`social_account_daily: ${deleteError.message}`);

  const { error } = await supabaseAdmin
    .from("social_account_daily")
    .insert(rows.map((row) => ({ account_id: accountId, data_source: "api", ...row })));
  if (error) throw new Error(`social_account_daily: ${error.message}`);
  return rows.length;
}

async function upsertSocialAccount(input: {
  platform: "facebook" | "instagram";
  name: string;
  handle: string;
  followers: number;
  countryCode: string | null;
}): Promise<number> {
  const { data: existing, error } = await supabaseAdmin
    .from("social_accounts")
    .select("id")
    .eq("platform", input.platform)
    .eq("handle", input.handle)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`social_accounts: ${error.message}`);

  if (existing) {
    const { error: updateError } = await supabaseAdmin
      .from("social_accounts")
      .update({
        name: input.name,
        followers: input.followers,
        ...(input.countryCode ? { country_code: input.countryCode } : {}),
      })
      .eq("id", existing.id);
    if (updateError) throw new Error(`social_accounts: ${updateError.message}`);
    return existing.id;
  }

  const { data: inserted, error: insertError } = await supabaseAdmin
    .from("social_accounts")
    .insert({
      platform: input.platform,
      name: input.name,
      handle: input.handle,
      followers: input.followers,
      country_code: input.countryCode,
    })
    .select("id")
    .single();
  if (insertError || !inserted) {
    throw new Error(`social_accounts: ${insertError?.message ?? "insert failed"}`);
  }
  return inserted.id;
}

/* ---------------------------------------------------------------- posts */

interface PostRecord {
  publishedAt: string;
  content: string;
  format: string;
  impressions: number;
  reach: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  videoViews: number;
}

const minuteKey = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? Math.round(time / 60_000) : 0;
};

async function writePosts(
  accountId: number,
  platform: "facebook" | "instagram",
  countryCode: string | null,
  posts: PostRecord[],
): Promise<number> {
  if (!posts.length) return 0;

  const { data: existing, error } = await supabaseAdmin
    .from("social_posts")
    .select("id, published_at")
    .eq("account_id", accountId)
    .order("published_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(`social_posts: ${error.message}`);

  const byMinute = new Map<number, number>();
  for (const row of existing ?? []) byMinute.set(minuteKey(row.published_at), row.id);

  let written = 0;
  for (const post of posts) {
    const payload = {
      account_id: accountId,
      platform,
      country_code: countryCode,
      published_at: post.publishedAt,
      content: post.content,
      format: post.format,
      status: "Published",
      impressions: post.impressions,
      reach: post.reach,
      engagements: post.likes + post.comments + post.shares + post.saves,
      likes: post.likes,
      comments: post.comments,
      shares: post.shares,
      saves: post.saves,
      clicks: post.clicks,
      video_views: post.videoViews,
    };

    const existingId = byMinute.get(minuteKey(post.publishedAt));
    if (existingId) {
      const { error: updateError } = await supabaseAdmin
        .from("social_posts")
        .update(payload)
        .eq("id", existingId);
      if (updateError) throw new Error(`social_posts: ${updateError.message}`);
    } else {
      const { data: inserted, error: insertError } = await supabaseAdmin
        .from("social_posts")
        .insert(payload)
        .select("id")
        .single();
      if (insertError || !inserted) {
        throw new Error(`social_posts: ${insertError?.message ?? "insert failed"}`);
      }
      byMinute.set(minuteKey(post.publishedAt), inserted.id);
    }
    written += 1;
  }
  return written;
}

/* ------------------------------------------------------ organic ingestion */

interface FacebookPostNode {
  id: string;
  message?: string;
  created_time: string;
  shares?: { count?: number };
  likes?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
}

interface InstagramMediaNode {
  id: string;
  caption?: string;
  media_type?: string;
  timestamp: string;
  like_count?: number;
  comments_count?: number;
}

function instagramFormat(mediaType: string | undefined): string {
  switch ((mediaType ?? "").toUpperCase()) {
    case "VIDEO":
      return "Video";
    case "CAROUSEL_ALBUM":
      return "Carousel";
    case "REELS":
      return "Reel";
    default:
      return "Image";
  }
}

async function syncFacebookPage(
  page: DiscoveredPage,
  fallbackToken: string,
  from: string,
  to: string,
  countryCode: string | null,
  warnings: string[],
): Promise<{ daily: number; posts: number }> {
  const token = page.pageToken ?? fallbackToken;

  let followers = page.followers;
  try {
    const node = await graphGet<{ followers_count?: number }>(
      `/${page.id}`,
      { fields: "followers_count" },
      token,
    );
    followers = Number(node.followers_count ?? followers);
  } catch {
    warnings.push(
      `Facebook followers for ${page.name} could not be read; using the last known count.`,
    );
  }

  const accountId = await upsertSocialAccount({
    platform: "facebook",
    name: page.name,
    handle: page.username ?? page.name,
    followers,
    countryCode,
  });

  const [impressions, reach, engagement, fans] = await Promise.all([
    safeSeries(page.id, token, "page_impressions", from, to),
    safeSeries(page.id, token, "page_impressions_unique", from, to),
    safeSeries(page.id, token, "page_post_engagements", from, to),
    safeSeries(page.id, token, "page_fans", from, to),
  ]);

  if (!impressions.length && !reach.length) {
    warnings.push(
      `No Facebook Page insights for ${page.name}. The token needs pages_read_engagement on this Page.`,
    );
  }

  const days = new Map<string, DayRow>();
  for (const point of impressions) bucket(days, point.date).impressions += point.value;
  for (const point of reach) bucket(days, point.date).reach += point.value;
  for (const point of engagement) bucket(days, point.date).engagements += point.value;

  const fanPoints = fans.slice().sort((a, b) => a.date.localeCompare(b.date));
  for (let index = 0; index < fanPoints.length; index += 1) {
    const point = fanPoints[index];
    if (!point) continue;
    const previous = fanPoints[index - 1];
    const row = bucket(days, point.date);
    row.followers = point.value;
    row.new_followers = previous ? Math.max(0, point.value - previous.value) : 0;
  }

  const feed = await graphGet<{ data?: FacebookPostNode[] }>(
    `/${page.id}/feed`,
    {
      fields: "id,message,created_time,shares,likes.summary(true),comments.summary(true)",
      limit: POST_LIMIT,
    },
    token,
  ).catch(() => ({ data: [] as FacebookPostNode[] }));

  const feedPosts = (feed.data ?? []).filter((node) =>
    Number.isFinite(Date.parse(node.created_time)),
  );
  const feedTotals = await Promise.all(
    feedPosts.map((node) =>
      insightTotals(node.id, token, ["post_impressions", "post_impressions_unique"], from, to),
    ),
  );

  const posts: PostRecord[] = [];
  for (const [index, node] of feedPosts.entries()) {
    const totals = feedTotals[index] ?? {};
    const likes = Number(node.likes?.summary?.total_count ?? 0);
    const comments = Number(node.comments?.summary?.total_count ?? 0);
    const shares = Number(node.shares?.count ?? 0);
    const publishedAt = new Date(node.created_time).toISOString();
    const post: PostRecord = {
      publishedAt,
      content: node.message?.trim() || "(no caption)",
      format: "Post",
      impressions: totals["post_impressions"] ?? 0,
      reach: totals["post_impressions_unique"] ?? 0,
      likes,
      comments,
      shares,
      saves: 0,
      clicks: 0,
      videoViews: 0,
    };
    posts.push(post);
    const day = bucket(days, publishedAt.slice(0, 10));
    day.likes += likes;
    day.comments += comments;
    day.shares += shares;
    day.engagements += likes + comments + shares;
  }

  for (const row of days.values()) {
    if (!row.followers) row.followers = followers;
  }

  const daily = await replaceAccountDaily(
    accountId,
    from,
    to,
    [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  );
  const postsWritten = await writePosts(accountId, "facebook", countryCode, posts);
  return { daily, posts: postsWritten };
}

async function syncInstagramAccount(
  instagram: { id: string; username: string | null; followers: number },
  pageToken: string,
  from: string,
  to: string,
  countryCode: string | null,
  warnings: string[],
): Promise<{ daily: number; posts: number }> {
  // Instagram Business insights only work with the token of the Page the
  // account is connected to, never another Page's token.
  const token = pageToken;

  let followers = instagram.followers;
  let username = instagram.username;
  try {
    const node = await graphGet<{ username?: string; followers_count?: number }>(
      `/${instagram.id}`,
      { fields: "username,followers_count" },
      token,
    );
    followers = Number(node.followers_count ?? followers);
    username = node.username ?? username;
  } catch (err) {
    warnings.push(
      `Instagram profile ${instagram.id}: ${describeMetaError(err, "instagram_basic")}`,
    );
  }

  const handle = username ? `@${username}` : instagram.id;
  const accountId = await upsertSocialAccount({
    platform: "instagram",
    name: username ? `Instagram @${username}` : `Instagram ${instagram.id}`,
    handle,
    followers,
    countryCode,
  });

  const [reach, followerGain, impressions] = await Promise.all([
    safeSeries(instagram.id, token, "reach", from, to),
    safeSeries(instagram.id, token, "follower_count", from, to),
    safeSeries(instagram.id, token, "impressions", from, to),
  ]);

  if (!reach.length && !followerGain.length) {
    warnings.push(
      `No Instagram insights for ${handle}. The token needs instagram_manage_insights on a Business or Creator account.`,
    );
  }

  const days = new Map<string, DayRow>();
  for (const point of reach) bucket(days, point.date).reach += point.value;
  for (const point of impressions) bucket(days, point.date).impressions += point.value;
  for (const point of followerGain) {
    bucket(days, point.date).new_followers += Math.max(0, point.value);
  }

  const media = await graphGet<{ data?: InstagramMediaNode[] }>(
    `/${instagram.id}/media`,
    {
      fields: "id,caption,media_type,timestamp,like_count,comments_count",
      limit: POST_LIMIT,
    },
    token,
  ).catch(() => ({ data: [] as InstagramMediaNode[] }));

  const mediaNodes = (media.data ?? []).filter((node) =>
    Number.isFinite(Date.parse(node.timestamp)),
  );
  const mediaTotals = await Promise.all(
    mediaNodes.map((node) =>
      insightTotals(node.id, token, ["impressions", "reach", "saved", "shares"], from, to),
    ),
  );

  const posts: PostRecord[] = [];
  for (const [index, node] of mediaNodes.entries()) {
    const totals = mediaTotals[index] ?? {};
    const likes = Number(node.like_count ?? 0);
    const comments = Number(node.comments_count ?? 0);
    const shares = totals["shares"] ?? 0;
    const saves = totals["saved"] ?? totals["saves"] ?? 0;
    const publishedAt = new Date(node.timestamp).toISOString();
    const post: PostRecord = {
      publishedAt,
      content: node.caption?.trim() || "(no caption)",
      format: instagramFormat(node.media_type),
      impressions: totals["impressions"] ?? 0,
      reach: totals["reach"] ?? 0,
      likes,
      comments,
      shares,
      saves,
      clicks: 0,
      videoViews: 0,
    };
    posts.push(post);
    const day = bucket(days, publishedAt.slice(0, 10));
    day.likes += likes;
    day.comments += comments;
    day.shares += shares;
    day.saves += saves;
    day.impressions += post.impressions;
    day.reach += post.reach;
    day.engagements += likes + comments + shares + saves;
  }

  for (const row of days.values()) if (!row.followers) row.followers = followers;

  const daily = await replaceAccountDaily(
    accountId,
    from,
    to,
    [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  );
  const postsWritten = await writePosts(accountId, "instagram", countryCode, posts);
  return { daily, posts: postsWritten };
}

/* ---------------------------------------------------------- ads ingestion */

interface AdInsightRow {
  campaign_id?: string;
  campaign_name?: string;
  date_start?: string;
  spend?: string;
  impressions?: string;
  clicks?: string;
  actions?: { action_type?: string; value?: string }[];
}

const LEAD_ACTIONS = new Set([
  "lead",
  "onsite_conversion.lead_grouped",
  "offsite_conversion.fb_pixel_lead",
]);

const normaliseName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

function resolveCampaign(
  remoteId: string,
  remoteName: string,
  campaigns: CampaignRow[],
  { fallback = true }: { fallback?: boolean } = {},
): CampaignRow | undefined {
  const code = remoteId.toLowerCase();
  const name = normaliseName(remoteName);
  const byCode = code ? campaigns.find((c) => c.code.toLowerCase() === code) : undefined;
  if (byCode) return byCode;
  const byName = name ? campaigns.find((c) => normaliseName(c.name) === name) : undefined;
  if (byName) return byName;
  if (!fallback) return undefined;
  const metaCampaign = campaigns.find((c) => c.platforms.includes("meta_ads"));
  return metaCampaign ?? campaigns[0];
}

/** A market the countries table accepts, else the default market. */
function pickCountry(
  campaign: CampaignRow | undefined,
  countryCodes: Set<string>,
  defaultCountry: string | null,
): string | null {
  return campaign?.countries.find((code) => countryCodes.has(code)) ?? defaultCountry;
}

async function syncAds(
  credential: MetaCredential,
  campaigns: CampaignRow[],
  countryCodes: Set<string>,
  defaultCountry: string | null,
  from: string,
  to: string,
  warnings: string[],
): Promise<number> {
  if (!credential.adAccountId) {
    warnings.push("No Meta Ad Account ID saved, so Meta Ads performance was skipped.");
    return 0;
  }
  if (!campaigns.length) {
    warnings.push("No campaigns exist yet, so Meta Ads spend could not be mapped to a campaign.");
    return 0;
  }

  const res = await graphGet<{ data?: AdInsightRow[] }>(
    `/${credential.adAccountId}/insights`,
    {
      level: "campaign",
      // The same window that is deleted before inserting, so a re-sync replaces
      // exactly the rows it fetched.
      time_range: JSON.stringify({ since: from, until: to }),
      time_increment: 1,
      fields: "campaign_id,campaign_name,spend,impressions,clicks,actions",
      limit: 500,
    },
    credential.accessToken,
  ).catch((err: unknown) => {
    warnings.push(`Meta Ads insights: ${describeMetaError(err, "ads_read")}`);
    return { data: [] as AdInsightRow[] };
  });

  type Bucket = {
    campaignId: number;
    countryCode: string;
    date: string;
    spend: number;
    impressions: number;
    clicks: number;
    leads: number;
  };

  const totals = new Map<string, Bucket>();
  let skippedForNoMarket = 0;
  for (const row of res.data ?? []) {
    const date = row.date_start;
    if (!date) continue;
    const campaign = resolveCampaign(row.campaign_id ?? "", row.campaign_name ?? "", campaigns);
    if (!campaign) continue;
    const country = pickCountry(campaign, countryCodes, defaultCountry);
    if (!country) {
      skippedForNoMarket += 1;
      continue;
    }

    let leads = 0;
    for (const action of row.actions ?? []) {
      if (action.action_type && LEAD_ACTIONS.has(action.action_type)) {
        leads += Number(action.value ?? 0);
      }
    }

    const key = `${campaign.id}|${date}|${country}`;
    const current =
      totals.get(key) ??
      ({
        campaignId: campaign.id,
        countryCode: country,
        date,
        spend: 0,
        impressions: 0,
        clicks: 0,
        leads: 0,
      } satisfies Bucket);
    current.spend += Number(row.spend ?? 0);
    current.impressions += Number(row.impressions ?? 0);
    current.clicks += Number(row.clicks ?? 0);
    current.leads += leads;
    totals.set(key, current);
  }

  if (skippedForNoMarket > 0) {
    warnings.push(
      `Meta spend for ${skippedForNoMarket} day(s) was skipped: add a market under Markets so it can be stored by country.`,
    );
  }

  const rows = [...totals.values()];
  if (!rows.length) {
    if (!skippedForNoMarket) warnings.push("Meta Ads returned no spend for the last 30 days.");
    return 0;
  }

  const campaignIds = [...new Set(rows.map((row) => row.campaignId))];
  for (const campaignId of campaignIds) {
    const { error } = await supabaseAdmin
      .from("channel_daily_metrics")
      .delete()
      .eq("platform", "meta_ads")
      .eq("data_source", "api")
      .eq("campaign_id", campaignId)
      .gte("date", from)
      .lte("date", to);
    if (error) throw new Error(`channel_daily_metrics: ${error.message}`);
  }

  const { error } = await supabaseAdmin.from("channel_daily_metrics").insert(
    rows.map((row) => ({
      data_source: "api",
      date: row.date,
      campaign_id: row.campaignId,
      country_code: row.countryCode,
      platform: "meta_ads",
      impressions: Math.round(row.impressions),
      clicks: Math.round(row.clicks),
      spend: Math.round(row.spend * 100) / 100,
      conversions: Math.round(row.leads),
      leads: Math.round(row.leads),
      revenue: 0,
    })),
  );
  if (error) throw new Error(`channel_daily_metrics: ${error.message}`);
  return rows.length;
}

/* -------------------------------------------------------- lead ingestion */

interface MetaLeadNode {
  id: string;
  created_time?: string;
  campaign_name?: string;
  field_data?: { name?: string; values?: string[] }[];
}

function leadFields(node: MetaLeadNode): Map<string, string> {
  const fields = new Map<string, string>();
  for (const field of node.field_data ?? []) {
    if (!field.name) continue;
    const value = field.values?.[0]?.trim();
    if (value) fields.set(field.name.toLowerCase(), value);
  }
  return fields;
}

async function syncLeads(
  page: DiscoveredPage | undefined,
  credential: MetaCredential,
  campaigns: CampaignRow[],
  countryCodes: Set<string>,
  defaultCountry: string | null,
  warnings: string[],
): Promise<number> {
  if (!page) return 0;
  const token = page.pageToken ?? credential.accessToken;

  const forms = await graphGet<{ data?: { id: string; name?: string }[] }>(
    `/${page.id}/leadgen_forms`,
    { fields: "id,name,status", limit: 25 },
    token,
  ).catch((err: unknown) => {
    warnings.push(`Meta Instant Forms: ${describeMetaError(err, "leads_retrieval")}`);
    return { data: [] as { id: string; name?: string }[] };
  });

  const formList = (forms.data ?? []).slice(0, 10);
  if (!formList.length) return 0;

  type NewLead = {
    full_name: string;
    company: string;
    job_title: string;
    email: string;
    phone: string | null;
    country_code: string;
    industry: string;
    source: string;
    campaign_id: number | null;
    product_id: string | null;
    stage: string;
    score: number;
    created_at: string;
    last_activity_at: string;
  };

  const candidates = new Map<string, NewLead>();
  for (const form of formList) {
    const leads = await graphGet<{ data?: MetaLeadNode[] }>(
      `/${form.id}/leads`,
      {
        fields: "id,created_time,field_data,campaign_name,ad_name,form_id",
        limit: 100,
      },
      token,
    ).catch((err: unknown) => {
      warnings.push(
        `Leads for form ${form.name ?? form.id}: ${describeMetaError(err, "leads_retrieval")}`,
      );
      return { data: [] as MetaLeadNode[] };
    });

    for (const node of leads.data ?? []) {
      const fields = leadFields(node);
      const email = (fields.get("email") ?? "").toLowerCase();
      if (!email) continue;

      // Leads are never attached to an unrelated campaign: an unmatched form
      // keeps campaign_id empty instead of borrowing another campaign's market.
      const campaign = node.campaign_name
        ? resolveCampaign("", node.campaign_name, campaigns, { fallback: false })
        : undefined;
      const country = pickCountry(campaign, countryCodes, defaultCountry);
      if (!country) continue;

      const fullName =
        fields.get("full_name") ??
        fields.get("name") ??
        [fields.get("first_name"), fields.get("last_name")].filter(Boolean).join(" ");
      const createdAt = node.created_time
        ? new Date(node.created_time).toISOString()
        : new Date().toISOString();

      candidates.set(email, {
        full_name: fullName || "Meta lead",
        company: fields.get("company_name") ?? "Unknown",
        job_title: fields.get("job_title") ?? "Not provided",
        email,
        phone: fields.get("phone_number") ?? fields.get("phone") ?? null,
        country_code: country,
        industry: fields.get("industry") ?? "Unknown",
        source: `Meta Instant Form — ${form.name ?? form.id}`,
        campaign_id: campaign?.id ?? null,
        product_id: campaign?.product_id ?? null,
        stage: "New",
        score: 50,
        created_at: createdAt,
        last_activity_at: createdAt,
      });
    }
  }

  if (!candidates.size) return 0;

  const emails = [...candidates.keys()];
  const { data: existing, error } = await supabaseAdmin
    .from("leads")
    .select("email")
    .in("email", emails.slice(0, 500));
  if (error) throw new Error(`leads: ${error.message}`);

  const known = new Set((existing ?? []).map((row) => row.email.toLowerCase()));
  const fresh = [...candidates.values()].filter((lead) => !known.has(lead.email));
  if (!fresh.length) return 0;

  const { error: insertError } = await supabaseAdmin.from("leads").insert(fresh);
  if (insertError) throw new Error(`leads: ${insertError.message}`);
  return fresh.length;
}

/* ------------------------------------------------------ connection status */

async function markConnection(input: {
  accountsLinked: number;
  syncFrequency: string;
  lastSyncAt: string | null;
}) {
  const { data: existing, error } = await supabaseAdmin
    .from("api_connections")
    .select("id")
    .ilike("provider", "%meta%")
    .order("id")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`api_connections: ${error.message}`);

  if (existing) {
    const { error: updateError } = await supabaseAdmin
      .from("api_connections")
      .update({
        status: "Connected",
        accounts_linked: input.accountsLinked,
        sync_frequency: input.syncFrequency,
        ...(input.lastSyncAt ? { last_sync_at: input.lastSyncAt } : {}),
      })
      .eq("id", existing.id);
    if (updateError) throw new Error(`api_connections: ${updateError.message}`);
    return;
  }

  const { error: insertError } = await supabaseAdmin.from("api_connections").insert({
    provider: "Meta Business Suite",
    category: "Advertising",
    status: "Connected",
    description:
      "Facebook & Instagram organic metrics, Meta Ads performance and Instant Form leads.",
    accounts_linked: input.accountsLinked,
    last_sync_at: input.lastSyncAt,
    sync_frequency: input.syncFrequency,
    modules: [
      "Google & Meta Ads",
      "Social Media",
      "CRM & Leads",
      "Campaigns",
      "Executive Overview",
    ],
  });
  if (insertError) throw new Error(`api_connections: ${insertError.message}`);
}

/* ---------------------------------------------------------------- context */

async function loadContext(): Promise<{
  campaigns: CampaignRow[];
  countries: CountryRow[];
}> {
  const [campaigns, countries] = await Promise.all([
    supabaseAdmin.from("campaigns").select("*").order("start_date", { ascending: false }),
    supabaseAdmin.from("countries").select("*").order("name"),
  ]);
  if (campaigns.error) throw new Error(`campaigns: ${campaigns.error.message}`);
  if (countries.error) throw new Error(`countries: ${countries.error.message}`);
  return { campaigns: campaigns.data ?? [], countries: countries.data ?? [] };
}

/* --------------------------------------------------------------- testing */

export interface MetaTestInput {
  accessToken?: string | undefined;
  adAccountId?: string | undefined;
  pageId?: string | undefined;
  instagramAccountId?: string | undefined;
  syncFrequency?: string | undefined;
}

export type MetaTestResult =
  | {
      ok: true;
      status: "valid";
      message: string;
      discovery: MetaDiscovery;
      saved: boolean;
      /** Set when api_credentials could be written but lacks optional columns. */
      credentialsWarning: string | null;
    }
  | { ok: false; error: string; saved: false };

export async function testMetaConnectionInternal(input: MetaTestInput): Promise<MetaTestResult> {
  const saved = await readMetaCredential();
  const token = input.accessToken?.trim() || saved?.access_token?.trim() || "";
  if (!token) {
    return {
      ok: false,
      error: "Enter a Meta access token, or save one from this dialog first.",
      saved: false,
    };
  }

  const adAccountId = normaliseAdAccountId(input.adAccountId?.trim() || saved?.ad_account_id || "");
  if (!adAccountId) {
    return {
      ok: false,
      error: "Meta Ad Account ID is required, for example act_1234567890.",
      saved: false,
    };
  }

  // 1. The token itself. An invalid token stops here with Meta's own message.
  let me: { id: string; name?: string };
  try {
    me = await graphGet<{ id: string; name?: string }>("/me", { fields: "id,name" }, token);
  } catch (err) {
    return { ok: false, error: describeMetaError(err), saved: false };
  }

  const { from, to } = syncWindow();
  const warnings: string[] = [];

  // 2. Pages and connected Instagram Business profiles, discovered from the token.
  const { pages, warning } = await loadPages(token);
  if (warning) warnings.push(warning);

  const rawPageId = input.pageId?.trim();
  if (rawPageId && !validMetaObjectId(rawPageId)) {
    return {
      ok: false,
      error: "Facebook Page ID must be the numeric Page ID Meta shows, with no other characters.",
      saved: false,
    };
  }
  const rawInstagramId = input.instagramAccountId?.trim();
  if (rawInstagramId && !validMetaObjectId(rawInstagramId)) {
    return {
      ok: false,
      error: "Instagram Account ID must be the numeric ID Meta shows, with no other characters.",
      saved: false,
    };
  }

  const pageList = pages;
  const explicitPageId = validMetaObjectId(rawPageId) ?? validMetaObjectId(saved?.page_id);
  const explicitInstagramId =
    validMetaObjectId(rawInstagramId) ?? validMetaObjectId(saved?.instagram_account_id);
  const instagram: { id: string; username: string | null; followers: number }[] = [];
  for (const page of pageList) {
    if (page.instagram) instagram.push(page.instagram);
  }

  // 3. Ad accounts discovered from the token (ads_read).
  const discoveredAds = await loadAdAccounts(token);
  if (discoveredAds.warning && discoveredAds.accounts.length === 0) {
    warnings.push(discoveredAds.warning);
  }

  // Every saved or supplied ID must belong to the token's discovered accounts.
  const ownership = validateMetaOwnership(
    { pageId: explicitPageId, instagramAccountId: explicitInstagramId, adAccountId },
    { pages: pageList, instagram, adAccounts: discoveredAds.accounts },
  );
  if (!ownership.ok) {
    return { ok: false, error: ownership.error, saved: false };
  }

  const adAccount: { id: string; name: string } | null =
    discoveredAds.accounts.find((account) => account.id === adAccountId) ?? null;
  const adAccountError: string | null = adAccount
    ? null
    : `Meta Ad Account ID ${adAccountId} is not associated with the connected Meta token.`;

  // 4. Behavioural probes: each permission is confirmed by the call it enables.
  const primaryPage = pageList[0];
  const pageToken = primaryPage?.pageToken ?? token;
  const pageInsights = primaryPage
    ? await probePermission("pages_read_engagement", () =>
        insightsSeries(primaryPage.id, pageToken, "page_impressions", from, to),
      )
    : { ok: false, detail: "No Facebook Page discovered" };

  const igTarget = instagram[0];
  // Probe Instagram with the token of the Page that owns it.
  const igOwner = igTarget
    ? pageList.find((candidate) => candidate.instagram?.id === igTarget.id)
    : undefined;
  const igToken = igOwner?.pageToken ?? pageToken;
  const igProfile = igTarget
    ? await probePermission("instagram_basic", () =>
        graphGet(`/${igTarget.id}`, { fields: "username,followers_count" }, igToken),
      )
    : { ok: false, detail: "No connected Instagram Business profile" };

  const igInsights = igTarget
    ? await probePermission("instagram_manage_insights", () =>
        insightsSeries(igTarget.id, igToken, "reach", from, to),
      )
    : { ok: false, detail: "No connected Instagram Business profile" };

  const leadForms = primaryPage
    ? await probePermission("leads_retrieval", () =>
        graphGet(`/${primaryPage.id}/leadgen_forms`, { fields: "id,name", limit: 1 }, pageToken),
      )
    : { ok: false, detail: "No Facebook Page discovered" };

  const permissions: PermissionCheck[] = [
    {
      key: "pages_show_list",
      label: "pages_show_list",
      ok: pages.length > 0,
      detail: pages.length
        ? `${pages.length} Facebook Page(s) discovered`
        : (warning ?? "No Pages returned"),
    },
    {
      key: "pages_read_engagement",
      label: "pages_read_engagement",
      ok: pageInsights.ok,
      detail: pageInsights.detail,
    },
    {
      key: "instagram_basic",
      label: "instagram_basic",
      ok: igProfile.ok,
      detail: igProfile.detail,
    },
    {
      key: "instagram_manage_insights",
      label: "instagram_manage_insights",
      ok: igInsights.ok,
      detail: igInsights.detail,
    },
    {
      key: "ads_read",
      label: "ads_read",
      ok: adAccount !== null,
      detail: adAccount
        ? `Ad account ${adAccount.name} readable`
        : (adAccountError ?? "Ad account not readable"),
    },
    {
      key: "leads_retrieval",
      label: "leads_retrieval",
      ok: leadForms.ok,
      detail: leadForms.detail,
    },
  ];

  if (!pageList.length && !adAccount) {
    return {
      ok: false,
      error: warnings.join(" ") || "The token could not read any Page or ad account.",
      saved: false,
    };
  }

  const syncFrequency = input.syncFrequency ?? saved?.sync_frequency ?? "Daily";
  const accountsLinked = pageList.length + instagram.length + (adAccount ? 1 : 0);

  const missingColumns = await saveCredential({
    accessToken: token,
    adAccountId,
    pageId: explicitPageId ?? validMetaObjectId(primaryPage?.id) ?? null,
    instagramAccountId: explicitInstagramId ?? validMetaObjectId(igTarget?.id) ?? null,
    syncFrequency,
    testStatus: "valid",
    testMessage: warnings.length ? warnings.join(" · ") : null,
    lastTestedAt: new Date().toISOString(),
  });
  await markConnection({ accountsLinked, syncFrequency, lastSyncAt: null });

  return {
    ok: true,
    status: "valid",
    message: warnings.length
      ? "Connection saved. Some probes need attention — see the checklist below."
      : "Connection verified and saved.",
    saved: true,
    credentialsWarning: missingColumns.length ? credentialsColumnMessage(missingColumns) : null,
    discovery: {
      userName: me.name ?? me.id,
      pages: pageList,
      instagram,
      adAccount,
      permissions,
      warnings,
    },
  };
}

/* ---------------------------------------------------------------- syncing */

export interface MetaSyncSummary {
  ok: true;
  pages: number;
  instagramAccounts: number;
  posts: number;
  dailyRows: number;
  adRows: number;
  leads: number;
  accountsLinked: number;
  lastSyncAt: string;
  warnings: string[];
}

export async function syncMetaDataInternal(): Promise<MetaSyncSummary> {
  const row = await readMetaCredential();
  const credential = activeCredential(row);
  if (!credential) {
    throw new Error(
      "No Meta credentials saved. Open Configure / Connect and run Test Connection & Discover first.",
    );
  }

  const { from, to } = syncWindow();
  const warnings: string[] = [];
  const { campaigns, countries } = await loadContext();
  const countryCodes = new Set(countries.map((country) => country.code));
  const defaultCountry = countries[0]?.code ?? null;

  // Pages (and their page tokens) are the entry point for organic and leads.
  const { pages, warning } = await loadPages(credential.accessToken);
  if (warning) warnings.push(warning);

  const pageList = pages;
  if (credential.pageId && !pages.some((page) => page.id === credential.pageId)) {
    warnings.push(
      `Saved Facebook Page ID ${credential.pageId} is not associated with the connected Meta token and was ignored.`,
    );
  }

  const explicitPage = credential.pageId
    ? pageList.find((page) => page.id === credential.pageId)
    : undefined;
  const page = explicitPage ?? pageList[0];

  // Keep each Instagram account tied to the Page it belongs to so its token, not
  // another Page's token, is used for the insights calls.
  const accounts = new Map<
    string,
    {
      instagram: { id: string; username: string | null; followers: number };
      pageToken: string | null;
      pageName: string;
    }
  >();
  for (const candidate of pageList) {
    if (!candidate.instagram) continue;
    accounts.set(candidate.instagram.id, {
      instagram: candidate.instagram,
      pageToken: candidate.pageToken,
      pageName: candidate.name,
    });
  }
  if (credential.instagramAccountId && !accounts.has(credential.instagramAccountId)) {
    warnings.push(
      `Saved Instagram Account ID ${credential.instagramAccountId} is not linked to a discovered Facebook Page for this token and was ignored.`,
    );
  }

  let posts = 0;
  let dailyRows = 0;

  if (page) {
    const countryCode = pickCountry(
      campaigns.find((campaign) => campaign.platforms.includes("meta_ads")),
      countryCodes,
      defaultCountry,
    );
    const facebook = await syncFacebookPage(
      page,
      credential.accessToken,
      from,
      to,
      countryCode,
      warnings,
    );
    posts += facebook.posts;
    dailyRows += facebook.daily;
  }

  for (const target of accounts.values()) {
    const igToken = target.pageToken ?? page?.pageToken ?? credential.accessToken;
    if (!target.pageToken) {
      warnings.push(
        `No Page token was returned for ${target.pageName}, so Instagram ${
          target.instagram.username ? `@${target.instagram.username}` : target.instagram.id
        } was read with the fallback token.`,
      );
    }
    const result = await syncInstagramAccount(
      target.instagram,
      igToken,
      from,
      to,
      defaultCountry,
      warnings,
    );
    posts += result.posts;
    dailyRows += result.daily;
  }

  // Validate the saved ad account against the accounts the token can reach.
  let adRows = 0;
  if (credential.adAccountId) {
    const discoveredAds = await loadAdAccounts(credential.accessToken);
    if (discoveredAds.warning) warnings.push(discoveredAds.warning);
    const owned = discoveredAds.accounts.some((account) => account.id === credential.adAccountId);
    if (!owned) {
      warnings.push(
        `Saved Meta Ad Account ID ${credential.adAccountId} is not associated with the connected Meta token; ads sync was skipped.`,
      );
    } else {
      adRows = await syncAds(
        credential,
        campaigns,
        countryCodes,
        defaultCountry,
        from,
        to,
        warnings,
      ).catch((err: unknown) => {
        warnings.push(`Meta Ads: ${err instanceof Error ? err.message : "sync failed"}`);
        return 0;
      });
    }
  } else {
    warnings.push("No Meta Ad Account ID saved, so Meta Ads performance was skipped.");
  }

  const leads = await syncLeads(
    page,
    credential,
    campaigns,
    countryCodes,
    defaultCountry,
    warnings,
  ).catch((err: unknown) => {
    warnings.push(`Leads: ${err instanceof Error ? err.message : "sync failed"}`);
    return 0;
  });

  const lastSyncAt = new Date().toISOString();
  const accountsLinked = pageList.length + accounts.size + (credential.adAccountId ? 1 : 0);

  await markConnection({
    accountsLinked,
    syncFrequency: credential.syncFrequency,
    lastSyncAt,
  });
  try {
    const missingColumns = await saveCredential({
      accessToken: null,
      adAccountId: credential.adAccountId,
      pageId: credential.pageId,
      instagramAccountId: credential.instagramAccountId,
      syncFrequency: credential.syncFrequency,
      testStatus: row?.test_status ?? "valid",
      testMessage: row?.test_message ?? null,
      lastTestedAt: row?.last_tested_at ?? null,
      lastSyncAt,
    });
    if (missingColumns.length) warnings.push(credentialsColumnMessage(missingColumns));
  } catch (err) {
    // The data is already ingested, so a credential bookkeeping problem is
    // reported as a warning instead of failing the whole sync.
    warnings.push(
      `Meta data was ingested, but the api_credentials row could not be updated: ${
        err instanceof Error ? err.message : "unknown error"
      }`,
    );
  }

  return {
    ok: true,
    pages: pageList.length,
    instagramAccounts: accounts.size,
    posts,
    dailyRows,
    adRows,
    leads,
    accountsLinked,
    lastSyncAt,
    warnings,
  };
}

/* -------------------------------------------------------- saved state (UI) */

export interface MetaConnectionState {
  configured: boolean;
  testStatus: string | null;
  testMessage: string | null;
  lastTestedAt: string | null;
  lastSyncAt: string | null;
  adAccountId: string;
  pageId: string;
  instagramAccountId: string;
  syncFrequency: string;
  /** Expected api_credentials columns the table does not have. */
  missingColumns: string[];
  error: string | null;
}

export async function getMetaConnectionStateInternal(): Promise<MetaConnectionState> {
  let row: CredentialRow | null;
  try {
    row = await readMetaCredential();
  } catch (err) {
    return {
      configured: false,
      testStatus: null,
      testMessage: null,
      lastTestedAt: null,
      lastSyncAt: null,
      adAccountId: "",
      pageId: "",
      instagramAccountId: "",
      syncFrequency: "Daily",
      missingColumns: [],
      error: err instanceof Error ? err.message : "Could not read the saved Meta credentials.",
    };
  }

  return {
    missingColumns: await detectMissingCredentialColumns(),
    configured: Boolean(row?.access_token),
    testStatus: row?.test_status ?? null,
    testMessage: row?.test_message ?? null,
    lastTestedAt: row?.last_tested_at ?? null,
    lastSyncAt: row?.last_sync_at ?? null,
    adAccountId: row?.ad_account_id ?? "",
    pageId: row?.page_id ?? "",
    instagramAccountId: row?.instagram_account_id ?? "",
    syncFrequency: row?.sync_frequency ?? "Daily",
    error: null,
  };
}
