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
