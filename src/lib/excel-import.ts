import type { Database } from "@/integrations/supabase/types";
import { CAMPAIGN_STATUSES } from "@/lib/format";

type Tables = Database["public"]["Tables"];
type InsertOf<T extends keyof Tables> = Tables[T]["Insert"];

export type RawRow = Record<string, unknown>;
export type RawSheet = { name: string; rows: RawRow[] };

export type SheetCategory =
  "campaigns" | "social" | "web" | "keywords" | "leads" | "summary" | "competitors" | "unknown";

/** Every workbook area the inspector reports. All recognised rows are stored. */
export const SHEET_CATEGORIES: {
  id: Exclude<SheetCategory, "unknown">;
  label: string;
  target: string;
  imported: boolean;
}[] = [
  {
    id: "campaigns",
    label: "Paid Campaigns & Ad Analytics (Google / Meta)",
    target: "campaigns + channel_daily_metrics + workbook rows",
    imported: true,
  },
  {
    id: "social",
    label: "Social Media & YouTube Analytics",
    target: "social_posts + workbook rows",
    imported: true,
  },
  {
    id: "web",
    label: "GA4 Web Traffic & Landing Pages",
    target: "web_daily_metrics + workbook rows",
    imported: true,
  },
  {
    id: "keywords",
    label: "Search Keywords & SEO (GSC)",
    target: "seo_keywords + seo_search_daily + seo_workbook_metrics + workbook rows",
    imported: true,
  },
  {
    id: "leads",
    label: "WhatsApp Campaigns & Business Profiles",
    target: "leads + workbook rows",
    imported: true,
  },
  {
    id: "summary",
    label: "Expenses, Monthly Master & Boost Billing",
    target: "workbook rows",
    imported: true,
  },
  {
    id: "competitors",
    label: "LinkedIn Competitor Benchmarks",
    target: "workbook rows + competitor insights",
    imported: true,
  },
];

export const categoryLabel = (id: SheetCategory) =>
  SHEET_CATEGORIES.find((c) => c.id === id)?.label ?? "Unrecognised sheet";

/** Guess what a sheet holds from its name. All master workbook sheets match. */
export function classifySheet(name: string): SheetCategory {
  if (/(seo|gsc|keyword|queries|search)/i.test(name)) return "keywords";
  if (/linkedin\s*competitor/i.test(name)) return "competitors";
  if (/(expenses|monthly\s*master|boost\s*billing)/i.test(name)) return "summary";
  if (/(whatsapp\s*campaign|inquir|enquir|lead|crm|business\s*profile)/i.test(name)) return "leads";
  if (/(facebook|instagram|stories|youtube|linkedin|social|content)/i.test(name)) return "social";
  if (
    /(google|meta|campaign|adwords|\bads\b|asset\s*group|conversion\s*action|ad\s*type)/i.test(name)
  )
    return "campaigns";
  if (/(ga4|web|traffic|landing|pages|acquisition|analytics)/i.test(name)) return "web";
  return "unknown";
}

/* ---------- cell helpers ---------- */

const normKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Fixed USD -> AED rate used for workbook values that are explicitly in USD. */
export const USD_TO_AED = 3.6725;

type FieldHit = { key: string; value: unknown };

function findField(row: RawRow, aliases: string[]): FieldHit | null {
  const keys = Object.keys(row);
  for (const alias of aliases) {
    for (const key of keys) {
      if (normKey(key) !== alias) continue;
      const value = row[key];
      if (value !== null && value !== undefined && value !== "") return { key, value };
    }
  }
  return null;
}

function read(row: RawRow, aliases: string[]): unknown {
  return findField(row, aliases)?.value ?? null;
}

/** Campaign code derived from a campaign name when the sheet has no code column. */
export function campaignCodeForName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 32)
    .toUpperCase();
  return `AUTO-${slug || "CAMPAIGN"}`;
}

const text = (value: unknown): string => (value == null ? "" : String(value).trim());

