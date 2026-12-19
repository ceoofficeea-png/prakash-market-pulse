import type { Database } from "@/integrations/supabase/types";
import { CAMPAIGN_STATUSES } from "@/lib/format";

type Tables = Database["public"]["Tables"];
type InsertOf<T extends keyof Tables> = Tables[T]["Insert"];

export type RawRow = Record<string, unknown>;
export type RawSheet = { name: string; rows: RawRow[] };

export type SheetCategory = "campaigns" | "social" | "web" | "keywords" | "leads" | "unknown";

/** The five workbook areas the inspector reports. */
export const SHEET_CATEGORIES: {
  id: Exclude<SheetCategory, "unknown">;
  label: string;
  target: string;
  imported: boolean;
}[] = [
  {
    id: "campaigns",
    label: "Paid Campaigns (Google & Meta Ads)",
    target: "campaigns + channel_daily_metrics",
    imported: true,
  },
  {
    id: "social",
    label: "Social Media Posts (FB, Instagram, YouTube)",
    target: "social_posts",
    imported: true,
  },
  {
    id: "web",
    label: "GA4 Web Traffic & Landing Pages",
    target: "web_daily_metrics",
    imported: true,
  },
  {
    id: "keywords",
    label: "Search Keywords (GSC)",
    target: "seo_keywords",
    imported: false,
  },
  {
    id: "leads",
    label: "CRM Leads / Inquiries",
    target: "leads",
    imported: true,
  },
];

export const categoryLabel = (id: SheetCategory) =>
  SHEET_CATEGORIES.find((c) => c.id === id)?.label ?? "Unrecognised sheet";

/** Guess what a sheet holds from its name. Order matters: keywords before web. */
export function classifySheet(name: string): SheetCategory {
  const n = name.toLowerCase();
  if (/(keyword|search|gsc|seo|query|serp)/.test(n)) return "keywords";
  if (/(social|instagram|facebook|youtube|linkedin|twitter|post)/.test(n)) return "social";
  // Word bounds keep "leads" from matching "ads".
  if (/(campaign|google\s*ads|meta\s*ads|\bpaid\b|\bads\b|channel)/.test(n)) return "campaigns";
  if (/(ga4|web|traffic|landing|session|analytics|website)/.test(n)) return "web";
  if (/(lead|crm|inquir|enquir|contact|pipeline)/.test(n)) return "leads";
  return "unknown";
}

/* ---------- cell helpers ---------- */

const normKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function read(row: RawRow, aliases: string[]): unknown {
  const keys = Object.keys(row);
  for (const alias of aliases) {
    for (const key of keys) {
      if (normKey(key) !== alias) continue;
      const value = row[key];
      if (value !== null && value !== undefined && value !== "") return value;
    }
  }
  return null;
}

const text = (value: unknown): string => (value == null ? "" : String(value).trim());

function number(value: unknown, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  const cleaned = String(value ?? "").replace(/[^0-9.-]/g, "");
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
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

function isoDate(value: unknown): string | null {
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
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function isoDateTime(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "number" && value > 0) {
    const d = new Date(Math.round((value - 25569) * 86_400_000));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = text(value);
  if (!s) return null;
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
  clicks: number;
  video_views: number;
};

export type WebRecord = InsertOf<"web_daily_metrics">;
export type LeadRecord = InsertOf<"leads">;

export type Mapped<T> = { rows: T[]; skipped: number };

/** Rows written per table by one import, and the rows left out. */
export type ImportCounts = {
  campaigns: number;
  channel_daily_metrics: number;
  social_posts: number;
  web_daily_metrics: number;
  leads: number;
};

export type ImportResult = {
  counts: ImportCounts;
  skipped: ImportCounts;
  warnings: string[];
};

/* ---------- mappers ---------- */

export function mapCampaignRows(rows: RawRow[]): Mapped<CampaignRecord> {
  const out: CampaignRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const code = text(read(row, ["code", "campaigncode", "campaignid"]));
    const name = text(read(row, ["name", "campaignname", "campaign"]));
    const start = isoDate(read(row, ["startdate", "start", "from", "date"]));
    if (!code || !name || !start) {
      skipped += 1;
      continue;
    }
    const end = isoDate(read(row, ["enddate", "end", "to"])) ?? start;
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
    out.push({
      code,
      name,
      objective: text(read(row, ["objective", "goal"])) || "Leads",
      status,
      start_date: start,
      end_date: end,
      budget: number(read(row, ["budget", "spend", "cost"])),
      countries,
      platforms,
      target_leads: Math.round(number(read(row, ["targetleads", "leadstarget", "target"]))),
      description: text(read(row, ["description", "notes"])) || null,
    });
  }
  return { rows: out, skipped };
}

export function mapChannelRows(rows: RawRow[]): Mapped<ChannelRecord> {
  const out: ChannelRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const date = isoDate(read(row, ["date", "day", "reportdate"]));
    const campaign = text(
      read(row, ["campaigncode", "campaign", "campaignname", "campaignnamecode"]),
    );
    const country = countryCode(read(row, ["countrycode", "country", "market"]));
    const platform = paidPlatform(read(row, ["platform", "channel", "network", "source"]));
    if (!date || !campaign || !country || !platform) {
      skipped += 1;
      continue;
    }
    out.push({
      date,
      campaign_code: campaign,
      country_code: country,
      platform,
      impressions: Math.round(number(read(row, ["impressions", "imps"]))),
      clicks: Math.round(number(read(row, ["clicks"]))),
      spend: number(read(row, ["spend", "cost", "costusd"])),
      conversions: Math.round(number(read(row, ["conversions", "conv"]))),
      leads: Math.round(number(read(row, ["leads"]))),
      revenue: number(read(row, ["revenue", "revenueusd"])),
    });
  }
  return { rows: out, skipped };
}

