/**
 * Catalogue of the in-dashboard API connectors. Client-safe: it holds labels,
 * checklists and field definitions only — never a secret and never an API call.
 *
 * `provider` is the exact `api_connections.provider` value, so a successful
 * test or sync updates the card the administrator already sees.
 */

export const CONNECTOR_IDS = [
  "google_ads",
  "ga4",
  "youtube",
  "snapchat",
  "x",
  "tiktok",
  "whatsapp",
  "website",
] as const;

export type ConnectorId = (typeof CONNECTOR_IDS)[number];

export type SyncFrequency = "Daily" | "Hourly" | "Manual";

export type FieldKey =
  | "accessToken"
  | "refreshToken"
  | "clientId"
  | "clientSecret"
  | "developerToken"
  | "customerId"
  | "loginCustomerId"
  | "propertyId"
  | "apiKey"
  | "channelId"
  | "handle"
  | "adAccountId"
  | "profileId"
  | "phoneNumberId"
  | "businessAccountId"
  | "feedUrl";

export interface ConnectorField {
  key: FieldKey;
  label: string;
  placeholder: string;
  /** Masked in the dialog with a show/hide toggle, never sent back to the browser. */
  secret?: boolean;
  optional?: boolean;
  help?: string;
  defaultValue?: string;
}

export interface ConnectorDefinition {
  id: ConnectorId;
  /** Exact `api_connections.provider` value. */
  provider: string;
  name: string;
  category: string;
  description: string;
  modules: string[];
  defaultFrequency: SyncFrequency;
  checklist: { title: string; body: string }[];
  scopes: { label: string; detail: string }[];
  fields: ConnectorField[];
  notes: string[];
}

