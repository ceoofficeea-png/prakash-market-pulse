/**
 * YouTube organic connector: Data API v3 for the channel and its latest videos,
 * plus the optional YouTube Analytics API for real daily view/subscriber data.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import {
  ConnectorError,
  fetchJson,
  googleAccessToken,
  imageAsDataUrl,
  requireField,
} from "@/lib/connectors/http.server";
import {
  dayOf,
  describeError,
  failTest,
  numberOr,
  okTest,
  stringOr,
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
  type DayRow,
  type PostRecord,
} from "@/lib/connectors/write.server";

const DATA_API = "https://www.googleapis.com/youtube/v3";
const ANALYTICS_API = "https://youtubeanalytics.googleapis.com/v2/reports";
const PLATFORM = "youtube";

interface ChannelNode {
  id?: string;
  snippet?: { title?: string; customUrl?: string; thumbnails?: { default?: { url?: string } } };
  statistics?: { subscriberCount?: string; viewCount?: string; videoCount?: string };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
}

interface PlaylistItem {
  contentDetails?: { videoId?: string };
}

interface VideoNode {
  id?: string;
  snippet?: { title?: string; publishedAt?: string };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
}

async function resolveChannel(
  config: ConnectorConfig,
): Promise<{ channel: ChannelNode; warnings: string[] }> {
  const key = requireField(config, "apiKey", "YouTube API key");
  const id = config.channelId?.trim();
  const handle = (config.handle ?? "").trim().replace(/^@/, "");
  if (!id && !handle) throw new ConnectorError("Enter a YouTube channel ID or handle.");

  const params = new URLSearchParams({ part: "snippet,statistics,contentDetails", key });
  if (id) params.set("id", id);
  else params.set("forHandle", handle);

  const body = await fetchJson<{ items?: ChannelNode[] }>(`${DATA_API}/channels?${params}`);
  const channel = body.items?.[0];
  if (!channel) {
    throw new ConnectorError(
      `No YouTube channel found for ${id ? `ID ${id}` : `@${handle}`}. Check the API key and the identifier.`,
    );
  }
  return { channel, warnings: [] };
}

async function latestVideos(
  uploads: string | undefined,
  key: string,
  limit: number,
): Promise<VideoNode[]> {
  if (!uploads) return [];
  const playlist = await fetchJson<{ items?: PlaylistItem[] }>(
    `${DATA_API}/playlistItems?part=contentDetails&maxResults=${limit}&playlistId=${encodeURIComponent(uploads)}&key=${key}`,
  );
  const ids = (playlist.items ?? [])
    .map((item) => item.contentDetails?.videoId)
    .filter((id): id is string => Boolean(id));
  if (!ids.length) return [];

  const videos = await fetchJson<{ items?: VideoNode[] }>(
    `${DATA_API}/videos?part=snippet,statistics&id=${ids.join(",")}&key=${key}`,
  );
  return videos.items ?? [];
}

interface AnalyticsReport {
  rows?: (string | number)[][];
  columnHeaders?: { name?: string }[];
}

async function analyticsReport(
  config: ConnectorConfig,
  from: string,
  to: string,
): Promise<AnalyticsReport | null> {
  if (!config.clientId || !config.clientSecret || !config.refreshToken) return null;
  const token = await googleAccessToken(config);
  const params = new URLSearchParams({
    ids: "channel==MINE",
    startDate: from,
    endDate: to,
    metrics: "views,subscribersGained,subscribersLost",
    dimensions: "day",
    sort: "day",
  });
  return fetchJson<AnalyticsReport>(`${ANALYTICS_API}?${params}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const { channel } = await resolveChannel(config);
    const key = requireField(config, "apiKey", "YouTube API key");
    const title = channel.snippet?.title ?? channel.id ?? "YouTube channel";
    const avatarUrl = channel.snippet?.thumbnails?.default?.url;
    const avatarDataUrl = avatarUrl ? await imageAsDataUrl(avatarUrl, 200_000) : null;

    const analytics = await analyticsReport(
      config,
      new Date(Date.now() - 28 * 86_400_000).toISOString().slice(0, 10),
      new Date().toISOString().slice(0, 10),
    ).catch(() => null);

    const videos = await latestVideos(
      channel.contentDetails?.relatedPlaylists?.uploads,
      key,
      1,
    ).catch(() => []);

    return okTest("YouTube channel verified.", {
      checks: [
        { label: "Data API v3 key", ok: true, detail: `${title} readable` },
        {
          label: "Uploads playlist",
          ok: Boolean(channel.contentDetails?.relatedPlaylists?.uploads),
          detail: channel.contentDetails?.relatedPlaylists?.uploads ?? "Not exposed",
        },
        {
          label: "Daily analytics (optional OAuth)",
          ok: Boolean(analytics),
          detail: analytics ? "Analytics API answered" : "Not configured — daily deltas need OAuth",
        },
        {
          label: "Latest video",
          ok: videos.length > 0,
          detail: videos[0]?.snippet?.title ?? "No videos found",
        },
      ],
      details: [
        { label: "Channel", value: title },
        { label: "Channel ID", value: channel.id ?? "—" },
        { label: "Subscribers", value: stringOr(channel.statistics?.subscriberCount, "0") },
        { label: "Total views", value: stringOr(channel.statistics?.viewCount, "0") },
        { label: "Videos", value: stringOr(channel.statistics?.videoCount, "0") },
      ],
      avatarDataUrl,
      warnings: analytics
        ? []
        : [
            "Add OAuth client ID, secret and refresh token to ingest day-by-day YouTube views and subscriber changes.",
          ],
    });
  } catch (err) {
    return failTest(describeError(err, "YouTube test failed."));
  }
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  const key = requireField(config, "apiKey", "YouTube API key");
  const { channel } = await resolveChannel(config);
  const title = channel.snippet?.title ?? channel.id ?? "YouTube channel";
  const handle = channel.snippet?.customUrl ?? `@${(channel.id ?? "").toLowerCase()}`;
  const followers = numberOr(channel.statistics?.subscriberCount);

  const countryCode = pickCountry(
    resolveCampaign("", title, context.campaigns, { platforms: ["youtube"] }),
    context.countryCodes,
    context.defaultCountry,
  );

  const accountId = await upsertSocialAccount({
    platform: PLATFORM,
    name: title,
    handle,
    followers,
    countryCode,
  });

  const videos = await latestVideos(channel.contentDetails?.relatedPlaylists?.uploads, key, 12);
  const posts: PostRecord[] = [];
  const days = new Map<string, DayRow>();

  for (const video of videos) {
    const publishedAt = dayOf(video.snippet?.publishedAt);
    if (!publishedAt) continue;
    const views = numberOr(video.statistics?.viewCount);
    const likes = numberOr(video.statistics?.likeCount);
    const comments = numberOr(video.statistics?.commentCount);
    const timestamp = new Date(
      video.snippet?.publishedAt ?? `${publishedAt}T00:00:00Z`,
    ).toISOString();

    posts.push({
      publishedAt: timestamp,
      content: video.snippet?.title?.trim() || "(untitled video)",
      format: "Video",
      impressions: views,
      reach: views,
      likes,
      comments,
      shares: 0,
      saves: 0,
      clicks: 0,
      videoViews: views,
    });

    const day = bucket(days, publishedAt);
    day.video_views += views;
    day.impressions += views;
    day.likes += likes;
    day.comments += comments;
    day.engagements += views + likes + comments;
  }

  const analytics = await analyticsReport(config, context.from, context.to).catch(
    (err: unknown) => {
      context.warnings.push(
        `YouTube Analytics: ${describeError(err, "daily report failed")} — falling back to the latest video metrics.`,
      );
      return null;
    },
  );

  if (analytics) {
    const headers = (analytics.columnHeaders ?? []).map((header) => header.name ?? "");
    const dayIndex = headers.indexOf("day");
    const viewsIndex = headers.indexOf("views");
    const gainedIndex = headers.indexOf("subscribersGained");
    const lostIndex = headers.indexOf("subscribersLost");
    for (const row of analytics.rows ?? []) {
      const date = dayOf(String(row[dayIndex >= 0 ? dayIndex : 0] ?? ""));
      if (!date) continue;
      const entry = bucket(days, date);
      entry.video_views += numberOr(row[viewsIndex]);
      entry.impressions += numberOr(row[viewsIndex]);
      entry.new_followers += Math.max(0, numberOr(row[gainedIndex]) - numberOr(row[lostIndex]));
    }
  } else {
    context.warnings.push(
      "YouTube daily history is unavailable without OAuth analytics, so only the metrics of the latest videos were stored.",
    );
  }

  for (const day of days.values()) if (!day.followers) day.followers = followers;

  const daily = await replaceAccountDaily(
    accountId,
    context.from,
    context.to,
    [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  );
  const postsWritten = await writePosts(accountId, PLATFORM, countryCode, posts);

  return {
    rows: [
      { table: "social_accounts", count: 1 },
      { table: "social_account_daily", count: daily },
      { table: "social_posts", count: postsWritten },
    ],
    accountsLinked: 1,
    warnings: context.warnings,
    notes: [`${followers.toLocaleString()} subscribers · ${postsWritten} recent video(s).`],
  };
}
