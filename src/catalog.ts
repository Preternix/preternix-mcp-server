// The curated agent tools. Each tool exposes a few plain parameters, maps them onto the
// Actor's native Apify input, and names the compact row fields an agent sees by default.
// scripts/apify-contracts.mjs checks every mapping and field against the live Actors.

export type Args = Record<string, unknown>;
export type Input = Record<string, unknown>;
export type Schema = Record<string, unknown>;

export class InputError extends Error {}

export interface ToolSpec {
  name: string;
  title: string;
  /** Store name, `deepmine/<slug>`: shown to agents and in docs. */
  actor: string;
  /** Apify Actor ID. Runs go to this ID, so a Store username or slug change never breaks a call. */
  actorId: string;
  /** What one billed result is, plural. */
  unit: string;
  summary: string;
  params: Record<string, Schema>;
  required?: string[];
  /** At least one of these parameters must be given. */
  oneOf?: string[];
  limit: { default: number; max: number };
  /** Native input fields set from the curated parameters; extraInput cannot change them. */
  owns: string[];
  build(args: Args, limit: number): Input;
  /** Default compact fields for each row. */
  fields(args: Args): string[];
  /** Character caps for long text fields (all other text is capped at TEXT_CAP). */
  longText?: Record<string, number>;
  /** Valid tool arguments used in the README, tests and the live contract check. */
  example: Args;
  /** More arguments so the live check covers every parameter and choice. */
  samples?: Args[];
}

const str = (description: string, extra: Schema = {}): Schema => ({ type: 'string', ...extra, description });
const int = (description: string, minimum: number, maximum?: number): Schema => ({
  type: 'integer', minimum, ...(maximum === undefined ? {} : { maximum }), description,
});
const bool = (description: string): Schema => ({ type: 'boolean', description });
const choice = (description: string, values: readonly (string | number)[], extra: Schema = {}): Schema => ({
  type: typeof values[0] === 'number' ? 'number' : 'string', enum: [...values], ...extra, description,
});
const list = (description: string, max = 10): Schema => ({
  type: 'array', items: { type: 'string' }, minItems: 1, maxItems: max, description,
});

const text = (value: unknown) => (typeof value === 'string' ? value.trim() || undefined : undefined);
const texts = (value: unknown) => (Array.isArray(value) ? value.map((entry) => String(entry).trim()).filter(Boolean) : []);
const isUrl = (value: string) => /^https?:\/\//i.test(value);
/** Drop unset values so the Actor keeps its own defaults. */
const clean = (input: Input): Input => Object.fromEntries(Object.entries(input).filter(([, value]) => (
  value !== undefined && !(Array.isArray(value) && value.length === 0)
)));
/** Each source needs one result. Reserve one slot per direct lookup before splitting the rest. */
function share(limit: number, sources: number, lookups = 0) {
  const minimum = sources + lookups;
  if (limit < minimum) {
    throw new InputError(`Each source needs one result. Use fewer sources or set limit to ${minimum} or more.`);
  }
  return sources ? Math.floor((limit - lookups) / sources) : Math.max(1, limit - lookups);
}

/** Sort targets into usernames, hashtags and URLs. */
function targets(value: unknown) {
  const urls: string[] = [], tags: string[] = [], users: string[] = [];
  for (const entry of texts(value)) {
    if (isUrl(entry)) urls.push(entry);
    else if (entry.startsWith('#')) tags.push(entry.slice(1));
    else users.push(entry.replace(/^@/, ''));
  }
  return { urls, tags, users };
}

const minStars: Record<number, string> = { 2: 'two', 2.5: 'twoAndHalf', 3: 'three', 3.5: 'threeAndHalf', 4: 'four', 4.5: 'fourAndHalf' };

// One vocabulary across tools: `period` is a fixed window, `postedAfter` a free date or age,
// `sort` uses relevance, newest, views and likes wherever the platform has them.
const SOCIAL_PERIODS = ['day', 'week', 'month', '3months', '6months'] as const;
const tiktokPeriod: Record<string, string> = { day: 'today', week: 'thisWeek', month: 'thisMonth', '3months': '3months', '6months': '6months' };
const reelDays: Record<string, number> = { day: 1, week: 7, month: 30, '3months': 90, '6months': 180 };
const videoSort: Record<string, string> = { relevance: 'relevance', newest: 'mostRecent', views: 'mostViews', likes: 'mostLikes' };
const reelSort: Record<string, string> = { relevance: 'relevance', newest: 'newest', views: 'most_viewed', likes: 'most_liked' };
const jobPeriod: Record<string, string> = { hour: 'pastHour', day: 'past24Hours', week: 'pastWeek', month: 'pastMonth', all: 'anyTime' };
const pick = (map: Record<string, string>, value: unknown) => (typeof value === 'string' ? map[value] : undefined);
const postedAfter = (scope = '') => str(`Date or age, e.g. 2026-01-31 or 7 days.${scope}`);