export const CONNECTORS: Record<ConnectorId, ConnectorDefinition> = {
  google_ads: {
    id: "google_ads",
    provider: "Google Ads",
    name: "Google Ads",
    category: "Advertising",
    description:
      "Daily campaign spend, impressions, clicks, CPC and conversions from the Google Ads API.",
    modules: ["Google & Meta Ads", "Campaigns", "Executive Overview"],
    defaultFrequency: "Hourly",
    checklist: [
      {
        title: "Google Ads developer token",
        body: "In Google Ads → Tools → API Center, apply for a developer token. Basic access is enough for read-only reporting on your own account.",
      },
      {
        title: "OAuth client (Desktop or Web)",
        body: "In Google Cloud Console create an OAuth client, then authorise it once with the https://www.googleapis.com/auth/adwords scope and exchange the code for a refresh token. The server refreshes the access token on every call — no copy-paste of short-lived tokens.",
      },
      {
        title: "Account access",
        body: "The Google account used for the refresh token must have read access to the Ads account. For a manager (MCC) account, keep the customer ID of the account whose data you want and set the manager ID as the login customer ID.",
      },
    ],
    scopes: [
      { label: "https://www.googleapis.com/auth/adwords", detail: "Read campaigns and metrics." },
    ],
    fields: [
      {
        key: "developerToken",
        label: "Developer token",
        placeholder: "AbCdEf…",
        secret: true,
      },
      { key: "clientId", label: "OAuth client ID", placeholder: "1234.apps.googleusercontent.com" },
      { key: "clientSecret", label: "OAuth client secret", placeholder: "GOCSPX-…", secret: true },
      { key: "refreshToken", label: "Refresh token", placeholder: "1//0g…", secret: true },
      {
        key: "customerId",
        label: "Ads customer ID",
        placeholder: "1234567890",
        help: "Ten digits, with or without dashes.",
      },
      {
        key: "loginCustomerId",
        label: "Manager (MCC) ID",
        placeholder: "Optional — only for manager accounts",
        optional: true,
      },
    ],
    notes: [
      "Spend is written to channel_daily_metrics with platform = 'google_ads' and attributed to the matching campaign's market.",
      "CPC and CTR are computed by the dashboard from spend, clicks and impressions.",
    ],
  },

  ga4: {
    id: "ga4",
    provider: "Google Analytics 4",
    name: "Google Analytics 4",
    category: "Web Analytics",
    description: "Daily users, sessions, pageviews, bounce rate and top landing pages from GA4.",
    modules: ["Website & SEO", "Executive Overview"],
    defaultFrequency: "Hourly",
    checklist: [
      {
        title: "GA4 property access",
        body: "The Google account behind the refresh token needs at least Viewer on the GA4 property. The property ID is the numeric part shown in Admin → Property settings (not the G- measurement ID).",
      },
      {
        title: "Data API enabled",
        body: "Enable the Google Analytics Data API in the same Google Cloud project as the OAuth client, and authorise the https://www.googleapis.com/auth/analytics.readonly scope.",
      },
    ],
    scopes: [
      {
        label: "https://www.googleapis.com/auth/analytics.readonly",
        detail: "Run Data API reports.",
      },
    ],
    fields: [
      { key: "clientId", label: "OAuth client ID", placeholder: "1234.apps.googleusercontent.com" },
      { key: "clientSecret", label: "OAuth client secret", placeholder: "GOCSPX-…", secret: true },
      { key: "refreshToken", label: "Refresh token", placeholder: "1//0g…", secret: true },
      { key: "propertyId", label: "GA4 property ID", placeholder: "123456789" },
    ],
    notes: [
      "Rows are written to web_daily_metrics with source = 'GA4' and to web_pages for the top 50 landing pages.",
      "Countries come from the report's ISO country code; a code your Markets table does not have is booked to the default market.",
    ],
  },

  youtube: {
    id: "youtube",
    provider: "YouTube",
    name: "YouTube (organic)",
    category: "Social",
    description: "Channel subscribers and views, daily view deltas and recent video performance.",
    modules: ["Social Media"],
    defaultFrequency: "Daily",
    checklist: [
      {
        title: "YouTube Data API v3 key",
        body: "Enable YouTube Data API v3 in Google Cloud Console and create an API key. The key reads channel statistics, the uploads playlist and video statistics.",
      },
      {
        title: "Optional: daily analytics",
        body: "The Data API has no day-by-day history. To ingest real daily views and subscriber deltas, also provide an OAuth client ID, secret and refresh token authorised for https://www.googleapis.com/auth/yt-analytics.readonly.",
      },
      {
        title: "Channel",
        body: "Enter the channel ID (UC…) or leave it blank when the handle is set.",
      },
    ],
    scopes: [
      { label: "YouTube Data API v3 (API key)", detail: "Channel and video statistics." },
      {
        label: "https://www.googleapis.com/auth/yt-analytics.readonly",
        detail: "Optional — daily views and subscriber changes.",
      },
    ],
    fields: [
      { key: "apiKey", label: "API key", placeholder: "AIza…", secret: true },
      { key: "channelId", label: "Channel ID", placeholder: "UC…", optional: true },
      { key: "handle", label: "Handle", placeholder: "@prakashpump", optional: true },
      {
        key: "clientId",
        label: "OAuth client ID (optional)",
        placeholder: "For daily analytics",
        optional: true,
      },
      {
        key: "clientSecret",
        label: "OAuth client secret (optional)",
        placeholder: "GOCSPX-…",
        secret: true,
        optional: true,
      },
      {
        key: "refreshToken",
        label: "Refresh token (optional)",
        placeholder: "For daily analytics",
        secret: true,
        optional: true,
      },
    ],
    notes: [
      "Without the optional OAuth credentials, YouTube data is limited to what the Data API exposes: lifetime subscribers and views, plus the metrics of the latest videos.",
    ],
  },

  snapchat: {
    id: "snapchat",
    provider: "Snapchat",
    name: "Snapchat",
    category: "Social",
    description:
      "Snap Ads spend, impressions and swipe-ups, plus Public Profile reach where available.",
    modules: ["Social Media", "Google & Meta Ads"],
    defaultFrequency: "Daily",
    checklist: [
      {
        title: "Snapchat Marketing API app",
        body: "In the Snapchat Business Developer portal create an app, add the Marketing API, and generate a long-lived access token for the ad account.",
      },
      {
        title: "Ad account ID",
        body: "Copy the ad account ID from Ads Manager → Business details. Snap Ads spend is written to channel_daily_metrics with platform = 'snapchat'.",
      },
      {
        title: "Organic profile metrics",
        body: "Story views and subscriber counts are only exposed by the Snapchat Public Profile API, which Snapchat grants to select partners. If your app does not have it, the sync reports that instead of inventing numbers.",
      },
    ],
    scopes: [{ label: "snapchat-marketing-api", detail: "Campaign and ad account reporting." }],
    fields: [
      {
        key: "accessToken",
        label: "Marketing API access token",
        placeholder: "eyJ…",
        secret: true,
      },
      { key: "adAccountId", label: "Ad account ID", placeholder: "8f4c…" },
      { key: "profileId", label: "Public profile ID", placeholder: "Optional", optional: true },
    ],
    notes: [
      "Snapchat reports spend in micro-currency; the connector converts it to the account currency before storing it.",
    ],
  },

  x: {
    id: "x",
    provider: "X (Twitter)",
    name: "X (Twitter)",
    category: "Social",
    description: "Follower count, recent post impressions, likes and reposts for the brand handle.",
    modules: ["Social Media"],
    defaultFrequency: "Daily",
    checklist: [
      {
        title: "X API v2 bearer token",
        body: "In the X developer portal create a project and app with read access, then copy the App-only Bearer Token. A user-context token also works if it has tweet.read and users.read.",
      },
      {
        title: "Handle",
        body: "Enter the handle without the @. The connector resolves it to the numeric user ID and reads the last 20 original posts.",
      },
    ],
    scopes: [
      { label: "tweet.read", detail: "Recent posts and their public metrics." },
      { label: "users.read", detail: "Follower counts and profile data." },
    ],
    fields: [
      { key: "accessToken", label: "Bearer token", placeholder: "AAAAAAAA…", secret: true },
      { key: "handle", label: "Handle", placeholder: "@prakashpump" },
    ],
    notes: [
      "X API v2 has no day-by-day impression history, so daily rows carry the follower count plus the engagement of the posts fetched in this sync.",
    ],
  },

  tiktok: {
    id: "tiktok",
    provider: "TikTok",
    name: "TikTok",
    category: "Social",
    description:
      "Profile followers, profile views and video engagement, fetched server-side so Indian ISPs never block the dashboard.",
    modules: ["Social Media"],
    defaultFrequency: "Daily",
    checklist: [
      {
        title: "TikTok for Developers app",
        body: "Create an app at developers.tiktok.com, add the Display API, and complete the user authorisation flow to obtain an access token with user.info.basic and video.list.",
      },
      {
        title: "India network note",
        body: "tiktok.com and tiktokcdn.com are blocked by Indian ISPs. Every TikTok request in this connector runs inside the server function, and avatars are re-served as data URLs, so the browser never contacts TikTok.",
      },
    ],
    scopes: [
      { label: "user.info.basic", detail: "Profile, follower count and avatar." },
      { label: "user.info.stats", detail: "Likes and video count." },
      { label: "video.list", detail: "Recent videos and their engagement." },
    ],
    fields: [
      { key: "accessToken", label: "Access token", placeholder: "act.…", secret: true },
      {
        key: "handle",
        label: "Handle",
        placeholder: "@prakashpump",
        optional: true,
        help: "Used for the account label in the Social module.",
      },
    ],
    notes: [
      "The Display API exposes current totals only; daily rows are written for the sync date and replaced on the next sync.",
      "No TikTok URL or image is rendered directly by the browser.",
    ],
  },

  whatsapp: {
    id: "whatsapp",
    provider: "WhatsApp Business",
    name: "WhatsApp Business (Cloud API)",
    category: "CRM",
    description: "Conversation volume and pump inquiry conversations from the WhatsApp Cloud API.",
    modules: ["CRM & Leads", "Social Media"],
    defaultFrequency: "Daily",
    checklist: [
      {
        title: "WhatsApp Business Platform app",
        body: "In Meta for Developers create a Business app, add the WhatsApp product, and create a System User token with whatsapp_business_management and whatsapp_business_messaging.",
      },
      {
        title: "IDs",
        body: "Copy the phone number ID (not the phone number) from WhatsApp → API Setup, and the WhatsApp Business Account ID from Business settings.",
      },
      {
        title: "Inquiries",
        body: "The Cloud API cannot read inbound chats, so inquiries arrive through your webhook. Point the optional inquiry feed URL at the endpoint that stores them; the connector pulls it and writes leads with source = 'WhatsApp Business'.",
      },
    ],
    scopes: [
      { label: "whatsapp_business_management", detail: "Account and conversation analytics." },
      { label: "whatsapp_business_messaging", detail: "Phone number health." },
    ],
    fields: [
      { key: "accessToken", label: "System user access token", placeholder: "EAAG…", secret: true },
      { key: "phoneNumberId", label: "Phone number ID", placeholder: "1234567890" },
      {
        key: "businessAccountId",
        label: "WhatsApp Business Account ID",
        placeholder: "9876543210",
      },
      {
        key: "feedUrl",
        label: "Inquiry feed URL (optional)",
        placeholder: "https://www.prakashpump.com/api/marketing/inquiries",
        optional: true,
        help: "A JSON endpoint returning { leads: [...] } for conversations captured by your webhook.",
      },
      {
        key: "apiKey",
        label: "Feed key (optional)",
        placeholder: "Sent as a Bearer token to the feed",
        secret: true,
        optional: true,
      },
    ],
    notes: [
      "Conversation totals are written to channel_daily_metrics with platform = 'whatsapp': conversations become conversions and service (inquiry) conversations become leads.",
      "The Cloud API does not expose first-response time; the sync reports that instead of storing a fabricated value.",
    ],
  },

  website: {
    id: "website",
    provider: "Prakash Pump Website",
    name: "Prakash Pump Website",
    category: "Web Analytics",
    description:
      "Direct telemetry from prakashpump.com: traffic, top pages and high-intent catalog inquiries.",
    modules: ["Website & SEO", "CRM & Leads"],
    defaultFrequency: "Hourly",
    checklist: [
      {
        title: "Telemetry endpoint",
        body: "Expose one JSON endpoint on the website (for example /api/marketing/telemetry) that returns { days: [...], pages: [...], leads: [...] }. Any server, CMS or edge function can produce it — the connector only reads it.",
      },
      {
        title: "Feed key",
        body: "Protect the endpoint with a long random key. It is sent as an Authorization: Bearer header on every pull.",
      },
      {
        title: "Contract",
        body: "days[]: date, users, newUsers, sessions, pageviews, bounceRate (0–1), avgSessionSec, conversions, country, source. pages[]: path, title, pageType, pageviews, uniqueViews, avgTimeSec, bounceRate, conversions. leads[]: email, fullName, company, jobTitle, phone, country, industry, message, createdAt.",
      },
    ],
    scopes: [
      { label: "Website telemetry JSON", detail: "Read-only pull of the endpoint you host." },
    ],
    fields: [
      {
        key: "feedUrl",
        label: "Telemetry endpoint",
        placeholder: "https://www.prakashpump.com/api/marketing/telemetry",
        defaultValue: "https://www.prakashpump.com/api/marketing/telemetry",
      },
      { key: "apiKey", label: "Feed key", placeholder: "long random string", secret: true },
      {
        key: "handle",
        label: "Website",
        placeholder: "https://www.prakashpump.com/",
        defaultValue: "https://www.prakashpump.com/",
        optional: true,
      },
    ],
    notes: [
      "Traffic is written to web_daily_metrics with source = 'Website'; pages go to web_pages; inquiries go to leads with source = 'Website'.",
      "Leads are de-duplicated by email, so re-syncing the same feed never duplicates a person.",
    ],
  },
};

