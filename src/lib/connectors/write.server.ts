/**
 * Idempotent writers shared by every connector.
 *
 * A sync always replaces the window it fetched — delete the rows for that
 * date range (or account/page) and insert the fresh ones — so pressing
 * "Sync Now" twice never duplicates a single metric. Leads are the exception:
 * they are de-duplicated by email because a person should exist once.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { CONNECTORS, type ConnectorId } from "@/lib/connectors/registry";

type Tables = Database["public"]["Tables"];
export type CampaignRow = Tables["campaigns"]["Row"];
export type CountryRow = Tables["countries"]["Row"];

export const ISO_DAY = (date: Date) => date.toISOString().slice(0, 10);

/** Inclusive daily window ending today. */
export function syncWindow(days = 30): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  return { from: ISO_DAY(from), to: ISO_DAY(to) };
}

export async function loadContext(): Promise<{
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

const normaliseName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Match a remote campaign to a dashboard campaign by code or name, then fall
 * back to a campaign that runs on the given platforms. `fallback: false` keeps
 * an unmatched record unattributed instead of borrowing another campaign.
 */
export function resolveCampaign(
  remoteId: string,
  remoteName: string,
  campaigns: CampaignRow[],
  options: { platforms?: string[]; fallback?: boolean } = {},
): CampaignRow | undefined {
  const code = remoteId.trim().toLowerCase();
  const name = normaliseName(remoteName);
  const byCode = code
    ? campaigns.find((campaign) => campaign.code.toLowerCase() === code)
    : undefined;
  if (byCode) return byCode;
  const byName = name
    ? campaigns.find((campaign) => normaliseName(campaign.name) === name)
    : undefined;
  if (byName) return byName;
  if (options.fallback === false) return undefined;

  const platforms = options.platforms ?? [];
  const byPlatform = campaigns.find((campaign) =>
    platforms.some((platform) => campaign.platforms.includes(platform)),
  );
  return byPlatform ?? campaigns[0];
}

/** A market the countries table accepts, else the default market. */
export function pickCountry(
  campaign: CampaignRow | undefined,
  countryCodes: Set<string>,
  defaultCountry: string | null,
): string | null {
  return campaign?.countries.find((code) => countryCodes.has(code)) ?? defaultCountry;
}

/* ------------------------------------------------------------------ social */

export interface DayRow {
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

export const emptyDay = (date: string): DayRow => ({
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

export function bucket(days: Map<string, DayRow>, date: string): DayRow {
  const existing = days.get(date);
  if (existing) return existing;
  const created = emptyDay(date);
  days.set(date, created);
  return created;
}

export async function upsertSocialAccount(input: {
  platform: string;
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
        followers: Math.max(0, Math.round(input.followers)),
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
      followers: Math.max(0, Math.round(input.followers)),
      country_code: input.countryCode,
    })
    .select("id")
    .single();
  if (insertError || !inserted) {
    throw new Error(`social_accounts: ${insertError?.message ?? "insert failed"}`);
  }
  return inserted.id;
}

export async function replaceAccountDaily(
  accountId: number,
  from: string,
  to: string,
  rows: DayRow[],
): Promise<number> {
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

export interface PostRecord {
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

/** Posts are matched by account + publish minute, so a re-sync updates in place. */
export async function writePosts(
  accountId: number,
  platform: string,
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
      content: post.content.slice(0, 2000),
      format: post.format,
      status: "Published",
      impressions: Math.round(post.impressions),
      reach: Math.round(post.reach),
      engagements: Math.round(post.likes + post.comments + post.shares + post.saves),
      likes: Math.round(post.likes),
      comments: Math.round(post.comments),
      shares: Math.round(post.shares),
      saves: Math.round(post.saves),
      clicks: Math.round(post.clicks),
      video_views: Math.round(post.videoViews),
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

/* -------------------------------------------------------------------- ads */

export interface ChannelDay {
  campaignId: number;
  countryCode: string;
  date: string;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  leads: number;
}

export async function replaceChannelDaily(
  platform: string,
  from: string,
  to: string,
  rows: ChannelDay[],
): Promise<number> {
  if (!rows.length) return 0;

  for (const campaignId of [...new Set(rows.map((row) => row.campaignId))]) {
    const { error } = await supabaseAdmin
      .from("channel_daily_metrics")
      .delete()
      .eq("platform", platform)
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
      platform,
      impressions: Math.round(row.impressions),
      clicks: Math.round(row.clicks),
      spend: Math.round(row.spend * 100) / 100,
      conversions: Math.round(row.conversions),
      leads: Math.round(row.leads),
      revenue: 0,
    })),
  );
  if (error) throw new Error(`channel_daily_metrics: ${error.message}`);
  return rows.length;
}

/* -------------------------------------------------------------------- web */

export interface WebDay {
  date: string;
  countryCode: string;
  users: number;
  newUsers: number;
  sessions: number;
  pageviews: number;
  bounceRate: number;
  avgSessionSec: number;
  conversions: number;
}

export async function replaceWebDaily(
  source: string,
  from: string,
  to: string,
  rows: WebDay[],
): Promise<number> {
  if (!rows.length) return 0;
  const { error: deleteError } = await supabaseAdmin
    .from("web_daily_metrics")
    .delete()
    .eq("source", source)
    .eq("data_source", "api")
    .gte("date", from)
    .lte("date", to);
  if (deleteError) throw new Error(`web_daily_metrics: ${deleteError.message}`);

  const { error } = await supabaseAdmin.from("web_daily_metrics").insert(
    rows.map((row) => ({
      data_source: "api",
      date: row.date,
      country_code: row.countryCode,
      source,
      users: Math.round(row.users),
      new_users: Math.round(row.newUsers),
      sessions: Math.round(row.sessions),
      pageviews: Math.round(row.pageviews),
      bounce_rate: Math.round(Math.min(1, Math.max(0, row.bounceRate)) * 10_000) / 10_000,
      avg_session_sec: Math.max(0, Math.round(row.avgSessionSec)),
      conversions: Math.round(row.conversions),
    })),
  );
  if (error) throw new Error(`web_daily_metrics: ${error.message}`);
  return rows.length;
}

export interface WebPageInput {
  path: string;
  title: string;
  pageType: string;
  pageviews: number;
  uniqueViews: number;
  avgTimeSec: number;
  bounceRate: number;
  conversions: number;
}

/** web_pages has no source or date column, so a path is updated in place. */
export async function upsertWebPages(pages: WebPageInput[]): Promise<number> {
  if (!pages.length) return 0;
  const paths = [...new Set(pages.map((page) => page.path))];
  const byPath = new Map<string, number>();
  const chunkSize = 80;
  for (let i = 0; i < paths.length; i += chunkSize) {
    const chunk = paths.slice(i, i + chunkSize);
    const { data: existing, error } = await supabaseAdmin
      .from("web_pages")
      .select("id, path")
      .in("path", chunk);
    if (error) throw new Error(`web_pages: ${error.message}`);
    for (const row of existing ?? []) byPath.set(row.path, row.id);
  }
  let written = 0;
  for (const page of pages) {
    const payload = {
      path: page.path,
      title: page.title.slice(0, 200),
      page_type: page.pageType,
      pageviews: Math.round(page.pageviews),
      unique_views: Math.round(page.uniqueViews),
      avg_time_sec: Math.max(0, Math.round(page.avgTimeSec)),
      bounce_rate: Math.round(Math.min(1, Math.max(0, page.bounceRate)) * 10_000) / 10_000,
      conversions: Math.round(page.conversions),
      load_time_ms: 0,
    };
    const id = byPath.get(page.path);
    if (id) {
      const { error: updateError } = await supabaseAdmin
        .from("web_pages")
        .update(payload)
        .eq("id", id);
      if (updateError) throw new Error(`web_pages: ${updateError.message}`);
    } else {
      const { data: inserted, error: insertError } = await supabaseAdmin
        .from("web_pages")
        .insert(payload)
        .select("id")
        .single();
      if (insertError || !inserted) {
        throw new Error(`web_pages: ${insertError?.message ?? "insert failed"}`);
      }
      byPath.set(page.path, inserted.id);
    }
    written += 1;
  }
  return written;
}

/* ------------------------------------------------------------------ leads */

export interface LeadCandidate {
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
}

/** Insert only addresses that do not exist yet, so a re-sync adds nobody twice. */
export async function insertLeads(candidates: LeadCandidate[]): Promise<number> {
  const byEmail = new Map<string, LeadCandidate>();
  for (const lead of candidates) {
    const email = lead.email.trim().toLowerCase();
    if (!email) continue;
    byEmail.set(email, { ...lead, email });
  }
  if (!byEmail.size) return 0;

  const emails = [...byEmail.keys()];
  const { data: existing, error } = await supabaseAdmin
    .from("leads")
    .select("email")
    .in("email", emails.slice(0, 500));
  if (error) throw new Error(`leads: ${error.message}`);

  const known = new Set((existing ?? []).map((row) => row.email.toLowerCase()));
  const fresh = [...byEmail.values()].filter((lead) => !known.has(lead.email));
  if (!fresh.length) return 0;

  const { error: insertError } = await supabaseAdmin.from("leads").insert(fresh);
  if (insertError) throw new Error(`leads: ${insertError.message}`);
  return fresh.length;
}

/* -------------------------------------------------------------- connection */

export async function markConnection(input: {
  id: ConnectorId;
  status: string;
  accountsLinked: number;
  syncFrequency: string;
  lastSyncAt: string | null;
}): Promise<void> {
  const definition = CONNECTORS[input.id];
  const { data: existing, error } = await supabaseAdmin
    .from("api_connections")
    .select("id")
    .ilike("provider", definition.provider)
    .order("id")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`api_connections: ${error.message}`);

  if (existing) {
    const { error: updateError } = await supabaseAdmin
      .from("api_connections")
      .update({
        status: input.status,
        accounts_linked: Math.max(0, Math.round(input.accountsLinked)),
        sync_frequency: input.syncFrequency,
        ...(input.lastSyncAt ? { last_sync_at: input.lastSyncAt } : {}),
      })
      .eq("id", existing.id);
    if (updateError) throw new Error(`api_connections: ${updateError.message}`);
    return;
  }

  const { error: insertError } = await supabaseAdmin.from("api_connections").insert({
    provider: definition.provider,
    category: definition.category,
    status: input.status,
    description: definition.description,
    accounts_linked: Math.max(0, Math.round(input.accountsLinked)),
    last_sync_at: input.lastSyncAt,
    sync_frequency: input.syncFrequency,
    modules: definition.modules,
  });
  if (insertError) throw new Error(`api_connections: ${insertError.message}`);
}