const igFields = {
  posts: ['url', 'type', 'caption', 'ownerUsername', 'likesCount', 'commentsCount', 'videoPlayCount', 'timestamp', 'hashtags', 'locationName'],
  profile: ['username', 'fullName', 'biography', 'followersCount', 'followsCount', 'postsCount', 'isVerified', 'businessCategoryName', 'externalUrl', 'contactEmail', 'engagementRate', 'profileUrl'],
  comments: ['text', 'ownerUsername', 'likesCount', 'repliesCount', 'timestamp', 'postUrl', 'commentUrl'],
};

export const tools: ToolSpec[] = [
  {
    name: 'google_maps_search',
    title: 'Google Maps Search',
    actor: 'deepmine/google-maps-scraper',
    actorId: 'tCSAxbHnQ5BBxJOFK',
    unit: 'places',
    summary: 'Find local places on Google Maps with contact details, ratings and review counts.',
    params: {
      query: str('Business name or category, e.g. dentist.'),
      location: str('City, region or country, e.g. Austin, TX.'),
      minRating: choice('Minimum stars.', [2, 2.5, 3, 3.5, 4, 4.5]),
      onlyWithEmail: bool('Require an email on the business website.'),
    },
    required: ['query'],
    limit: { default: 10, max: 100 },
    owns: ['searchStringsArray', 'locationQuery', 'maxCrawledPlacesPerSearch', 'placeMinimumStars', 'onlyWithEmail'],
    build: (args, limit) => clean({
      searchStringsArray: [text(args.query)],
      locationQuery: text(args.location),
      maxCrawledPlacesPerSearch: limit,
      placeMinimumStars: typeof args.minRating === 'number' ? minStars[args.minRating] : undefined,
      onlyWithEmail: args.onlyWithEmail,
    }),
    fields: () => ['title', 'categoryName', 'address', 'city', 'phone', 'website', 'emails', 'totalScore', 'reviewsCount', 'url'],
    example: { query: 'coffee shops', location: 'Austin, TX, USA', limit: 5 },
    samples: [{ query: 'dentist', location: 'Boise, ID', minRating: 4.5, onlyWithEmail: true }],
  },
  {
    name: 'google_search',
    title: 'Google Search',
    actor: 'deepmine/google-search-scraper',
    actorId: 'uc5ZtP1Rj3ehlCb5K',
    unit: 'results',
    summary: 'Find organic Google results with snippets and AI Overviews when shown.',
    params: {
      query: str('Search terms or Google operators.'),
      country: str('Two-letter country code, e.g. us.', { pattern: '^[A-Za-z]{2}$' }),
      language: str('Language code, e.g. en.'),
      site: str('Domain, e.g. example.com.', { maxLength: 512 }),
      period: choice('Publication window.', ['hour', 'day', 'week', 'month', 'year']),
    },
    required: ['query'],
    limit: { default: 10, max: 100 },
    owns: ['queries', 'maxResults', 'maxPagesPerQuery', 'countryCode', 'languageCode', 'site', 'dateRange'],
    build: (args, limit) => clean({
      queries: [text(args.query)],
      maxResults: limit,
      maxPagesPerQuery: Math.ceil(limit / 9),
      countryCode: text(args.country)?.toLowerCase(),
      languageCode: text(args.language),
      site: text(args.site),
      dateRange: args.period,
    }),
    fields: () => ['position', 'title', 'url', 'domain', 'description', 'date', 'aiOverview', 'relatedQueries'],
    longText: { aiOverview: 1200 },
    example: { query: 'best crm for startups', limit: 10 },
    samples: [{ query: 'pricing', country: 'DE', language: 'de', site: 'hubspot.com', period: 'month' }],
  },
  {
    name: 'instagram_reels_search',
    title: 'Instagram Reels Search',
    actor: 'deepmine/instagram-reels-search',
    actorId: 'snzcjRT2aFXVctn7N',
    unit: 'reels',
    summary: 'Find Instagram Reels by keyword or hashtag with play counts, likes and audio. For accounts or links, use instagram_scrape.',
    params: {
      query: str('Phrase, #hashtag or Instagram topic URL.'),
      sort: choice('Result order.', Object.keys(reelSort)),
      period: choice('Posting window.', SOCIAL_PERIODS),
      minPlays: int('Minimum play count.', 0),
      includeTranscript: bool('Include available transcripts.'),
    },
    required: ['query'],
    limit: { default: 10, max: 100 },
    owns: ['keywords', 'maxResultsPerKeyword', 'maxResults', 'sortBy', 'maxAgeDays', 'minPlays', 'includeTranscript'],
    build: (args, limit) => clean({
      keywords: [text(args.query)],
      maxResultsPerKeyword: limit,
      maxResults: limit,
      sortBy: pick(reelSort, args.sort),
      maxAgeDays: typeof args.period === 'string' ? reelDays[args.period] : undefined,
      minPlays: args.minPlays,
      includeTranscript: args.includeTranscript,
    }),
    fields: () => ['reelUrl', 'caption', 'plays', 'likes', 'comments', 'authorUsername', 'authorFollowers', 'audioTitle', 'postedAt', 'transcript'],
    longText: { transcript: 3000 },
    example: { query: 'home workout', sort: 'views', period: 'month', limit: 10 },
    samples: [{ query: '#skincare', minPlays: 10000, includeTranscript: true }],
  },
  {
    name: 'instagram_scrape',
    title: 'Instagram Posts and Profiles',
    actor: 'deepmine/instagram-scraper',
    actorId: 'wUmOKV5HV0IaQ4r4d',
    unit: 'results',
    summary: 'Read Instagram posts, Reels, profiles or comments. For Reels by keyword, use instagram_reels_search.',
    params: {
      targets: list('Usernames, #hashtags or links to profiles, posts or Reels.'),
      type: choice('Result type. Comments require post or Reel URLs.', ['posts', 'reels', 'profile', 'comments'], { default: 'posts' }),
      postedAfter: postedAfter(' UTC date.'),
    },
    required: ['targets'],
    limit: { default: 10, max: 100 },
    owns: ['usernames', 'hashtags', 'directUrls', 'resultsType', 'resultsLimit', 'maxResults', 'onlyPostsNewerThan'],
    build: (args, limit) => {
      const { urls, tags, users } = targets(args.targets);
      const type = String(args.type ?? 'posts');
      return clean({
        usernames: users, hashtags: tags, directUrls: urls,
        resultsType: type === 'profile' ? 'details' : type,
        resultsLimit: limit,
        maxResults: limit,
        onlyPostsNewerThan: text(args.postedAfter),
      });
    },
    fields: (args) => (args.type === 'profile' ? igFields.profile : args.type === 'comments' ? igFields.comments : igFields.posts),
    example: { targets: ['nasa'], type: 'posts', limit: 5 },
    samples: [
      { targets: ['@natgeo', '#travel', 'https://www.instagram.com/p/DLNsnpUTdVS/'], type: 'reels', postedAfter: '7 days' },
      { targets: ['glossier'], type: 'profile' },
      { targets: ['https://www.instagram.com/p/DLNsnpUTdVS/'], type: 'comments' },
    ],
  },
  {
    name: 'instagram_profiles',
    title: 'Instagram Profiles',
    actor: 'deepmine/instagram-profile-scraper',
    actorId: '1KZWzXLQKCUEM7zyC',
    unit: 'profiles',
    summary: 'Read Instagram profiles with bio, links, followers, engagement rate and reel views. For posts, use instagram_scrape.',
    params: {
      usernames: list('Usernames, @handles or profile URLs.', 100),
      includeAbout: bool('Add join date, country and former usernames.'),
    },
    required: ['usernames'],
    limit: { default: 10, max: 100 },
    owns: ['usernames', 'maxResults', 'includeAboutSection'],
    build: (args, limit) => clean({
      usernames: texts(args.usernames).map((entry) => entry.replace(/^@/, '')),
      maxResults: limit,
      includeAboutSection: args.includeAbout,
    }),
    fields: () => ['username', 'fullName', 'biography', 'externalUrl', 'businessCategoryName', 'followersCount', 'followsCount', 'postsCount', 'engagementRate', 'reelsMedianViews', 'isVerified', 'contactEmail'],
    example: { usernames: ['natgeo'], limit: 1 },
    samples: [{ usernames: ['@nasa', 'https://www.instagram.com/glossier/'], includeAbout: true }],
  },
  {
    name: 'instagram_related_profiles',
    title: 'Instagram Related Profiles',
    actor: 'deepmine/instagram-related-profiles',
    actorId: 'niC7VIZ1k3kvCIDvp',
    unit: 'profiles',
    summary: 'Find accounts similar to given Instagram usernames, with followers, engagement and contact email when shown.',
    params: {
      usernames: list('Seed usernames, @handles or profile URLs.'),
      minFollowers: int('Minimum followers.', 0),
      maxFollowers: int('Maximum followers.', 0),
    },
    required: ['usernames'],
    limit: { default: 10, max: 100 },
    owns: ['usernames', 'maxResultsPerProfile', 'maxResults', 'minFollowers', 'maxFollowers'],
    build: (args, limit) => {
      const usernames = texts(args.usernames).map((entry) => entry.replace(/^@/, ''));
      return clean({
        usernames,
        maxResultsPerProfile: share(limit, usernames.length),
        maxResults: limit,
        minFollowers: args.minFollowers,
        maxFollowers: args.maxFollowers,
      });
    },
    fields: () => ['username', 'fullName', 'seedUsername', 'similarityScore', 'followersCount', 'postsCount', 'engagementRate', 'reelsMedianViews', 'contactEmail', 'externalUrl', 'isVerified'],
    example: { usernames: ['lilylifts'], limit: 10 },
    samples: [{ usernames: ['@gymshark', 'https://www.instagram.com/glossier/'], minFollowers: 10000, maxFollowers: 100000 }],
  },
  {
    name: 'tiktok_search',
    title: 'TikTok Search',
    actor: 'deepmine/tiktok-search-api',
    actorId: '1SpIR6vF0cL8oUfaU',
    unit: 'videos',
    summary: 'Find TikTok videos by keyword or hashtag with view counts, likes and creator names. For usernames or links, use tiktok_scrape.',
    params: {
      query: str('Keyword or #hashtag.'),
      sort: choice('Result order.', Object.keys(videoSort)),
      period: choice('Posting window.', SOCIAL_PERIODS),
      minPlays: int('Minimum play count.', 0),
      includeTranscript: bool('Include available transcripts.'),
    },
    required: ['query'],
    limit: { default: 10, max: 100 },
    owns: ['keywords', 'hashtags', 'maxVideosPerKeyword', 'maxVideosTotal', 'sortOrder', 'datePosted', 'minPlays', 'includeTranscripts'],
    build: (args, limit) => {
      const query = text(args.query) ?? '';
      const tag = /^#\S+$/.test(query);
      return clean({
        keywords: tag ? undefined : [query],
        hashtags: tag ? [query.slice(1)] : undefined,
        maxVideosPerKeyword: limit,
        maxVideosTotal: limit,
        sortOrder: pick(videoSort, args.sort),
        datePosted: pick(tiktokPeriod, args.period),
        minPlays: args.minPlays,
        includeTranscripts: args.includeTranscript,
      });
    },
    fields: () => ['url', 'desc', 'author', 'followers', 'plays', 'likes', 'comments', 'shares', 'createdAt', 'musicTitle', 'transcript'],
    longText: { transcript: 3000 },
    example: { query: 'specialty coffee', sort: 'views', period: 'month', limit: 10 },
    samples: [{ query: '#booktok', minPlays: 100000, includeTranscript: true }],
  },
  {
    name: 'tiktok_scrape',
    title: 'TikTok Videos',
    actor: 'deepmine/tiktok-scraper',
    actorId: 'vWLDh80tLmggRWba3',
    unit: 'videos',
    summary: 'Read TikTok videos from accounts, hashtags or links with captions, creators, music and play counts. For new topics, use tiktok_search.',
    params: {
      targets: list('@usernames, #hashtags or profile and video URLs.'),
      postedAfter: postedAfter(' Accounts only.'),
    },
    required: ['targets'],
    limit: { default: 10, max: 100 },
    owns: ['profiles', 'hashtags', 'startUrls', 'resultsPerInput', 'postedAfter'],
    build: (args, limit) => {
      const { urls, tags, users } = targets(args.targets);
      return clean({
        profiles: users, hashtags: tags, startUrls: urls,
        resultsPerInput: share(limit, urls.length + tags.length + users.length),
        postedAfter: text(args.postedAfter),
      });
    },
    fields: () => ['url', 'caption', 'creator', 'followers', 'plays', 'likes', 'comments', 'shares', 'postedAt', 'music'],
    example: { targets: ['@duolingo'], postedAfter: '30 days', limit: 5 },
    samples: [{ targets: ['ryanair', '#booktok', 'https://www.tiktok.com/@zachking'] }],
  },
  {
    name: 'tiktok_comments',
    title: 'TikTok Comments',
    actor: 'deepmine/tiktok-comments-scraper',
    actorId: 'ta2wlC3ylMM9Gio8v',
    unit: 'comments',
    summary: 'Read comments on TikTok videos with likes, reply counts and commenter names. Replies are optional.',
    params: {
      urls: list('TikTok video URLs or video IDs.'),
      includeReplies: bool('Add replies, each as its own row.'),
    },
    required: ['urls'],
    limit: { default: 10, max: 100 },
    owns: ['videos', 'maxCommentsPerVideo', 'includeReplies', 'maxItems'],
    build: (args, limit) => {
      const videos = texts(args.urls);
      return clean({
        videos,
        maxCommentsPerVideo: share(limit, videos.length),
        includeReplies: args.includeReplies,
        maxItems: limit,
      });
    },
    fields: () => ['text', 'commenterUsername', 'likes', 'replies', 'isReply', 'postedAt', 'language', 'commentUrl', 'videoUrl'],
    example: { urls: ['https://www.tiktok.com/@zachking/video/7655004069190192398'], limit: 10 },
    samples: [{ urls: ['7655004069190192398', 'https://www.tiktok.com/@ninjakitchen/video/7653941272524115231'], includeReplies: true }],
  },
  {
    name: 'youtube_scrape',
    title: 'YouTube Videos',
    actor: 'deepmine/youtube-scraper',
    actorId: '5VwXmeTWZgeo0fxXf',
    unit: 'videos',
    summary: 'Find YouTube videos, Shorts or streams by query or URLs with views, likes and channel. For captions, use youtube_transcripts.',
    params: {
      query: str('Video search terms.'),
      urls: list('Channel, playlist or video URLs, or @handles.'),
      type: choice('Content type.', ['videos', 'shorts', 'streams'], { default: 'videos' }),
      sort: choice('Result order.', ['relevance', 'newest', 'views']),
      postedAfter: postedAfter(),
    },
    oneOf: ['query', 'urls'],
    limit: { default: 10, max: 100 },
    owns: ['searchQueries', 'startUrls', 'maxResults', 'maxResultsShorts', 'maxResultStreams', 'sortingOrder', 'sortVideosBy', 'oldestPostDate'],
    build: (args, limit) => {
      const query = text(args.query);
      const urls = texts(args.urls);
      const each = share(limit, urls.length + (query ? 1 : 0));
      const type = String(args.type ?? 'videos');
      return clean({
        searchQueries: query ? [query] : undefined,
        startUrls: urls.map((url) => ({ url })),
        maxResults: type === 'videos' ? each : 0,
        maxResultsShorts: type === 'shorts' ? each : 0,
        maxResultStreams: type === 'streams' ? each : 0,
        sortingOrder: query ? pick({ newest: 'date', views: 'views' }, args.sort) : undefined,
        sortVideosBy: urls.length ? pick({ newest: 'NEWEST', views: 'POPULAR' }, args.sort) : undefined,
        oldestPostDate: text(args.postedAfter),
      });
    },
    fields: () => ['title', 'url', 'channelName', 'numberOfSubscribers', 'viewCount', 'likes', 'commentsCount', 'date', 'duration', 'text'],
    example: { query: 'home espresso', sort: 'views', limit: 5 },
    samples: [
      { urls: ['https://www.youtube.com/@TED'], type: 'shorts', sort: 'newest', postedAfter: '30 days' },
      { query: 'web scraping', urls: ['https://www.youtube.com/@ycombinator'], type: 'streams', sort: 'relevance' },
    ],
  },
  {
    name: 'youtube_transcripts',
    title: 'YouTube Transcripts',
    actor: 'deepmine/youtube-captions-api',
    actorId: 'NT1UycXdUM4S3eSxK',
    unit: 'transcripts',
    summary: 'Get YouTube transcripts by URL, video ID or query. For video metrics, use youtube_scrape. Use includeRaw for long transcripts.',
    params: {
      urls: list('Video IDs or video, channel and playlist URLs.'),
      query: str('Transcribe the top search results.'),
      language: str('Language code, e.g. en. Translates if needed.'),
    },
    oneOf: ['urls', 'query'],
    limit: { default: 5, max: 25 },
    owns: ['urls', 'searchQueries', 'maxVideos', 'languages'],
    build: (args, limit) => {
      const urls = texts(args.urls);
      const query = text(args.query);
      const language = text(args.language);
      return clean({
        urls,
        searchQueries: query ? [query] : undefined,
        maxVideos: share(limit, urls.length + (query ? 1 : 0)),
        languages: language ? [language] : undefined,
        outputFormat: 'text',
      });
    },
    fields: () => ['title', 'videoUrl', 'channelName', 'language', 'isAutoGenerated', 'duration', 'viewCount', 'publishedAt', 'wordCount', 'transcriptText'],
    longText: { transcriptText: 15000 },
    example: { urls: ['https://www.youtube.com/watch?v=9bZkp7q19f0'], language: 'en' },
    samples: [{ query: 'python tutorial', urls: ['https://www.youtube.com/@TED'] }],
  },
  {
    name: 'reddit_search',
    title: 'Reddit Search',
    actor: 'deepmine/reddit-scraper',
    actorId: 'avf0RUdxmNzcfNrQL',
    unit: 'results',
    summary: 'Find Reddit posts by query or subreddit with text, scores and comment counts.',
    params: {
      query: str('Search terms.'),
      subreddit: str('List posts or restrict a query to a community, e.g. r/startups.'),
      sort: choice('Result order.', ['relevance', 'hot', 'newest', 'top', 'comments']),
      period: choice('Posting window.', ['hour', 'day', 'week', 'month', 'year', 'all']),
    },
    oneOf: ['query', 'subreddit'],
    limit: { default: 10, max: 100 },
    owns: ['searches', 'subreddits', 'withinSubreddit', 'sort', 'searchSort', 'time', 'searchTime', 'maxResults', 'maxItemsPerSource'],
    build: (args, limit) => {
      const query = text(args.query);
      const subreddit = text(args.subreddit)?.replace(/^\/?r\//i, '');
      const sort = args.sort === 'newest' ? 'new' : text(args.sort);
      return clean(query ? {
        searches: [query], withinSubreddit: subreddit, searchSort: sort, searchTime: args.period,
        maxResults: limit, maxItemsPerSource: limit,
      } : {
        subreddits: [subreddit], sort: sort === 'relevance' ? 'hot' : sort, time: args.period,
        maxResults: limit, maxItemsPerSource: limit,
      });
    },
    fields: () => ['title', 'body', 'communityName', 'username', 'upVotes', 'commentsCount', 'createdAt', 'url'],
    example: { query: 'best crm for startups', sort: 'top', period: 'year', limit: 10 },
    samples: [
      { subreddit: 'r/startups', sort: 'relevance', period: 'week' },
      { query: 'pricing', subreddit: 'SaaS', sort: 'comments', period: 'all' },
      { subreddit: 'python', sort: 'hot', period: 'hour' },
      { subreddit: 'python', sort: 'newest', period: 'day' },
    ],
  },
  {
    name: 'reddit_comments',
    title: 'Reddit Comments',
    actor: 'deepmine/reddit-comments-scraper',
    actorId: 'ahyFINjmc7xFdFeLg',
    unit: 'results',
    summary: 'Read full Reddit comment threads from post links, with nested replies, scores and depth. For posts, use reddit_search.',
    params: {
      urls: list('Reddit post or comment links.'),
      sort: choice('Comment order.', ['top', 'newest', 'relevance']),
    },
    required: ['urls'],
    limit: { default: 10, max: 100 },
    owns: ['startUrls', 'maxCommentsPerPost', 'maxResults', 'commentSort'],
    build: (args, limit) => {
      const urls = texts(args.urls);
      return clean({
        startUrls: urls.map((url) => ({ url })),
        maxCommentsPerPost: share(limit, urls.length),
        maxResults: limit,
        commentSort: pick({ top: 'top', newest: 'new', relevance: 'confidence' }, args.sort),
      });
    },
    fields: () => ['dataType', 'body', 'username', 'upVotes', 'depth', 'numberOfReplies', 'createdAt', 'postTitle', 'communityName', 'url'],
    example: { urls: ['https://www.reddit.com/r/technology/comments/1y9zj1m/that_era_is_behind_us_a_top_microsoft_exec_admits/'], sort: 'top', limit: 10 },
    samples: [{ urls: ['https://www.reddit.com/r/gamedev/comments/1u8gc0p/anyone_else_still_uses_little_to_no_ai_to_code/', 'https://www.reddit.com/r/technology/comments/1wz12j6/retailers_are_pulling_back_from_selfcheckout/'] }],
  },
  {
    name: 'subreddit_posts',
    title: 'Subreddit Posts',
    actor: 'deepmine/subreddit-scraper',
    actorId: 'sh3I1h9R7jsOPPUOt',
    unit: 'results',
    summary: 'List posts from one or more subreddits by hot, new, top or rising, with scores and comment counts.',
    params: {
      subreddits: list('Subreddit names or links, e.g. r/startups.'),
      sort: choice('Post order.', ['hot', 'newest', 'top']),
      period: choice('Window for top.', ['hour', 'day', 'week', 'month', 'year', 'all']),
    },
    required: ['subreddits'],
    limit: { default: 10, max: 100 },
    owns: ['subreddits', 'sort', 'time', 'maxItemsPerSource', 'maxResults'],
    build: (args, limit) => {
      const subreddits = texts(args.subreddits);
      return clean({
        subreddits,
        sort: args.sort === 'newest' ? 'new' : text(args.sort),
        time: args.period,
        maxItemsPerSource: share(limit, subreddits.length),
        maxResults: limit,
      });
    },
    fields: () => ['title', 'body', 'communityName', 'username', 'upVotes', 'commentsCount', 'createdAt', 'url'],
    example: { subreddits: ['r/startups'], sort: 'top', period: 'week', limit: 10 },
    samples: [{ subreddits: ['smallbusiness', 'https://www.reddit.com/r/Entrepreneur/'] }],
  },
  {
    name: 'linkedin_jobs_search',
    title: 'LinkedIn Jobs Search',
    actor: 'deepmine/linkedin-jobs-search',
    actorId: '0IXbIKrdAJaQ1rQVM',
    unit: 'jobs',
    summary: 'Find LinkedIn jobs by query or location with company, salary, seniority and workplace type.',
    params: {
      query: str('Job title or skill.'),
      location: str('City, region or country, e.g. London, UK.'),
      period: choice('Posting window.', Object.keys(jobPeriod), { default: 'week' }),
      workplace: choice('Work arrangement.', ['remote', 'hybrid', 'onsite']),
    },
    oneOf: ['query', 'location'],
    limit: { default: 10, max: 100 },
    owns: ['keywords', 'location', 'postedWithin', 'maxResults', 'maxTotalResults', 'workplaceTypes'],
    build: (args, limit) => clean({
      keywords: text(args.query),
      location: text(args.location),
      postedWithin: pick(jobPeriod, args.period ?? 'week'),
      maxResults: limit,
      maxTotalResults: limit,
      workplaceTypes: args.workplace ? [pick({ remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' }, args.workplace)] : undefined,
    }),
    fields: () => ['title', 'company', 'location', 'salary', 'workplaceType', 'employmentType', 'seniority', 'postedAt', 'applicantsText', 'jobUrl', 'description'],
    example: { query: 'data engineer', location: 'United States', workplace: 'remote', limit: 10 },
    samples: [
      { query: 'nurse', period: 'hour', workplace: 'onsite' },
      { location: 'London, England, United Kingdom', period: 'all', workplace: 'hybrid' },
      { query: 'python', period: 'day' },
      { query: 'python', period: 'month' },
    ],
  },
  {
    name: 'google_jobs_search',
    title: 'Google Jobs Search',
    actor: 'deepmine/google-jobs-scraper',
    actorId: 'VPN5NmiGYyJmwG9Xd',
    unit: 'jobs',
    summary: 'Find jobs on Google Jobs with numeric salaries, descriptions and apply links. For LinkedIn only, use linkedin_jobs_search.',
    params: {
      query: str('Job title or search phrase.'),
      location: str('City, region or country, e.g. Austin, TX.'),
      period: choice('Posting window.', ['day', 'week', 'month', 'all']),
      remoteOnly: bool('Keep only remote jobs.'),
    },
    required: ['query'],
    limit: { default: 10, max: 100 },
    owns: ['queries', 'location', 'datePosted', 'remoteOnly', 'maxResultsPerQuery', 'maxResults'],
    build: (args, limit) => clean({
      queries: [text(args.query)],
      location: text(args.location),
      datePosted: pick({ day: 'today', week: 'week', month: 'month', all: 'any' }, args.period),
      remoteOnly: args.remoteOnly,
      maxResultsPerQuery: limit,
      maxResults: limit,
    }),
    fields: () => ['title', 'company', 'location', 'salary', 'scheduleType', 'remote', 'postedAt', 'via', 'shareLink', 'description'],
    example: { query: 'data analyst', location: 'Austin, TX', limit: 10 },
    samples: [{ query: 'product designer', period: 'week', remoteOnly: true }],
  },
  {
    name: 'job_boards_search',
    title: 'Job Boards Search',
    actor: 'deepmine/all-in-one-job-board-scraper',
    actorId: '3e5hxoFyQQTjDtR0A',
    unit: 'jobs',
    summary: 'Search 12 job boards in one call, LinkedIn, Indeed, Glassdoor and Google Jobs included, with salary and apply link.',
    params: {
      query: str('Job title, skill or company.'),
      location: str('City, region or country, e.g. Berlin.'),
      boards: choice('All 12 boards, or the 4 major ones.', ['all', 'major'], { default: 'all' }),
      period: choice('Posting window.', ['day', 'week', 'month', 'all']),
      remoteOnly: bool('Keep only remote jobs.'),
    },
    oneOf: ['query', 'location'],
    limit: { default: 10, max: 100 },
    owns: ['keywords', 'location', 'boards', 'datePosted', 'remoteOnly', 'maxResults'],
    build: (args, limit) => {
      const query = text(args.query);
      return clean({
        keywords: query ? [query] : undefined,
        location: text(args.location),
        boards: [String(args.boards ?? 'all')],
        datePosted: pick({ day: '24h', week: '7d', month: '30d', all: 'any' }, args.period),
        remoteOnly: args.remoteOnly,
        maxResults: limit,
      });
    },
    fields: () => ['title', 'company', 'location', 'remote', 'employmentType', 'salary', 'postedAt', 'source', 'jobUrl', 'applyUrl'],
    example: { query: 'product manager', boards: 'major', remoteOnly: true, limit: 10 },
    samples: [{ location: 'Berlin', period: 'month' }, { query: 'nurse', location: 'Texas', period: 'day', boards: 'all' }],
  },
  {
    name: 'meta_ads_search',
    title: 'Meta Ads Search',
    actor: 'deepmine/meta-ad-library',
    actorId: 'wzZZyjZ3cBiGxpCix',
    unit: 'ads',
    summary: 'Find Facebook and Instagram ads by query or advertiser with ad copy, landing pages and run dates.',
    params: {
      query: str('Meta Ad Library search terms.'),
      advertiser: str('Page name, URL or Instagram @handle.'),
      country: str('Two-letter country code, or ALL.', { pattern: '^([A-Za-z]{2}|ALL|all)$', default: 'ALL' }),
      status: choice('Ad status.', ['active', 'inactive', 'all'], { default: 'active' }),
    },
    oneOf: ['query', 'advertiser'],
    limit: { default: 10, max: 100 },
    owns: ['searchQueries', 'advertisers', 'country', 'activeStatus', 'maxAdsPerQuery'],
    build: (args, limit) => {
      const query = text(args.query);
      const advertiser = text(args.advertiser);
      return clean({
        searchQueries: query ? [query] : undefined,
        advertisers: advertiser ? [advertiser] : undefined,
        country: text(args.country)?.toUpperCase(),
        activeStatus: args.status,
        maxAdsPerQuery: share(limit, (query ? 1 : 0) + (advertiser ? 1 : 0)),
      });
    },
    fields: () => ['pageName', 'adText', 'headline', 'ctaText', 'landingUrl', 'format', 'platforms', 'isActive', 'startedAt', 'daysActive', 'adLibraryUrl'],
    example: { advertiser: 'Glossier', country: 'US', limit: 5 },
    samples: [
      { query: 'protein powder', status: 'inactive', country: 'all' },
      { query: 'running shoes', advertiser: '@nike', status: 'all' },
      { query: 'crm', status: 'active' },
    ],
  },
  {
    name: 'facebook_comments',
    title: 'Facebook Comments',
    actor: 'deepmine/facebook-comments-scraper',
    actorId: 'zr30S8WDFvgRPbIBF',
    unit: 'comments',
    summary: 'Read comments and replies on public Facebook posts and reels with reactions and reply depth.',
    params: {
      urls: list('Public Facebook post or reel URLs.'),
      postedAfter: postedAfter(),
      includeReplies: bool('Add replies, each as its own row.'),
    },
    required: ['urls'],
    limit: { default: 10, max: 100 },
    owns: ['startUrls', 'resultsLimit', 'onlyCommentsNewerThan', 'includeNestedComments'],
    build: (args, limit) => {
      const urls = texts(args.urls);
      return clean({
        startUrls: urls.map((url) => ({ url })),
        resultsLimit: share(limit, urls.length),
        onlyCommentsNewerThan: text(args.postedAfter),
        includeNestedComments: args.includeReplies,
      });
    },
    fields: () => ['text', 'profileName', 'likesCount', 'commentsCount', 'threadingDepth', 'date', 'commentUrl', 'postUrl'],
    example: { urls: ['https://www.facebook.com/humansofnewyork/posts/pfbid0318QNw3ZPiGiR8HrMaYaGontt6eGV9NrWVLZR4UiPpWnabgQa9BYYrz2KNGfx2fabl'], limit: 10 },
    samples: [{ urls: ['https://www.facebook.com/humansofnewyork/posts/pfbid0318QNw3ZPiGiR8HrMaYaGontt6eGV9NrWVLZR4UiPpWnabgQa9BYYrz2KNGfx2fabl', 'https://www.facebook.com/nasa/videos/1000000000000000'], postedAfter: '7 days', includeReplies: true }],
  },
  {
    name: 'amazon_products',
    title: 'Amazon Products',
    actor: 'deepmine/amazon-scraper',
    actorId: 'GsN8igy4o34xIpKM8',
    unit: 'products',
    summary: 'Look up Amazon prices, ratings, sales ranks and stock by query, URL or ASIN.',
    params: {
      query: str('Product search terms.'),
      urls: list('Product, search or Best Sellers URLs.'),
      asins: list('Amazon product IDs, e.g. B0DCH8VDXF.'),
      marketplace: str('Amazon site, e.g. amazon.de (default amazon.com).', { pattern: '^(www\\.)?amazon\\.[a-z.]{2,8}$' }),
    },
    oneOf: ['query', 'urls', 'asins'],
    limit: { default: 10, max: 100 },
    owns: ['keywords', 'categoryOrProductUrls', 'asins', 'domain', 'maxItemsPerStartUrl'],
    build: (args, limit) => {
      const query = text(args.query);
      const urls = texts(args.urls);
      const asins = texts(args.asins);
      const marketplace = text(args.marketplace);
      return clean({
        keywords: query ? [query] : undefined,
        categoryOrProductUrls: urls.map((url) => ({ url })),
        asins,
        domain: marketplace && !marketplace.startsWith('www.') ? `www.${marketplace}` : marketplace,
        maxItemsPerStartUrl: share(limit, urls.length + (query ? 1 : 0), asins.length),
      });
    },
    fields: () => ['title', 'asin', 'brand', 'price', 'stars', 'reviewsCount', 'bestsellerRank', 'inStock', 'monthlyPurchaseVolume', 'url'],
    example: { query: 'wireless earbuds', limit: 5 },
    samples: [{
      urls: ['https://www.amazon.de/s?k=kopfhoerer', 'https://www.amazon.de/dp/B0DCH8VDXF'], asins: ['B0DCH8VDXF'], marketplace: 'amazon.de',
    }],
  },
];

/** True when a parameter is missing, blank, or a list with no entries. */
export const isBlank = (value: unknown) => value === undefined
  || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && texts(value).length === 0);