export function findConnector(provider: string): ConnectorDefinition | undefined {
  const needle = provider.trim().toLowerCase();
  return Object.values(CONNECTORS).find((connector) => connector.provider.toLowerCase() === needle);
}

export function isAllowedConnectorConfigKey(id: ConnectorId, key: string): boolean {
  return key === "syncFrequency" || CONNECTORS[id].fields.some((field) => field.key === key);
}

export function sanitizeConnectorConfig(
  id: ConnectorId,
  input: unknown,
): Partial<Record<FieldKey, string>> & { syncFrequency?: SyncFrequency } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return {};

  const allowedFields = new Set(CONNECTORS[id].fields.map((field) => field.key));
  const values = input as Record<string, unknown>;
  const clean: Partial<Record<FieldKey, string>> & { syncFrequency?: SyncFrequency } = {};

  for (const [key, value] of Object.entries(values)) {
    if (key === "syncFrequency") {
      if (value === "Daily" || value === "Hourly" || value === "Manual") {
        clean.syncFrequency = value;
      }
      continue;
    }
    if (
      !allowedFields.has(key as FieldKey) ||
      typeof value !== "string" ||
      value.length > 4000 ||
      !value.trim()
    ) {
      continue;
    }
    clean[key as FieldKey] = value.trim();
  }

  return clean;
}

export function isConnectorId(value: string): value is ConnectorId {
  return (CONNECTOR_IDS as readonly string[]).includes(value);
}
