/**
 * TikTok connector. Every request runs here, on the server: tiktok.com and
 * tiktokcdn.com are blocked by Indian ISPs, so the browser never calls them.
 * The avatar is downloaded server-side and returned as a data URL for the
 * dialog, and no TikTok media URL is ever rendered by the dashboard.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import {
  ConnectorError,
  fetchJson,
  imageAsDataUrl,
  requireField,
} from "@/lib/connectors/http.server";
import {
  dayOf,
  describeError,
  failTest,
  numberOr,
  okTest,
  type ProviderSyncResult,
  type SyncContext,
} from "@/lib/connectors/shared.server";
import {
  bucket,
  pickCountry,
  replaceAccountDaily,
  resolveCampaign,
  upsertSocialAccount,
  writePosts,
  type PostRecord,
} from "@/lib/connectors/write.server";

const API = "https://open.tiktokapis.com/v2";
const PLATFORM = "tiktok";
const USER_FIELDS =
  "open_id,union_id,avatar_url,display_name,follower_count,likes_count,video_count";
const VIDEO_FIELDS =
  "id,title,create_time,view_count,like_count,comment_count,share_count,cover_image_url";

interface TikTokEnvelope<T> {
  data?: T;
  error?: { code?: string; message?: string; log_id?: string };
}

interface TikTokUser {
  open_id?: string;
  display_name?: string;
  avatar_url?: string;
  follower_count?: number;
  likes_count?: number;
  video_count?: number;
}

interface TikTokVideo {
  id?: string;
  title?: string;
  create_time?: number;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  share_count?: number;
}

function headers(config: ConnectorConfig): Record<string, string> {
  const token = requireField(config, "accessToken", "TikTok access token");
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

function unwrap<T>(body: TikTokEnvelope<T>, action: string): T {
  const code = body.error?.code;
  if (code && code !== "ok") {
    throw new ConnectorError(
      `${action}: ${body.error?.message ?? code}${body.error?.log_id ? ` (log ${body.error.log_id})` : ""}`,
    );
  }
  if (!body.data) throw new ConnectorError(`${action} returned no data.`);
  return body.data;
}

async function fetchUser(config: ConnectorConfig): Promise<TikTokUser> {
  const body = await fetchJson<TikTokEnvelope<{ user?: TikTokUser }>>(
    `${API}/user/info/?fields=${USER_FIELDS}`,
    { method: "POST", headers: headers(config), body: {} },
  );
  const data = unwrap(body, "TikTok profile");
  if (!data.user) throw new ConnectorError("TikTok returned no profile for this token.");
  return data.user;
}

async function fetchVideos(config: ConnectorConfig, limit: number): Promise<TikTokVideo[]> {
  const body = await fetchJson<TikTokEnvelope<{ videos?: TikTokVideo[] }>>(
    `${API}/video/list/?fields=${VIDEO_FIELDS}`,
    { method: "POST", headers: headers(config), body: { max_page_size: limit } },
  );
  return unwrap(body, "TikTok videos").videos ?? [];
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const user = await fetchUser(config);
    const avatar = user.avatar_url ? await imageAsDataUrl(user.avatar_url, 400_000) : null;
    const videos = await fetchVideos(config, 1).catch(() => []);

    return okTest("TikTok credentials verified (server-side).", {
      checks: [
        { label: "Display API token", ok: true, detail: "Profile readable from this server" },
        {
          label: "Avatar proxy",
          ok: Boolean(avatar),
          detail: avatar
            ? "Re-served as a data URL — no tiktokcdn.com request from the browser"
            : "Avatar could not be fetched",
        },
        {
          label: "video.list",
          ok: videos.length > 0,
          detail: videos[0]?.title ?? "No videos returned",
        },
      ],
      details: [
        { label: "Profile", value: user.display_name ?? user.open_id ?? "—" },
        { label: "Followers", value: String(numberOr(user.follower_count)) },
        { label: "Likes", value: String(numberOr(user.likes_count)) },
        { label: "Videos", value: String(numberOr(user.video_count)) },
      ],
      avatarDataUrl: avatar,
      warnings: [
        "All TikTok traffic is server-side. Indian ISPs blocking tiktok.com do not affect the dashboard.",
      ],
    });
  } catch (err) {
    return failTest(describeError(err, "TikTok test failed."));
  }
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  const user = await fetchUser(config);
  const followers = numberOr(user.follower_count);
  const handle = (config.handle ?? "").trim().replace(/^@/, "") || user.display_name || "tiktok";

  const countryCode = pickCountry(
    resolveCampaign("", user.display_name ?? handle, context.campaigns, { platforms: ["tiktok"] }),
    context.countryCodes,
    context.defaultCountry,
  );

  const accountId = await upsertSocialAccount({
    platform: PLATFORM,
    name: user.display_name ?? `TikTok @${handle}`,
    handle: handle.startsWith("@") ? handle : `@${handle}`,
    followers,
    countryCode,
  });

  const videos = await fetchVideos(config, 12);
  const posts: PostRecord[] = [];
  const days = new Map<string, ReturnType<typeof bucket>>();

  for (const video of videos) {
    const created = video.create_time ? new Date(video.create_time * 1000).toISOString() : null;
    const date = dayOf(created);
    if (!date || !created) continue;

    const views = numberOr(video.view_count);
    const likes = numberOr(video.like_count);
    const comments = numberOr(video.comment_count);
    const shares = numberOr(video.share_count);

    posts.push({
      publishedAt: created,
      content: video.title?.trim() || "(no caption)",
      format: "Video",
      impressions: views,
      reach: views,
      likes,
      comments,
      shares,
      saves: 0,
      clicks: 0,
      videoViews: views,
    });

    const day = bucket(days, date);
    day.video_views += views;
    day.impressions += views;
    day.likes += likes;
    day.comments += comments;
    day.shares += shares;
    day.engagements += views + likes + comments + shares;
  }

  // The Display API exposes current totals only, so the sync date always gets a
  // row with today's follower count.
  if (!days.size) bucket(days, context.to);
  for (const day of days.values()) if (!day.followers) day.followers = followers;

  const daily = await replaceAccountDaily(
    accountId,
    context.from,
    context.to,
    [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  );
  const postsWritten = await writePosts(accountId, PLATFORM, countryCode, posts);

  context.warnings.push(
    "TikTok's Display API reports current totals, not history: daily rows are written for the engagement dates of the latest videos and replaced on every sync.",
  );

  return {
    rows: [
      { table: "social_accounts", count: 1 },
      { table: "social_account_daily", count: daily },
      { table: "social_posts", count: postsWritten },
    ],
    accountsLinked: 1,
    warnings: context.warnings,
    notes: [
      `${followers.toLocaleString()} followers · ${postsWritten} recent video(s), fetched server-side.`,
    ],
  };
}
