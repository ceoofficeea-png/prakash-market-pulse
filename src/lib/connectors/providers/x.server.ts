/**
 * X (Twitter) connector: API v2 user lookup and recent posts with public
 * metrics, written to the organic social tables.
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

const API = "https://api.x.com/2";
const PLATFORM = "x";

interface XUser {
  id?: string;
  name?: string;
  username?: string;
  profile_image_url?: string;
  public_metrics?: { followers_count?: number; following_count?: number; tweet_count?: number };
}

interface XTweet {
  id?: string;
  text?: string;
  created_at?: string;
  public_metrics?: {
    retweet_count?: number;
    reply_count?: number;
    like_count?: number;
    quote_count?: number;
    impression_count?: number;
  };
}

function handleOf(config: ConnectorConfig): string {
  const handle = requireField(config, "handle", "X handle").replace(/^@/, "").trim();
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
    throw new ConnectorError("An X handle is 1–15 letters, digits or underscores, without the @.");
  }
  return handle;
}

async function authHeaders(config: ConnectorConfig): Promise<Record<string, string>> {
  const token = requireField(config, "accessToken", "X bearer token");
  return { authorization: `Bearer ${token}` };
}

async function lookupUser(config: ConnectorConfig, handle: string): Promise<XUser> {
  const headers = await authHeaders(config);
  const body = await fetchJson<{ data?: XUser; errors?: { detail?: string; message?: string }[] }>(
    `${API}/users/by/username/${encodeURIComponent(handle)}?user.fields=public_metrics,profile_image_url`,
    { headers },
  );
  if (!body.data) {
    const detail = body.errors?.[0]?.detail ?? body.errors?.[0]?.message;
    throw new ConnectorError(detail ?? `X user @${handle} was not found.`);
  }
  return body.data;
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const handle = handleOf(config);
    const user = await lookupUser(config, handle);
    const avatar = user.profile_image_url
      ? // X serves the 48px variant by default; ask for the original.
        await imageAsDataUrl(user.profile_image_url.replace("_normal", ""), 200_000)
      : null;

    return okTest("X credentials verified.", {
      checks: [
        { label: "Bearer token", ok: true, detail: "User lookup answered" },
        { label: "Public metrics", ok: Boolean(user.public_metrics), detail: "Followers readable" },
      ],
      details: [
        { label: "Account", value: `${user.name ?? ""} (@${user.username ?? handle})`.trim() },
        { label: "User ID", value: user.id ?? "—" },
        { label: "Followers", value: String(numberOr(user.public_metrics?.followers_count)) },
        { label: "Posts", value: String(numberOr(user.public_metrics?.tweet_count)) },
      ],
      avatarDataUrl: avatar,
    });
  } catch (err) {
    return failTest(describeError(err, "X test failed."));
  }
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  const handle = handleOf(config);
  const user = await lookupUser(config, handle);
  const followers = numberOr(user.public_metrics?.followers_count);
  const accountHandle = `@${user.username ?? handle}`;

  const countryCode = pickCountry(
    resolveCampaign("", user.name ?? accountHandle, context.campaigns, {
      platforms: ["x", "twitter"],
    }),
    context.countryCodes,
    context.defaultCountry,
  );

  const accountId = await upsertSocialAccount({
    platform: PLATFORM,
    name: user.name ?? `X ${accountHandle}`,
    handle: accountHandle,
    followers,
    countryCode,
  });

  const headers = await authHeaders(config);
  const timeline = await fetchJson<{ data?: XTweet[]; meta?: { result_count?: number } }>(
    `${API}/users/${encodeURIComponent(user.id ?? "")}/tweets?max_results=20&exclude=retweets,replies&tweet.fields=created_at,public_metrics`,
    { headers },
  ).catch((err: unknown) => {
    context.warnings.push(`X posts: ${describeError(err, "timeline read failed")}`);
    return { data: [] as XTweet[] };
  });

  const days = new Map<string, ReturnType<typeof bucket>>();
  const posts: PostRecord[] = [];
  let impressions = 0;

  for (const tweet of timeline.data ?? []) {
    const date = dayOf(tweet.created_at);
    if (!date) continue;
    const metrics = tweet.public_metrics;
    const likes = numberOr(metrics?.like_count);
    const reposts = numberOr(metrics?.retweet_count) + numberOr(metrics?.quote_count);
    const replies = numberOr(metrics?.reply_count);
    const views = numberOr(metrics?.impression_count);
    impressions += views;

    const day = bucket(days, date);
    day.impressions += views;
    day.likes += likes;
    day.shares += reposts;
    day.comments += replies;
    day.engagements += likes + reposts + replies + views;

    posts.push({
      publishedAt: new Date(tweet.created_at ?? `${date}T00:00:00Z`).toISOString(),
      content: (tweet.text ?? "").trim() || "(no text)",
      format: "Text",
      impressions: views,
      reach: views,
      likes,
      comments: replies,
      shares: reposts,
      saves: 0,
      clicks: 0,
      videoViews: 0,
    });
  }

  if (!days.size) bucket(days, context.to);
  for (const day of days.values()) if (!day.followers) day.followers = followers;

  const daily = await replaceAccountDaily(
    accountId,
    context.from,
    context.to,
    [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  );
  const postsWritten = await writePosts(accountId, PLATFORM, countryCode, posts);

  if (!timeline.data?.length) {
    context.warnings.push(
      "X returned no posts. The bearer token needs tweet.read access, and the account may have no original posts in range.",
    );
  } else {
    context.warnings.push(
      "X API v2 has no daily impression history; daily rows carry the current follower count and the engagement of the posts read in this sync.",
    );
  }

  return {
    rows: [
      { table: "social_accounts", count: 1 },
      { table: "social_account_daily", count: daily },
      { table: "social_posts", count: postsWritten },
    ],
    accountsLinked: 1,
    warnings: context.warnings,
    notes: [
      `${followers.toLocaleString()} followers · ${postsWritten} post(s) · ${impressions.toLocaleString()} impressions read.`,
    ],
  };
}