function number(value: unknown, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  const cleaned = String(value ?? "").replace(/[^0-9.-]/g, "");
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function headerDenotesUsd(key: string): boolean {
  return /usd|dollar|\(\$\)|\$/.test(key.toLowerCase());
}

/** true = USD, false = AED, null = no currency marker in this cell. */
function cellDenotesUsd(value: unknown): boolean | null {
  if (typeof value !== "string") return null;
  const s = value.trim().toLowerCase();
  if (!s) return null;
  if (/\busd\b|\$|dollar/.test(s)) return true;
  if (/\baed\b|د\.?إ/.test(s)) return false;
  return null;
}

/**
 * AED values stay 1.0; values tagged USD by column header, cell text or a
 * "Currency = USD" column are multiplied by the fixed USD -> AED rate.
 */
function currencyMultiplier(row: RawRow, key: string, value: unknown): number {
  const currency = text(read(row, ["currency", "currencycode", "curr"])).toLowerCase();
  if (/\busd\b|dollar|\$/.test(currency)) return USD_TO_AED;
  const cellUsd = cellDenotesUsd(value);
  if (cellUsd === true) return USD_TO_AED;
  if (cellUsd === false) return 1;
  return headerDenotesUsd(key) ? USD_TO_AED : 1;
}

function readMoney(row: RawRow, aliases: string[]): number {
  const hit = findField(row, aliases);
  if (!hit) return 0;
  return number(hit.value) * currencyMultiplier(row, hit.key, hit.value);
}

/** Bounce rate comes as 0.45 or "45%"; store it as a 0..1 fraction. */
function fraction(value: unknown): number {
  const n = number(value);
  if (String(value ?? "").includes("%")) return Math.min(1, Math.max(0, n / 100));
  if (n > 1) return Math.min(1, n / 100);
  return Math.max(0, n);
}

/** Seconds from "1:23", "83" or 83. */
function seconds(value: unknown): number {
  const s = text(value);
  if (s.includes(":")) {
    return s
      .split(":")
      .map((p) => number(p))
      .reduce((total, part) => total * 60 + part, 0);
  }
  return Math.round(number(value));
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Reporting year established by the attached master workbook. A sheet date
 * with no explicit year uses this year; the server derives the year from the
 * workbook contents when it can and passes it through. The current system
 * date is never used.
 */
export const WORKBOOK_REPORTING_YEAR = 2026;

/** Explicit unknown-date sentinel. It is never written to dated tables. */
export const UNKNOWN_DATE = "1970-01-01";
export const UNKNOWN_DATETIME = "1970-01-01T00:00:00.000Z";
export const isUnknownDate = (value: string | null | undefined): boolean =>
  !value || value.startsWith("1970-01-01");

function monthStart(value: unknown, reportingYear = WORKBOOK_REPORTING_YEAR): string | null {
  const s = text(value);
  const hit = s.match(/^([A-Za-z]{3,9})(?:[\s-]+(\d{4}))?$/);
  if (!hit?.[1]) return null;
  const token = hit[1].toLowerCase().slice(0, 3);
  const idx = MONTHS.indexOf(token);
  if (idx < 0) return null;
  const year = Number(hit[2]) || reportingYear;
  return `${year}-${String(idx + 1).padStart(2, "0")}-01`;
}

/** Month number 1..12 from a month name or date value; null when unknown. */
export function monthNumber(value: unknown): number | null {
  const s = text(value);
  const hit = s.match(/^([A-Za-z]{3,9})(?:[\s-]+(\d{4}))?$/);
  if (hit?.[1]) {
    const idx = MONTHS.indexOf(hit[1].toLowerCase().slice(0, 3));
    if (idx >= 0) return idx + 1;
  }
  const iso = s.match(/^\d{4}-(\d{2})/);
  if (iso?.[1]) {
    const n = Number(iso[1]);
    if (n >= 1 && n <= 12) return n;
  }
  return null;
}

/**
 * Date used for aggregate sheets that have no date or month column. This is an
 * explicit unknown sentinel, never today's date. The server does not write
 * sentinel dates into dated tables.
 */
export function aggregateDate(): string {
  return UNKNOWN_DATE;
}

function aggregateDateTime(): string {
  return UNKNOWN_DATETIME;
}

function isoDate(value: unknown, reportingYear = WORKBOOK_REPORTING_YEAR): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === "number" && value > 0) {
    // Excel date serial (days since 1899-12-30).
    const d = new Date(Math.round((value - 25569) * 86_400_000));
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  const s = text(value);
  if (!s) return null;
  const byMonth = monthStart(s, reportingYear);
  if (byMonth) return byMonth;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function isoDateTime(value: unknown, reportingYear = WORKBOOK_REPORTING_YEAR): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "number" && value > 0) {
    const d = new Date(Math.round((value - 25569) * 86_400_000));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = text(value);
  if (!s) return null;
  const byMonth = monthStart(s, reportingYear);
  if (byMonth) return `${byMonth}T00:00:00.000Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function splitList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => text(v)).filter(Boolean);
  return text(value)
    .split(/[,;/|]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

const COUNTRY_NAMES: Record<string, string> = {
  india: "IN",
  oman: "OM",
  kuwait: "KW",
  qatar: "QA",
  bahrain: "BH",
  pakistan: "PK",
  canada: "CA",
  ethiopia: "ET",
  algeria: "DZ",
  yemen: "YE",
  china: "CN",
  "united states": "US",
  usa: "US",
  "united states of america": "US",
  "united arab emirates": "AE",
  uae: "AE",
  "saudi arabia": "SA",
  "south africa": "ZA",
  indonesia: "ID",
  bangladesh: "BD",
  nepal: "NP",
  "sri lanka": "LK",
  kenya: "KE",
  nigeria: "NG",
  egypt: "EG",
  brazil: "BR",
  mexico: "MX",
  australia: "AU",
  "united kingdom": "GB",
  uk: "GB",
  germany: "DE",
  spain: "ES",
  italy: "IT",
  france: "FR",
  turkey: "TR",
  vietnam: "VN",
  philippines: "PH",
  thailand: "TH",
  malaysia: "MY",
};

/** Two-letter country code; common names are mapped, unknown text is dropped. */
export function countryCode(value: unknown): string {
  const s = text(value).toLowerCase();
  if (!s) return "";
  if (COUNTRY_NAMES[s]) return COUNTRY_NAMES[s] ?? "";
  const upper = s.toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : "";
}

function paidPlatform(value: unknown): string {
  const s = text(value)
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (!s) return "";
  if (/google|adwords/.test(s)) return "google_ads";
  if (/meta|facebook|instagram|fb/.test(s)) return "meta_ads";
  return s;
}

function socialPlatform(value: unknown): string {
  const s = text(value)
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (!s) return "";
  if (/facebook|^fb$|meta/.test(s)) return "facebook";
  if (/instagram|^ig$/.test(s)) return "instagram";
  if (/youtube|^yt$/.test(s)) return "youtube";
  if (/linkedin/.test(s)) return "linkedin";
  if (/twitter|^x$/.test(s)) return "x";
  return s;
}

function paidPlatformForSheet(name: string): string {
  const s = name.toLowerCase();
  if (/google/.test(s)) return "google_ads";
  if (/meta|facebook|instagram/.test(s)) return "meta_ads";
  if (/youtube/.test(s)) return "youtube_ads";
  if (/snapchat/.test(s)) return "snapchat";
  if (/whatsapp/.test(s)) return "whatsapp";
  return "";
}

function socialPlatformForSheet(name: string): string {
  const s = name.toLowerCase();
  if (/facebook/.test(s)) return "facebook";
  if (/instagram|stories/.test(s)) return "instagram";
  if (/youtube/.test(s)) return "youtube";
  if (/linkedin/.test(s)) return "linkedin";
  return "";
}

/** Platform provider and dataset name stored on every imported workbook row. */
export function workbookMeta(name: string): { provider: string; dataset: string } {
  const s = name.toLowerCase();
  const dataset = s.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (/^ga4/.test(s)) return { provider: "google_analytics_4", dataset };
  if (/^seo/.test(s)) return { provider: "google_search_console", dataset };
  if (/^google/.test(s)) return { provider: "google_ads", dataset };
  if (/^meta/.test(s)) return { provider: "meta_ads", dataset };
  if (/facebook/.test(s)) return { provider: "facebook", dataset };
  if (/instagram|stories/.test(s)) return { provider: "instagram", dataset };
  if (/youtube/.test(s)) return { provider: "youtube", dataset };
  if (/linkedin\s*competitor/.test(s)) return { provider: "linkedin_competitors", dataset };
  if (/linkedin/.test(s)) return { provider: "linkedin", dataset };
  if (/whatsapp/.test(s)) return { provider: "whatsapp_business", dataset };
  if (/business\s*profile/.test(s)) return { provider: "google_business_profile", dataset };
  if (/expenses|monthly\s*master|boost\s*billing/.test(s)) return { provider: "finance", dataset };
  return { provider: "workbook", dataset };
}

const API_KEY_ALIASES: Record<string, string> = {
  month: "period_month",
  date: "date",
  spendaed: "spend_aed",
  amountspentaed: "spend_aed",
  googlespendaed: "spend_aed",
  metaspendaed: "spend_aed",
  cost: "cost_aed",
  costusd: "cost_aed",
  spendusd: "spend_aed",
  budgetusd: "budget_aed",
  referenceaed: "reference_aed",
  impr: "impressions",
  impressions: "impressions",
  clicks: "clicks",
  allclicks: "clicks",
  clicksall: "clicks",
  linkclicks: "link_clicks",
  conversions: "conversions",
  convvalue: "conversion_value_aed",
  conversionvalue: "conversion_value_aed",
  leads: "leads",
  messages: "messages",
  callsplaced: "calls_placed",
  videoplays: "video_plays",
  postengagements: "post_engagements",
  campaign: "campaign_name",
  campaignname: "campaign_name",
  matchedlocation: "country",
  geography: "country",
  totalusers: "users",
  activeusers: "active_users",
  newusers: "new_users",
  keyevents: "conversions",
  topqueries: "query",
  toppages: "page",
  campaignname_1: "campaign_name",
};

/** Convert a sheet row into API-style snake_case keys, with money in AED. */
export function normalizeWorkbookRow(row: RawRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    const nk = normKey(key);
    if (!nk) continue;
    const apiKey = API_KEY_ALIASES[nk] ?? nk.replace(/^_|_$/g, "");
    if (value === null || value === undefined || value === "") {
      out[apiKey] = null;
      continue;
    }
    if (/(spend|cost|budget|value|revenue|billed|amount)/.test(nk) && typeof value !== "object") {
      out[apiKey] = readMoney(row, [nk]);
    } else {
      out[apiKey] = value;
    }
  }
  return out;
}

/* ---------- record shapes ---------- */

export type CampaignRecord = InsertOf<"campaigns">;

export type ChannelRecord = {
  date: string;
  campaign_code: string;
  country_code: string;
  platform: string;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  leads: number;
  revenue: number;
};

export type SocialRecord = {
  published_at: string;
  platform: string;
  content: string;
  format: string;
  status: string;
  country_code: string | null;
  impressions: number;
  reach: number;
  engagements: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  story_views: number;
  clicks: number;
  video_views: number;
};

export type WebRecord = InsertOf<"web_daily_metrics">;
export type LeadRecord = InsertOf<"leads">;

export type Mapped<T> = { rows: T[]; skipped: number; skippedReasons?: string[] };

/** Rows written per table by one import, and the rows left out. */
export type ImportCounts = {
  campaigns: number;
  channel_daily_metrics: number;
  social_posts: number;
  web_daily_metrics: number;
  web_pages: number;
  leads: number;
  seo_keywords: number;
  seo_metrics: number;
  expenses: number;
  expense_monthly: number;
  insights: number;
  competitors: number;
  business_profiles: number;
  workbook_rows: number;
  monthly_master_metrics: number;
  workbook_metric_rows: number;
};

export type ImportSummaryRow = {
  sheet: string;
  imported: number;
  updated: number;
  skipped: number;
  reason: string;
};

export type ImportTotals = {
  imported: number;
  updated: number;
  skipped: number;
  facebookFollowers: number;
  instagramFollowers: number;
  totalFollowerGrowth: number;
  aedSpendIngested: number;
};

export type ImportResult = {
  counts: ImportCounts;
  skipped: ImportCounts;
  warnings: string[];
  summary: ImportSummaryRow[];
  totals: ImportTotals;
  reportingYear: number | null;
  alreadyImported?: boolean;
  duplicateInfo?: {
    fileName: string;
    importedAt: string;
    status: string;
    rowCount: number;
    inserted: number;
    updated: number;
    unchanged: number;
    duplicatesPrevented: number;
  };
  fileChecksum?: string | null;
  importId?: number;
};

/* ---------- mappers ---------- */

const SPEND_ALIASES = [
  "amountspentaed",
  "amountspent",
  "spendaed",
  "googlespendaed",
  "metaspendaed",
  "referenceaed",
  "cost",
  "spend",
  "budget",
  "costusd",
  "spendusd",
  "budgetusd",
];

const DATE_ALIASES = [
  "publishtime",
  "videopublishtime",
  "publishedat",
  "postdate",
  "createddate",
  "periodmonth",
  "date",
  "month",
];

export function mapCampaignRows(rows: RawRow[], sheetName = "", reportingYear = WORKBOOK_REPORTING_YEAR, ): Mapped<CampaignRecord> {
  const out: CampaignRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const hasAnyValue = Object.values(row).some((v) => v !== null && v !== undefined && v !== "");
    if (!hasAnyValue) {
      skipped += 1;
      continue;
    }
    const rawName = text(read(row, ["name", "campaignname", "campaign", "campaignnamecode"]));
    const name = rawName || (sheetName ? sheetName : "");
    const code =
      text(read(row, ["code", "campaigncode", "campaignid"])) ||
      (name ? campaignCodeForName(name) : "");
    const start =
      isoDate(read(row, ["startdate", "start", "from", "date", "month", "publishtime"]), reportingYear) ??
      (sheetName ? aggregateDate() : null);
    if (!code || !name || !start) {
      skipped += 1;
      continue;
    }
    const [startYear, startMonth] = start.split("-").map(Number);
    const monthEnd = startYear && startMonth ? new Date(Date.UTC(startYear, startMonth, 0)) : null;
    const end =
      isoDate(read(row, ["enddate", "end", "to"])) ??
      (monthEnd ? isoDate(monthEnd) : null) ??
      start;
    const rawStatus = text(read(row, ["status"])).toLowerCase();
    const status = CAMPAIGN_STATUSES.find((s) => s.toLowerCase() === rawStatus) ?? "Planned";
    const countries = splitList(
      read(row, ["countries", "country", "market", "markets", "countrycode"]),
    )
      .map(countryCode)
      .filter(Boolean);
    const platforms = splitList(read(row, ["platforms", "platform", "channel"]))
      .map(paidPlatform)
      .filter(Boolean);
    const fallbackPlatform = paidPlatformForSheet(sheetName);
    if (fallbackPlatform && platforms.length === 0) platforms.push(fallbackPlatform);
    out.push({
      code,
      name,
      objective: text(read(row, ["objective", "goal"])) || "Leads",
      status,
      start_date: start,
      end_date: end,
      budget: readMoney(row, SPEND_ALIASES),
      countries,
      platforms,
      target_leads: Math.round(number(read(row, ["targetleads", "leadstarget", "target"]))),
      description: text(read(row, ["description", "notes"])) || null,
    });
  }
  return { rows: out, skipped };
}

export function mapChannelRows(rows: RawRow[], sheetName = "", reportingYear = WORKBOOK_REPORTING_YEAR): Mapped<ChannelRecord> {
  const out: ChannelRecord[] = [];
  let skipped = 0;
  const fallbackPlatform = paidPlatformForSheet(sheetName);
  for (const row of rows) {
    const date =
      isoDate(read(row, ["date", "day", "reportdate", "month", "periodmonth", "publishtime"]), reportingYear) ??
      (sheetName ? aggregateDate() : null);
    const campaignRef =
      text(
        read(row, [
          "campaigncode",
          "campaign",
          "campaignname",
          "campaignnamecode",
          "content",
          "videotitle",
        ]),
      ) || (sheetName ? sheetName : "");
    const campaign = campaignRef
      ? /\s/.test(campaignRef)
        ? campaignCodeForName(campaignRef)
        : campaignRef
      : "";
    const country =
      countryCode(
        read(row, ["countrycode", "country", "market", "matchedlocation", "geography"]),
      ) || (sheetName ? "AE" : "");
    const platform =
      paidPlatform(read(row, ["platform", "channel", "network", "source"])) || fallbackPlatform;
    if (!date || !campaign || !country || !platform) {
      skipped += 1;
      continue;
    }
    out.push({
      date,
      campaign_code: campaign,
      country_code: country,
      platform,
      impressions: Math.round(
        number(read(row, ["impressions", "imps", "impr", "views", "engagedviews"])),
      ),
      clicks: Math.round(number(read(row, ["clicks", "clicksall", "allclicks", "linkclicks"]))),
      spend: readMoney(row, SPEND_ALIASES),
      conversions: Math.round(
        number(
          read(row, [
            "conversions",
            "conv",
            "allconv",
            "messagingconversationsstarted",
            "calls",
            "messages",
            "callsplaced",
          ]),
        ),
      ),
      leads: Math.round(number(read(row, ["leads"]))),
      revenue: readMoney(row, [
        "revenue",
        "revenueaed",
        "revenueusd",
        "convvalue",
        "conversionvalue",
        "totalrevenue",
      ]),
    });
  }
  return { rows: out, skipped };
}

export function mapSocialRows(rows: RawRow[], sheetName = "", reportingYear = WORKBOOK_REPORTING_YEAR): Mapped<SocialRecord> {
  const out: SocialRecord[] = [];
  let skipped = 0;
  const fallbackPlatform = socialPlatformForSheet(sheetName);
  for (const row of rows) {
    const platform =
      socialPlatform(read(row, ["platform", "channel", "network", "socialnetwork"])) ||
      fallbackPlatform;
    const content = text(
      read(row, ["videotitle", "caption", "content", "post", "text", "message", "postid"]),
    );
    if (content.toLowerCase() === "total" || !content) {
      skipped += 1;
      continue;
    }
    const published =
      isoDateTime(
        read(row, ["publishedat", "published", "postdate", "date", "createdat", ...DATE_ALIASES]),
        reportingYear,
      ) ?? (sheetName ? aggregateDateTime() : null);
    if (!platform || !published) {
      skipped += 1;
      continue;
    }
    const format = text(read(row, ["format", "type", "posttype", "mediatype"])) || "Image";
    const impressions = Math.round(
      number(read(row, ["impressions", "imps", "views", "engagedviews"])),
    );
    const likes = Math.round(number(read(row, ["likes", "reactions"])));
    const comments = Math.round(number(read(row, ["comments", "commentsadded"])));
    const shares = Math.round(number(read(row, ["shares"])));
    const clicks = Math.round(number(read(row, ["clicks", "clicksall", "linkclicks"])));
    const explicitEngagements = Math.round(
      number(read(row, ["engagements", "engagement", "interactions", "postengagements"])),
    );
    out.push({
      published_at: published,
      platform,
      content,
      format,
      status: text(read(row, ["status"])) || "Published",
      country_code: countryCode(read(row, ["countrycode", "country", "market"])) || null,
      impressions,
      reach: Math.round(number(read(row, ["reach"]))),
      engagements: explicitEngagements || likes + comments + shares + clicks,
      likes,
      comments,
      shares,
      saves: Math.round(number(read(row, ["saves", "saved"]))),
      story_views: /story|stories/i.test(format) ? impressions : 0,
      clicks,
      video_views: Math.round(number(read(row, ["videoviews", "views", "engagedviews", "plays"]))),
    });
  }
  return { rows: out, skipped };
}

const PAGE_URL_ALIASES = ["pagepathandscreenclass", "landingpage", "toppages", "page", "path"];

export function mapWebRows(rows: RawRow[], sheetName = "", reportingYear = WORKBOOK_REPORTING_YEAR): Mapped<WebRecord> {
  const out: WebRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const date =
      isoDate(read(row, ["date", "day", "month", "periodmonth"]), reportingYear) ??
      (sheetName ? aggregateDate() : null);
    const country =
      countryCode(read(row, ["countrycode", "country", "market", "geography"])) ||
      (sheetName ? "AE" : "");
    if (!date || !country) {
      skipped += 1;
      continue;
    }
    const source =
      text(
        read(row, [
          "source",
          "medium",
          "sourcemedium",
          "sessionprimarychannelgroupdefaultchannelgroup",
          "firstuserprimarychannelgroupdefaultchannelgroup",
          "channelgroup",
          "channel",
          "defaultchannelgroup",
          "eventname",
        ]),
      ) ||
      text(read(row, PAGE_URL_ALIASES)) ||
      sheetName ||
      "organic";
    out.push({
      date,
      country_code: country,
      source,
      channel_group:
        text(
          read(row, [
            "channelgroup",
            "channel",
            "defaultchannelgroup",
            "sessionprimarychannelgroupdefaultchannelgroup",
            "firstuserprimarychannelgroupdefaultchannelgroup",
          ]),
        ) || null,
      sessions: Math.round(number(read(row, ["sessions", "engagedsessions"]))),
      users: Math.round(number(read(row, ["users", "totalusers", "activeusers"]))),
      new_users: Math.round(number(read(row, ["newusers"]))),
      pageviews: Math.round(number(read(row, ["pageviews", "views", "engagedviews"]))),
      bounce_rate: fraction(read(row, ["bouncerate"])),
      avg_session_sec: seconds(
        read(row, [
          "avgsessionsec",
          "avgsessionduration",
          "avgsessiondurationsec",
          "averageonlinesessionengagement",
          "averageonlineactiveuserengagementtime",
        ]),
      ),
      conversions: Math.round(number(read(row, ["conversions", "keyevents"]))),
    });
  }
  return { rows: out, skipped };
}

export function mapLeadRows(rows: RawRow[]): Mapped<LeadRecord> {
  const out: LeadRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const fullName = text(
      read(row, ["fullname", "name", "leadname", "contactname", "contact", "query"]),
    );
    const country = countryCode(read(row, ["countrycode", "country", "market"]));
    if (!fullName || !country) {
      skipped += 1;
      continue;
    }
    const created = isoDateTime(
      read(row, ["createdat", "created", "date", "inquirydate", "leaddate", "publishtime"]),
    );
    const campaignName = text(read(row, ["campaignname", "campaign", "whatsappcampaign"]));
    out.push({
      full_name: fullName,
      company: text(read(row, ["company", "companyname", "organisation", "organization"])),
      job_title: text(read(row, ["jobtitle", "title", "designation", "role"])),
      email: text(read(row, ["email", "emailaddress", "mail"])) || "",
      phone: text(read(row, ["phone", "mobile", "phonenumber"])) || null,
      country_code: country,
      industry: text(read(row, ["industry", "sector"])) || "Other",
      source:
        text(read(row, ["source", "leadsource", "channel"])) || campaignName || "Excel import",
      product_id: text(read(row, ["productid", "product", "productcode"])) || null,
      stage: text(read(row, ["stage", "status"])) || "New",
      score: Math.round(number(read(row, ["score", "leadscore"]))),
      deal_value: readMoney(row, [
        "dealvalue",
        "value",
        "amount",
        "referenceaed",
        "cost",
        "budget",
      ]),
      ...(created ? { created_at: created } : {}),
    });
  }
  return { rows: out, skipped };
}

/* ---------- SEO mappers ---------- */

export type SeoSheetKind =
  | "chart"
  | "queries"
  | "pages"
  | "countries"
  | "devices"
  | "appearance"
  | "filters";

/** Recognises the seven Search Console sheets of the master workbook. */
export function seoSheetKind(name: string): SeoSheetKind | null {
  const s = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (/^seo charts?$/.test(s)) return "chart";
  if (/^seo quer(y|ies)$/.test(s)) return "queries";
  if (/^seo pages?$/.test(s)) return "pages";
  if (/^seo countries$/.test(s)) return "countries";
  if (/^seo devices$/.test(s)) return "devices";
  if (/^seo search appearance$/.test(s)) return "appearance";
  if (/^seo filters?$/.test(s)) return "filters";
  return null;
}

export type SeoKeywordImport = {
  keyword: string;
  country_code: string;
  position: number;
  clicks: number;
  impressions: number;
  url: string;
};

export function mapSeoQueryRows(rows: RawRow[]): Mapped<SeoKeywordImport> {
  const out: SeoKeywordImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const keyword = text(read(row, ["topqueries", "topquery", "query", "keyword", "searchquery"]));
    if (!keyword) {
      skipped += 1;
      continue;
    }
    out.push({
      keyword,
      country_code: "AE",
      position: number(read(row, ["position", "avgposition"])),
      clicks: Math.round(number(read(row, ["clicks"]))),
      impressions: Math.round(number(read(row, ["impressions", "impr"]))),
      url: "https://www.prakashpump.com",
    });
  }
  return { rows: out, skipped };
}

export type SeoDailyImport = {
  date: string;
  clicks: number;
  impressions: number;
  position: number;
};

export function mapSeoDailyRows(rows: RawRow[]): Mapped<SeoDailyImport> {
  const out: SeoDailyImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const date = isoDate(read(row, ["date", "day", "month"]));
    if (!date) {
      skipped += 1;
      continue;
    }
    out.push({
      date,
      clicks: Math.round(number(read(row, ["clicks"]))),
      impressions: Math.round(number(read(row, ["impressions", "impr"]))),
      position: number(read(row, ["position", "avgposition"])),
    });
  }
  return { rows: out, skipped };
}

export type SeoMetricImport = {
  dataset: string;
  dimension: string;
  label: string;
  country_code: string | null;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  value: string | null;
};

function seoMetricRow(
  dataset: string,
  dimension: string,
  label: string,
  row: RawRow,
  country: string | null = null,
  value: string | null = null,
): SeoMetricImport {
  return {
    dataset,
    dimension,
    label,
    country_code: country,
    clicks: Math.round(number(read(row, ["clicks"]))),
    impressions: Math.round(number(read(row, ["impressions", "impr"]))),
    ctr: fraction(read(row, ["ctr", "clickthroughrate"])),
    position: number(read(row, ["position", "avgposition"])),
    value,
  };
}

export function mapSeoPageRows(rows: RawRow[]): Mapped<SeoMetricImport> {
  const out: SeoMetricImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const page = text(
      read(row, ["toppages", "toplandingpages", "landingpage", "page", "pagepath", "url"]),
    );
    if (!page) {
      skipped += 1;
      continue;
    }
    out.push(seoMetricRow("seo_pages", "page", page, row, null, page));
  }
  return { rows: out, skipped };
}

export function mapSeoCountryRows(rows: RawRow[]): Mapped<SeoMetricImport> {
  const out: SeoMetricImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const name = text(read(row, ["country", "countries", "market", "location"]));
    if (!name) {
      skipped += 1;
      continue;
    }
    out.push(seoMetricRow("seo_countries", "country", name, row, countryCode(name) || null));
  }
  return { rows: out, skipped };
}

export function mapSeoDeviceRows(rows: RawRow[]): Mapped<SeoMetricImport> {
  const out: SeoMetricImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const device = text(read(row, ["device", "devices"]));
    if (!device) {
      skipped += 1;
      continue;
    }
    out.push(seoMetricRow("seo_devices", "device", device.toLowerCase(), row));
  }
  return { rows: out, skipped };
}

export function mapSeoAppearanceRows(rows: RawRow[]): Mapped<SeoMetricImport> {
  const out: SeoMetricImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const appearance = text(
      read(row, ["searchappearance", "appearance", "feature", "enhancement"]),
    );
    if (!appearance) {
      skipped += 1;
      continue;
    }
    out.push(seoMetricRow("seo_search_appearance", "search_appearance", appearance, row));
  }
  return { rows: out, skipped };
}

export function mapSeoFilterRows(rows: RawRow[]): Mapped<SeoMetricImport> {
  const out: SeoMetricImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const filter = text(read(row, ["filter", "dimension", "name"]));
    if (!filter) {
      skipped += 1;
      continue;
    }
    const value = text(read(row, ["value", "filtervalue", "setting"])) || null;
    out.push({
      dataset: "seo_filters",
      dimension: "filter",
      label: filter,
      country_code: null,
      clicks: 0,
      impressions: 0,
      ctr: 0,
      position: 0,
      value,
    });
  }
  return { rows: out, skipped };
}

/* ---------- social monthly, CRM and CSV inference ---------- */

export type SocialMonthlyImport = {
  platform: string;
  date: string;
  impressions: number;
  clicks: number;
  new_followers: number;
  posts: number;
  page_views: number;
};

/** LinkedIn monthly sheet: posts, impressions, clicks, page views and followers per month. */
export function mapLinkedInMonthlyRows(
  rows: RawRow[],
  reportingYear = WORKBOOK_REPORTING_YEAR,
): Mapped<SocialMonthlyImport> {
  const out: SocialMonthlyImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const rawMonth = text(read(row, ["month", "date"]));
    if (!rawMonth || /^ytd|total/i.test(rawMonth)) {
      skipped += 1;
      continue;
    }
    const date = isoDate(rawMonth, reportingYear);
    if (!date) {
      skipped += 1;
      continue;
    }
    out.push({
      platform: "linkedin",
      date,
      impressions: Math.round(number(read(row, ["impressions", "views"]))),
      clicks: Math.round(number(read(row, ["clicks"]))),
      new_followers: Math.round(number(read(row, ["newfollowers", "followers"]))),
      posts: Math.round(number(read(row, ["posts"]))),
      page_views: Math.round(number(read(row, ["pageviews"]))),
    });
  }
  return { rows: out, skipped };
}

/**
 * WhatsApp campaign rows are delivery metrics, not CRM leads. This function is
 * kept for API compatibility and returns no lead records; the structured
 * workbook metrics table stores the campaign delivery figures instead.
 */
export function mapWhatsAppCampaignLeads(rows: RawRow[]): Mapped<LeadRecord> {
  return { rows: [], skipped: rows.length, skippedReasons: rows.map(() => "WhatsApp delivery metrics are not CRM leads") };
}

/** True for the Monthly master sheet with paid spend by month. */
export function isMonthlyMasterSheet(name: string): boolean {
  return /^monthly master$/i.test(name.trim());
}

/** Guess a sheet name from headers, so a single-sheet CSV still maps. */
export function inferCsvSheetName(rows: RawRow[]): string | null {
  const first = rows[0];
  if (!first) return null;
  const keys = new Set(Object.keys(first).map(normKey));
  const has = (...names: string[]) => names.some((n) => keys.has(normKey(n)));
  if (has("Campaign Name") && has("Contacts") && has("Seen Count")) return "WhatsApp campaigns";
  if (has("Expense") && has("Category") && has("Total AED")) return "Expenses";
  if (has("Month") && has("Google spend AED")) return "Monthly master";
  if (has("Top queries") && has("Clicks") && has("Impressions")) return "SEO Queries";
  if (has("Date") && has("Clicks") && has("Impressions") && has("Position")) return "SEO Chart";
  if (has("Top pages") && has("Clicks") && has("Impressions")) return "SEO Pages";
  if (has("Search Appearance") && has("Clicks")) return "SEO Search appearance";
  if (has("Device") && has("Clicks") && has("Impressions")) return "SEO Devices";
  if (has("Country") && has("Clicks") && has("Impressions")) return "SEO Countries";
  if (has("Filter") && has("Value")) return "SEO Filters";
  if (has("Post ID") && has("Publish time") && has("Post type")) return "Instagram content";
  if (has("Month") && has("Posts") && has("New followers")) return "LinkedIn monthly";
  if (has("Company") && has("Followers") && has("New followers")) return "LinkedIn competitors";
  if (has("Business name") && has("Profile views")) return "Business profiles";
  if (has("Landing page") && has("Sessions")) return "GA4 landing";
  if (has("Session primary channel group") || has("Session source / medium")) return "GA4 channels";
  if (has("Campaign name") && has("Amount spent (AED)")) return "Meta campaigns";
  if (has("Campaign") && has("Cost") && has("Impr.")) return "Google campaigns";
  if (has("Month") && has("Spend AED") && has("Conversions")) return "Google monthly";
  if (has("Month") && has("Spend AED") && has("Messages")) return "Meta monthly";
  if (has("Month") && has("Billed INR")) return "Boost billing";
  return null;
}

/* ---------- Expenses ---------- */

export type ExpenseImport = {
  expense: string;
  category: string;
  currency: string;
  unit_amount: number;
  occurrences: number;
  basis: string | null;
  fx_to_aed: number;
  total_aed: number | null;
};

export type ExpenseMonthlyImport = {
  month: string;
  google_ads_aed: number;
  meta_ads_aed: number;
  boost_aed: number;
  paid_spend_aed: number;
  total_publications: number;
};

/** Monthly master rows: paid media spend by month for month/quarter views. */
export function mapExpenseMonthlyRows(rows: RawRow[]): Mapped<ExpenseMonthlyImport> {
  const out: ExpenseMonthlyImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const rawMonth = text(read(row, ["month", "date"]));
    if (!rawMonth || /^ytd|total/i.test(rawMonth)) {
      skipped += 1;
      continue;
    }
    const month = isoDate(read(row, ["month", "date"]));
    if (!month) {
      skipped += 1;
      continue;
    }
    const google = readMoney(row, ["googlespendaed", "googlespend", "googleadsaed"]);
    const meta = readMoney(row, ["metaspendaed", "metaspend", "metaadsaed"]);
    const boost = readMoney(row, ["boostaed", "boost", "boostinraed"]);
    const paid = readMoney(row, ["paidspendaed", "paidspend", "totalspendaed"]);
    if (!google && !meta && !boost && !paid) {
      skipped += 1;
      continue;
    }
    out.push({
      month,
      google_ads_aed: Math.round(google * 100) / 100,
      meta_ads_aed: Math.round(meta * 100) / 100,
      boost_aed: Math.round(boost * 100) / 100,
      paid_spend_aed: Math.round((paid || google + meta + boost) * 100) / 100,
      total_publications: Math.round(number(read(row, ["totalpublications", "publications"]))),
    });
  }
  return { rows: out, skipped };
}

/** True for the master workbook Expenses sheet. */
export function isExpenseSheet(name: string): boolean {
  return /^expenses?$/i.test(name.trim());
}

/** One row per expense line; the sheet's TOTAL RECORDED row is skipped. */
export function mapExpenseRows(rows: RawRow[]): Mapped<ExpenseImport> {
  const out: ExpenseImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const expense = text(read(row, ["expense", "expenseitem", "item", "name"]));
    if (!expense || /^total/i.test(expense)) {
      skipped += 1;
      continue;
    }
    const currency = (text(read(row, ["currency", "curr"])) || "AED").toUpperCase();
    const unitAmount = number(read(row, ["unitamount", "unitcost", "amount"]));
    const occurrences = Math.round(number(read(row, ["occurrences", "occurrence", "count", "qty"])));
    const fxHit = findField(row, ["fxtoaed", "fxrate", "fx", "rate"]);
    const fx = fxHit ? number(fxHit.value, 1) : currency === "AED" ? 1 : 0;
    const totalHit = findField(row, ["totalaed", "total", "amountaed"]);
    const totalAed = totalHit
      ? number(totalHit.value)
      : unitAmount && occurrences && fx
        ? Math.round(unitAmount * occurrences * fx * 100) / 100
        : null;
    out.push({
      expense,
      category: text(read(row, ["category", "type", "group"])) || "Other",
      currency,
      unit_amount: unitAmount,
      occurrences,
      basis: text(read(row, ["basis", "note", "notes"])) || null,
      fx_to_aed: fx,
      total_aed: totalAed,
    });
  }
  return { rows: out, skipped };
}

/* ---------- Competitor and web page mappers ---------- */

export type CompetitorImport = {
  name: string;
  followers: number;
  new_followers: number;
  posts: number;
  reactions: number;
  comments: number;
};

export function mapCompetitorRows(rows: RawRow[]): Mapped<CompetitorImport> {
  const out: CompetitorImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const name = text(read(row, ["company", "name", "competitor", "account"]));
    if (!name || name.toLowerCase() === "total") {
      skipped += 1;
      continue;
    }
    out.push({
      name,
      followers: Math.round(number(read(row, ["followers", "followerscount"]))),
      new_followers: Math.round(number(read(row, ["newfollowers", "newfollowerscount"]))),
      posts: Math.round(number(read(row, ["posts"]))),
      reactions: Math.round(number(read(row, ["reactions", "likes"]))),
      comments: Math.round(number(read(row, ["comments"]))),
    });
  }
  return { rows: out, skipped };
}

export type BusinessProfileImport = {
  name: string;
  profile_views: number;
  search_views: number;
  maps_views: number;
  calls: number;
  directions: number;
  website_clicks: number;
};

export function mapBusinessProfileRows(rows: RawRow[]): Mapped<BusinessProfileImport> {
  const out: BusinessProfileImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const name = text(read(row, ["businessname", "name", "profile", "business"]));
    if (!name) {
      skipped += 1;
      continue;
    }
    out.push({
      name,
      profile_views: Math.round(number(read(row, ["profileviews", "views"]))),
      search_views: Math.round(number(read(row, ["searchviews"]))),
      maps_views: Math.round(number(read(row, ["mapsviews"]))),
      calls: Math.round(number(read(row, ["calls"]))),
      directions: Math.round(number(read(row, ["directions"]))),
      website_clicks: Math.round(number(read(row, ["websiteclicks", "clicks"]))),
    });
  }
  return { rows: out, skipped };
}

export type WebPageImport = {
  path: string;
  title: string;
  pageviews: number;
  unique_views: number;
  avg_time_sec: number;
  conversions: number;
};

export function mapWebPageRows(rows: RawRow[]): Mapped<WebPageImport> {
  const out: WebPageImport[] = [];
  let skipped = 0;
  for (const row of rows) {
    const path = text(
      read(row, [
        "landingpage",
        "landingpagepath",
        "pagepathandscreenclass",
        "page",
        "pagepath",
        "path",
        "toppages",
      ]),
    );
    if (!path) {
      skipped += 1;
      continue;
    }
    out.push({
      path: path.slice(0, 500),
      title: path,
      pageviews: Math.round(number(read(row, ["sessions", "pageviews", "views"]))),
      unique_views: Math.round(number(read(row, ["activeusers", "users", "uniqueviews"]))),
      avg_time_sec: seconds(
        read(row, [
          "averageonlinesessionengagement",
          "avgsessionsec",
          "avgsessionduration",
          "engagementtime",
        ]),
      ),
      conversions: Math.round(number(read(row, ["keyevents", "conversions"]))),
    });
  }
  return { rows: out, skipped };
}

/* ---------- 46-sheet workbook registry ---------- */

export type WorkbookSheetSpec = {
  name: string;
  module: string;
  /** Dedicated structured destination, when one exists. */
  destination: string;
};

/** Every sheet in the attached master workbook, in workbook order. */
export const WORKBOOK_SHEET_SPECS: WorkbookSheetSpec[] = [
  { name: "Expenses", module: "expenses", destination: "expenses" },
  { name: "Monthly master", module: "expenses", destination: "monthly_master_metrics" },
  { name: "Boost billing", module: "expenses", destination: "workbook_metric_rows" },
  { name: "Google monthly", module: "ads", destination: "channel_daily_metrics" },
  { name: "Meta monthly", module: "ads", destination: "channel_daily_metrics" },
  { name: "Google campaigns", module: "ads", destination: "campaigns+channel_daily_metrics" },
  { name: "Google campaign types", module: "ads", destination: "workbook_metric_rows" },
  { name: "Google countries", module: "ads", destination: "channel_daily_metrics" },
  { name: "Google ad types", module: "ads", destination: "workbook_metric_rows" },
  { name: "Google asset groups", module: "ads", destination: "workbook_metric_rows" },
  { name: "Google conversion actions", module: "ads", destination: "workbook_metric_rows" },
  { name: "Meta campaigns", module: "ads", destination: "campaigns+channel_daily_metrics" },
  { name: "Meta countries", module: "ads", destination: "channel_daily_metrics" },
  { name: "Meta platforms", module: "ads", destination: "workbook_metric_rows" },
  { name: "Meta gender", module: "ads", destination: "workbook_metric_rows" },
  { name: "Meta age", module: "ads", destination: "workbook_metric_rows" },
  { name: "Meta objectives", module: "ads", destination: "workbook_metric_rows" },
  { name: "Facebook content types", module: "social", destination: "workbook_metric_rows" },
  { name: "Facebook content", module: "social", destination: "social_posts" },
  { name: "Instagram content types", module: "social", destination: "workbook_metric_rows" },
  { name: "Instagram content", module: "social", destination: "social_posts" },
  { name: "Stories content types", module: "social", destination: "workbook_metric_rows" },
  { name: "Stories content", module: "social", destination: "social_posts" },
  { name: "YouTube content", module: "social", destination: "social_posts" },
  { name: "YouTube geography", module: "social", destination: "workbook_metric_rows" },
  { name: "YouTube traffic", module: "social", destination: "workbook_metric_rows" },
  { name: "YouTube formats", module: "social", destination: "workbook_metric_rows" },
  { name: "GA4 channels", module: "web", destination: "workbook_metric_rows" },
  { name: "GA4 sources", module: "web", destination: "workbook_metric_rows" },
  { name: "GA4 acquisition", module: "web", destination: "workbook_metric_rows" },
  { name: "GA4 pages", module: "web", destination: "web_pages" },
  { name: "GA4 age gender", module: "web", destination: "workbook_metric_rows" },
  { name: "GA4 countries", module: "web", destination: "workbook_metric_rows" },
  { name: "GA4 events", module: "web", destination: "workbook_metric_rows" },
  { name: "GA4 landing", module: "web", destination: "web_pages" },
  { name: "SEO Chart", module: "web", destination: "seo_search_daily" },
  { name: "SEO Queries", module: "web", destination: "seo_keywords" },
  { name: "SEO Pages", module: "web", destination: "seo_workbook_metrics" },
  { name: "SEO Countries", module: "web", destination: "seo_workbook_metrics" },
  { name: "SEO Devices", module: "web", destination: "seo_workbook_metrics" },
  { name: "SEO Search appearance", module: "web", destination: "seo_workbook_metrics" },
  { name: "SEO Filters", module: "web", destination: "seo_workbook_metrics" },
  { name: "Business profiles", module: "social", destination: "workbook_metric_rows" },
  { name: "WhatsApp campaigns", module: "campaigns", destination: "workbook_metric_rows" },
  { name: "LinkedIn monthly", module: "social", destination: "social_account_daily" },
  { name: "LinkedIn competitors", module: "competitors", destination: "competitor_monthly+workbook_metric_rows" },
];

const SHEET_SPEC_BY_KEY = new Map(
  WORKBOOK_SHEET_SPECS.map((spec) => [spec.name.trim().toLowerCase(), spec]),
);

export function sheetSpec(name: string): WorkbookSheetSpec | null {
  return SHEET_SPEC_BY_KEY.get(name.trim().toLowerCase()) ?? null;
}

export function sheetModule(name: string): string {
  const spec = sheetSpec(name);
  if (spec) return spec.module;
  const category = classifySheet(name);
  if (category === "campaigns") return "ads";
  if (category === "social") return "social";
  if (category === "web" || category === "keywords") return "web";
  if (category === "competitors") return "competitors";
  if (category === "leads") return "crm";
  if (category === "summary") return "expenses";
  return "reports";
}

/** Sheets whose rows are individual posts that can also fill social_posts. */
export function isSocialContentSheet(name: string): boolean {
  return /^(facebook content|instagram content|stories content|youtube content)$/i.test(name.trim());
}

/** Sheets that hold campaign-level rows suitable for campaigns/channel tables. */
export function isCampaignMetricSheet(name: string): boolean {
  return /^(google monthly|meta monthly|google campaigns|meta campaigns|google countries|meta countries)$/i.test(
    name.trim(),
  );
}

/** Unique years present in workbook cells (never the system date). */
export function detectReportingYear(sheets: RawSheet[]): number | null {
  const counts = new Map<number, number>();
  for (const sheet of sheets) {
    for (const row of sheet.rows) {
      for (const value of Object.values(row)) {
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
          const y = value.getUTCFullYear();
          if (y >= 2000 && y <= 2100) counts.set(y, (counts.get(y) ?? 0) + 1);
          continue;
        }
        const s = text(value);
        if (!s) continue;
        for (const match of s.matchAll(/\b(20\d{2})\b/g)) {
          const y = Number(match[1]);
          if (y >= 2000 && y <= 2100) counts.set(y, (counts.get(y) ?? 0) + 1);
        }
      }
    }
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const [year, count] of counts) {
    if (count > bestCount || (count === bestCount && best !== null && year > best)) {
      best = year;
      bestCount = count;
    }
  }
  return best;
}

/** Latest real date found in the workbook, or null. */
export function detectReportingEndDate(sheets: RawSheet[], reportingYear: number | null): string | null {
  let latest: string | null = null;
  for (const sheet of sheets) {
    for (const row of sheet.rows) {
      for (const [key, value] of Object.entries(row)) {
        if (!/(date|day|month|period|publish|created)/i.test(key)) continue;
        const d = isoDate(value, reportingYear ?? WORKBOOK_REPORTING_YEAR);
        if (d && !isUnknownDate(d) && (!latest || d > latest)) latest = d;
      }
    }
  }
  return latest;
}

/* ---------- Monthly master: all 27 fields ---------- */

export type MonthlyMasterImport = {
  month: string | null;
  reporting_year: number | null;
  month_number: number;
  month_name: string;
  google_spend_aed: number;
  meta_spend_aed: number;
  boost_inr: number;
  boost_aed: number;
  paid_spend_aed: number;
  total_publications: number;
  google_impressions: number;
  meta_impressions: number;
  google_clicks: number;
  meta_link_clicks: number;
  fb_views: number;
  ig_views: number;
  yt_views: number;
  fb_follows: number;
  ig_follows: number;
  fb_posts: number;
  ig_posts: number;
  ig_stories: number;
  yt_uploads: number;
  linkedin_posts: number;
  seo_clicks: number;
  seo_impressions: number;
  wa_campaigns: number;
  wa_targeted: number;
  wa_delivered: number;
  wa_read: number;
};

const MONTHLY_MASTER_FIELDS: { key: keyof Omit<MonthlyMasterImport, "month" | "reporting_year" | "month_number" | "month_name">; aliases: string[]; integer?: boolean }[] = [
  { key: "google_spend_aed", aliases: ["googlespendaed", "googlespend", "googleadsaed"] },
  { key: "meta_spend_aed", aliases: ["metaspendaed", "metaspend", "metaadsaed"] },
  { key: "boost_inr", aliases: ["boostinr"] },
  { key: "boost_aed", aliases: ["boostaed", "boost"] },
  { key: "paid_spend_aed", aliases: ["paidspendaed", "paidspend", "totalspendaed"] },
  { key: "total_publications", aliases: ["totalpublications", "publications"], integer: true },
  { key: "google_impressions", aliases: ["googleimpressions"], integer: true },
  { key: "meta_impressions", aliases: ["metaimpressions"], integer: true },
  { key: "google_clicks", aliases: ["googleclicks"], integer: true },
  { key: "meta_link_clicks", aliases: ["metalinkclicks", "linkclicks"], integer: true },
  { key: "fb_views", aliases: ["fbviews", "facebookviews"], integer: true },
  { key: "ig_views", aliases: ["igviews", "instagramviews"], integer: true },
  { key: "yt_views", aliases: ["ytviews", "youtubeviews"], integer: true },
  { key: "fb_follows", aliases: ["fbfollows", "facebookfollows"], integer: true },
  { key: "ig_follows", aliases: ["igfollows", "instagramfollows"], integer: true },
  { key: "fb_posts", aliases: ["fbposts", "facebookposts"], integer: true },
  { key: "ig_posts", aliases: ["igposts", "instagramposts"], integer: true },
  { key: "ig_stories", aliases: ["igstories", "instagramstories"], integer: true },
  { key: "yt_uploads", aliases: ["ytuploads", "youtubeuploads"], integer: true },
  { key: "linkedin_posts", aliases: ["linkedinposts"], integer: true },
  { key: "seo_clicks", aliases: ["seoclicks"], integer: true },
  { key: "seo_impressions", aliases: ["seoimpressions"], integer: true },
  { key: "wa_campaigns", aliases: ["wacampaigns"], integer: true },
  { key: "wa_targeted", aliases: ["watargeted"], integer: true },
  { key: "wa_delivered", aliases: ["wadelivered"], integer: true },
  { key: "wa_read", aliases: ["waread"], integer: true },
];

/** Monthly master sheet: all 27 fields, one row per real month. YTD is skipped. */
export function mapMonthlyMasterRows(
  rows: RawRow[],
  options: { reportingYear?: number | null } = {},
): Mapped<MonthlyMasterImport> {
  const out: MonthlyMasterImport[] = [];
  const skippedReasons: string[] = [];
  let skipped = 0;
  for (const row of rows) {
    const hasAnyValue = Object.values(row).some((v) => v !== null && v !== undefined && String(v).trim() !== "");
    if (!hasAnyValue) {
      skipped += 1;
      skippedReasons.push("empty row");
      continue;
    }
    const rawMonth = text(read(row, ["month", "date"]));
    if (!rawMonth) {
      skipped += 1;
      skippedReasons.push("month is missing");
      continue;
    }
    if (/^(ytd|total|grand total)/i.test(rawMonth)) {
      skipped += 1;
      skippedReasons.push(`YTD total row skipped: ${rawMonth}`);
      continue;
    }
    const num = monthNumber(rawMonth);
    if (!num) {
      skipped += 1;
      skippedReasons.push(`unrecognised month: ${rawMonth}`);
      continue;
    }
    const explicitYear = Number(rawMonth.match(/\b(20\d{2})\b/)?.[1]) || null;
    const reportingYear = explicitYear ?? options.reportingYear ?? null;
    const month = reportingYear
      ? `${reportingYear}-${String(num).padStart(2, "0")}-01`
      : null;

    const values = {} as Record<string, number>;
    let hasMetric = false;
    for (const field of MONTHLY_MASTER_FIELDS) {
      const raw = read(row, field.aliases);
      const n = number(raw);
      if (n !== 0) hasMetric = true;
      values[field.key] = field.integer ? Math.round(n) : Math.round(n * 100) / 100;
    }
    if (!hasMetric) {
      skipped += 1;
      skippedReasons.push(`no metrics for ${rawMonth}`);
      continue;
    }
    out.push({
      month,
      reporting_year: reportingYear,
      month_number: num,
      month_name: rawMonth.slice(0, 3).toUpperCase(),
      ...(values as Omit<MonthlyMasterImport, "month" | "reporting_year" | "month_number" | "month_name">),
    });
  }
  return { rows: out, skipped, skippedReasons };
}

/* ---------- Normalised per-sheet workbook metrics ---------- */

export type WorkbookMetricImport = {
  sheet_name: string;
  module: string;
  period_month: string | null;
  reporting_year: number | null;
  row_key: string;
  dimensions: Record<string, unknown>;
  metrics: Record<string, number>;
  source_row: RawRow;
};

const DATE_COLUMN_ALIASES = [
  "date",
  "day",
  "month",
  "periodmonth",
  "publishtime",
  "createddate",
  "videopublishtime",
];

/** True when a cell holds a numeric metric that should be kept as a number. */
function isNumericMetric(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string") return false;
  const s = value.trim();
  if (!s || /^\d{4}-\d{2}-\d{2}/.test(s)) return false;
  if (/^[A-Za-z]{3,9}(?:[\s-]+\d{4})?$/.test(s)) return false;
  return /^-?[\d,]+(?:\.\d+)?%?$/.test(s);
}

/**
 * Map one workbook sheet row into a dimension/metric record. Every meaningful
 * column is retained; numeric columns go to metrics and text columns to
 * dimensions. The row key is deterministic so re-import updates the same row.
 */
export function mapWorkbookMetricRows(
  sheetName: string,
  rows: RawRow[],
  options: { reportingYear?: number | null } = {},
): Mapped<WorkbookMetricImport> {
  const out: WorkbookMetricImport[] = [];
  const seenKeys = new Map<string, number>();
  let skipped = 0;
  const skippedReasons: string[] = [];
  const module = sheetModule(sheetName);

  rows.forEach((row, index) => {
    const hasAnyValue = Object.values(row).some(
      (v) => v !== null && v !== undefined && String(v).trim() !== "",
    );
    if (!hasAnyValue) {
      skipped += 1;
      skippedReasons.push("empty row");
      return;
    }
    const dimensions: Record<string, unknown> = {};
    const metrics: Record<string, number> = {};
    for (const [key, value] of Object.entries(row)) {
      if (value === null || value === undefined || String(value).trim() === "") continue;
      if (isNumericMetric(value)) {
        const cleaned = String(value).replace(/[%,]/g, "");
        const n = Number(cleaned);
        metrics[key] = Number.isFinite(n) ? n : number(value);
      } else {
        dimensions[key] = value instanceof Date ? value.toISOString() : value;
      }
    }
    const allValuesBlank = Object.keys(dimensions).length === 0 && Object.keys(metrics).length === 0;
    if (allValuesBlank) {
      skipped += 1;
      skippedReasons.push("no meaningful values");
      return;
    }
    const periodMonth = isoDate(
      read(row, DATE_COLUMN_ALIASES),
      options.reportingYear ?? WORKBOOK_REPORTING_YEAR,
    );
    const safePeriod = periodMonth && !isUnknownDate(periodMonth) ? periodMonth : null;
    const yearFromPeriod = safePeriod ? Number(safePeriod.slice(0, 4)) : null;

    const dimKey = Object.entries(dimensions)
      .map(([k, v]) => `${normKey(k)}=${text(v)}`)
      .sort()
      .join("|");
    const baseKey = dimKey || `row_${index}`;
    const count = seenKeys.get(baseKey) ?? 0;
    seenKeys.set(baseKey, count + 1);
    const rowKey = count === 0 ? baseKey : `${baseKey}#${count + 1}`;

    out.push({
      sheet_name: sheetName,
      module,
      period_month: safePeriod,
      reporting_year: yearFromPeriod ?? options.reportingYear ?? null,
      row_key: rowKey.slice(0, 500),
      dimensions,
      metrics,
      source_row: row,
    });
  });
  return { rows: out, skipped, skippedReasons };
}