export function mapSocialRows(rows: RawRow[]): Mapped<SocialRecord> {
  const out: SocialRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const platform = socialPlatform(read(row, ["platform", "channel", "network", "socialnetwork"]));
    const published = isoDateTime(
      read(row, ["publishedat", "published", "postdate", "date", "createdat"]),
    );
    if (!platform || !published) {
      skipped += 1;
      continue;
    }
    out.push({
      published_at: published,
      platform,
      content: text(read(row, ["content", "caption", "post", "text", "message"])),
      format: text(read(row, ["format", "type", "mediatype"])) || "Image",
      status: text(read(row, ["status"])) || "Published",
      country_code: countryCode(read(row, ["countrycode", "country", "market"])) || null,
      impressions: Math.round(number(read(row, ["impressions", "imps"]))),
      reach: Math.round(number(read(row, ["reach"]))),
      engagements: Math.round(number(read(row, ["engagements", "engagement", "interactions"]))),
      likes: Math.round(number(read(row, ["likes"]))),
      comments: Math.round(number(read(row, ["comments"]))),
      shares: Math.round(number(read(row, ["shares"]))),
      clicks: Math.round(number(read(row, ["clicks", "linkclicks"]))),
      video_views: Math.round(number(read(row, ["videoviews", "views", "plays"]))),
    });
  }
  return { rows: out, skipped };
}

export function mapWebRows(rows: RawRow[]): Mapped<WebRecord> {
  const out: WebRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const date = isoDate(read(row, ["date", "day"]));
    const country = countryCode(read(row, ["countrycode", "country", "market"]));
    if (!date || !country) {
      skipped += 1;
      continue;
    }
    out.push({
      date,
      country_code: country,
      source: text(read(row, ["source", "medium", "sourcemedium"])) || "organic",
      channel_group: text(read(row, ["channelgroup", "channel", "defaultchannelgroup"])) || null,
      sessions: Math.round(number(read(row, ["sessions"]))),
      users: Math.round(number(read(row, ["users", "totalusers"]))),
      new_users: Math.round(number(read(row, ["newusers"]))),
      pageviews: Math.round(number(read(row, ["pageviews", "views"]))),
      bounce_rate: fraction(read(row, ["bouncerate"])),
      avg_session_sec: seconds(
        read(row, ["avgsessionsec", "avgsessionduration", "avgsessiondurationsec"]),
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
    const fullName = text(read(row, ["fullname", "name", "leadname", "contactname", "contact"]));
    const country = countryCode(read(row, ["countrycode", "country", "market"]));
    if (!fullName || !country) {
      skipped += 1;
      continue;
    }
    const created = isoDateTime(
      read(row, ["createdat", "created", "date", "inquirydate", "leaddate"]),
    );
    out.push({
      full_name: fullName,
      company: text(read(row, ["company", "companyname", "organisation", "organization"])),
      job_title: text(read(row, ["jobtitle", "title", "designation", "role"])),
      email: text(read(row, ["email", "emailaddress", "mail"])),
      phone: text(read(row, ["phone", "mobile", "phonenumber"])) || null,
      country_code: country,
      industry: text(read(row, ["industry", "sector"])) || "Other",
      source: text(read(row, ["source", "leadsource", "channel"])) || "Excel import",
      product_id: text(read(row, ["productid", "product", "productcode"])) || null,
      stage: text(read(row, ["stage", "status"])) || "New",
      score: Math.round(number(read(row, ["score", "leadscore"]))),
      deal_value: number(read(row, ["dealvalue", "value", "amount"])),
      ...(created ? { created_at: created } : {}),
    });
  }
  return { rows: out, skipped };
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
    let mapped: Mapped<unknown> = { rows: [], skipped: 0 };
    if (category === "campaigns") mapped = mapCampaignRows(sheet.rows);
    else if (category === "social") mapped = mapSocialRows(sheet.rows);
    else if (category === "web") mapped = mapWebRows(sheet.rows);
    else if (category === "leads") mapped = mapLeadRows(sheet.rows);

    const imported = SHEET_CATEGORIES.find((c) => c.id === category)?.imported === true;
    const ready = imported ? mapped.rows.length : 0;
    readyCount += ready;
    lines.push({
      sheet: sheet.name,
      category,
      label: categoryLabel(category),
      total,
      ready,
      skipped: imported ? mapped.skipped : total,
      imported,
    });

    if (category === "unknown") {
      warnings.push(`Sheet "${sheet.name}" has an unrecognised format and will be skipped.`);
    } else if (category === "keywords") {
      warnings.push(
        `Sheet "${sheet.name}" looks like Search Keywords (GSC). These rows are not written in this import.`,
      );
    } else if (total > 0 && ready === 0) {
      warnings.push(
        `Sheet "${sheet.name}" has ${total} rows but none matched the required columns.`,
      );
    } else if (mapped.skipped > 0) {
      warnings.push(`Sheet "${sheet.name}" will skip ${mapped.skipped} incomplete rows.`);
    }
  }

  if (readyCount === 0)
    warnings.push("No importable rows were found. Check the sheet names and headers.");

  return { lines, readyCount, warnings, ready: readyCount > 0 };
}

/** Read a workbook in the browser: one entry per sheet, rows as header-keyed objects. */
export async function readWorkbookSheets(buffer: ArrayBuffer): Promise<RawSheet[]> {
  const XLSX = await import("xlsx");
  const book = XLSX.read(buffer, { type: "array", cellDates: true });
  return book.SheetNames.map((name) => {
    const sheet = book.Sheets[name];
    const rows = sheet ? (XLSX.utils.sheet_to_json(sheet, { defval: null }) as RawRow[]) : [];
    return { name, rows };
  });
}
