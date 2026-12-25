/**
 * Aggregation helpers for the Monthly master metrics and workbook metric rows.
 * Pure functions so the dashboards and tests use the same numbers.
 */

export interface MonthlyMetricRow {
  reporting_year?: number | null;
  month_number?: number | null;
  month?: string | null;
  month_name?: string | null;
  google_spend_aed: number;
  meta_spend_aed: number;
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
  data_source?: string;
}

export interface MonthlyTotals {
  months: number;
  googleSpendAed: number;
  metaSpendAed: number;
  boostAed: number;
  paidSpendAed: number;
  totalPublications: number;
  googleImpressions: number;
  metaImpressions: number;
  googleClicks: number;
  metaLinkClicks: number;
  fbViews: number;
  igViews: number;
  ytViews: number;
  socialViews: number;
  fbFollows: number;
  igFollows: number;
  followerGrowth: number;
  fbPosts: number;
  igPosts: number;
  igStories: number;
  ytUploads: number;
  linkedinPosts: number;
  seoPosts: number;
  seoImpressions: number;
  seoClicks: number;
  waCampaigns: number;
  waTargeted: number;
  waDelivered: number;
  waRead: number;
}

const n = (value: unknown) => {
  const x = Number(value ?? 0);
  return Number.isFinite(x) ? x : 0;
};

/** Add Monthly master rows. Duplicate months from the same source are counted once. */
export function summariseMonthlyMaster(rows: MonthlyMetricRow[] | undefined | null): MonthlyTotals {
  const unique = new Map<string, MonthlyMetricRow>();
  for (const row of rows ?? []) {
    const key = `${row.reporting_year ?? ""}-${row.month_number ?? row.month_name ?? ""}-${row.data_source ?? "excel"}`;
    if (!unique.has(key)) unique.set(key, row);
  }
  const list = [...unique.values()];
  const total = (pick: (r: MonthlyMetricRow) => unknown) =>
    list.reduce((sum, row) => sum + n(pick(row)), 0);
  const fbFollows = total((r) => r.fb_follows);
  const igFollows = total((r) => r.ig_follows);
  const socialViews = total((r) => n(r.fb_views) + n(r.ig_views) + n(r.yt_views));
  return {
    months: list.length,
    googleSpendAed: total((r) => r.google_spend_aed),
    metaSpendAed: total((r) => r.meta_spend_aed),
    boostAed: total((r) => r.boost_aed),
    paidSpendAed: total((r) => r.paid_spend_aed),
    totalPublications: total((r) => r.total_publications),
    googleImpressions: total((r) => r.google_impressions),
    metaImpressions: total((r) => r.meta_impressions),
    googleClicks: total((r) => r.google_clicks),
    metaLinkClicks: total((r) => r.meta_link_clicks),
    fbViews: total((r) => r.fb_views),
    igViews: total((r) => r.ig_views),
    ytViews: total((r) => r.yt_views),
    socialViews,
    fbFollows,
    igFollows,
    followerGrowth: fbFollows + igFollows,
    fbPosts: total((r) => r.fb_posts),
    igPosts: total((r) => r.ig_posts),
    igStories: total((r) => r.ig_stories),
    ytUploads: total((r) => r.yt_uploads),
    linkedinPosts: total((r) => r.linkedin_posts),
    seoPosts: 0,
    seoImpressions: total((r) => r.seo_impressions),
    seoClicks: total((r) => r.seo_clicks),
    waCampaigns: total((r) => r.wa_campaigns),
    waTargeted: total((r) => r.wa_targeted),
    waDelivered: total((r) => r.wa_delivered),
    waRead: total((r) => r.wa_read),
  };
}

/** Total marketing expenditure in AED from Monthly master paid spend. */
export function totalAedSpend(rows: MonthlyMetricRow[] | undefined | null): number {
  return Math.round(summariseMonthlyMaster(rows).paidSpendAed * 100) / 100;
}

export interface WorkbookMetricRowLike {
  sheet_name: string;
  metrics: unknown;
  dimensions: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function metricValue(metrics: unknown, key: string): number {
  const record = asRecord(metrics);
  const lower = key.toLowerCase();
  const hit = Object.entries(record).find(([k]) => k.toLowerCase() === lower);
  return hit ? n(hit[1]) : 0;
}

/** YouTube subscriber growth: subscribers gained minus subscribers lost. */
export function youtubeSubscriberGrowth(rows: WorkbookMetricRowLike[] | undefined | null): number {
  let gained = 0;
  let lost = 0;
  for (const row of rows ?? []) {
    if (!/youtube/i.test(row.sheet_name)) continue;
    gained += metricValue(row.metrics, "Subscribers gained");
    lost += metricValue(row.metrics, "Subscribers lost");
  }
  return gained - lost;
}

/** Sum one numeric metric column across workbook rows. */
export function sumWorkbookMetric(
  rows: WorkbookMetricRowLike[] | undefined | null,
  metricKey: string,
): number {
  return (rows ?? []).reduce((sum, row) => sum + metricValue(row.metrics, metricKey), 0);
}