/* ---------- pre-flight inspection ---------- */

export type PreflightLine = {
  sheet: string;
  category: SheetCategory;
  label: string;
  total: number;
  ready: number;
  skipped: number;
  imported: boolean;
};

export type Preflight = {
  lines: PreflightLine[];
  readyCount: number;
  warnings: string[];
  ready: boolean;
};

/** Count what each sheet will write, without touching the database. */
export function inspectSheets(sheets: RawSheet[]): Preflight {
  const lines: PreflightLine[] = [];
  const warnings: string[] = [];
  let readyCount = 0;

  for (const sheet of sheets) {
    const category = classifySheet(sheet.name);
    const total = sheet.rows.length;
    const imported = SHEET_CATEGORIES.find((c) => c.id === category)?.imported === true;
    const ready = imported ? total : 0;
    readyCount += ready;
    lines.push({
      sheet: sheet.name,
      category,
      label: categoryLabel(category),
      total,
      ready,
      skipped: imported ? 0 : total,
      imported,
    });

    if (category === "unknown") {
      warnings.push(
        `Sheet "${sheet.name}" has an unrecognised format. It will be stored in the workbook dataset only.`,
      );
    } else if (category === "keywords" && !seoSheetKind(sheet.name)) {
      warnings.push(
        `Sheet "${sheet.name}" (Search Keywords) is stored in the workbook dataset and mapped to SEO tables where possible.`,
      );
    }
  }

  if (readyCount === 0)
    warnings.push("No importable rows were found. Check the sheet names and headers.");

  return { lines, readyCount, warnings, ready: readyCount > 0 };
}

/** Find the real header row; skips title and note rows at the top of a sheet. */
export function detectHeaderRow(matrix: unknown[][]): number {
  let best = -1;
  let bestScore = 0;
  const limit = Math.min(matrix.length, 30);
  for (let i = 0; i < limit; i += 1) {
    const row = matrix[i] ?? [];
    const texts = row.map((v) => text(v)).filter(Boolean);
    if (texts.length < 2) continue;
    const unique = new Set(texts.map((t) => t.toLowerCase())).size;
    const nonNumeric = texts.filter((t) => Number.isNaN(Number(t))).length;
    const next = matrix[i + 1] ?? [];
    const hasNext = next.some((v) => v !== null && v !== undefined && String(v).trim() !== "");
    const score = unique + Math.min(nonNumeric, 8) * 0.5;
    if (unique >= 2 && hasNext && score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}

/** Read a workbook in the browser: one entry per sheet, rows as header-keyed objects. */
export async function readWorkbookSheets(buffer: ArrayBuffer): Promise<RawSheet[]> {
  const XLSX = await import("xlsx");
  const book = XLSX.read(buffer, { type: "array", cellDates: true });
  return book.SheetNames.map((name) => {
    const sheet = book.Sheets[name];
    if (!sheet) return { name, rows: [] };
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: null,
      blankrows: false,
    });
    const headerIndex = detectHeaderRow(matrix);
    if (headerIndex < 0) return { name, rows: [] };
    const headerRow = matrix[headerIndex] ?? [];
    const headers = headerRow.map((h, i) => text(h) || `Column ${i + 1}`);
    const rows: RawRow[] = [];
    for (let r = headerIndex + 1; r < matrix.length; r += 1) {
      const values = matrix[r] ?? [];
      if (!values.some((v) => v !== null && v !== undefined && String(v).trim() !== "")) continue;
      const row: RawRow = {};
      let hasValue = false;
      headers.forEach((header, i) => {
        let key = header;
        if (key in row) key = `${header} (${i + 1})`;
        const value = values[i] ?? null;
        if (value !== null && String(value).trim() !== "") hasValue = true;
        row[key] = value;
      });
      if (hasValue) rows.push(row);
    }
    return { name, rows };
  });
}
