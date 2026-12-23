// Loads subscriptions, their videos and their groups, and caches them locally.
// Everything comes from youtube.com itself; nothing is sent anywhere else.
(() => {
  const Classifier = globalThis.YTSubsClassifier;
  const Agent = globalThis.YTSubsAgent;
  const Topics = globalThis.YTSubsTopics;

  const HOUR = 3600e3;
  const DAY = 24 * HOUR;
  const VIDEOS_TTL = 6 * HOUR;
  const PROFILE_TTL = 30 * 24 * HOUR;
  const POPULAR_TTL = 30 * 24 * HOUR;
  const POPULAR_EMPTY_TTL = 24 * HOUR;
  const FEED_RECHECK = 10 * 60e3;
  const PARALLEL = 6;
  const VIDEOS_PER_CHANNEL = 12;
  const SIMILAR_TTL = 30 * 24 * HOUR;
  const SIMILAR_SEEDS = 60; // videos whose related videos we look through, per group
  const SIMILAR_CHECKED = 60; // channels found that way that get a closer look
  const SIMILAR_AT_ONCE = 12; // requests; YouTube takes a second over each, however many there are
  const SEARCHES_AT_ONCE = 3; // each is two requests, and YouTube minds these more than others
  const SEARCH_PAUSE = HOUR; // when YouTube refuses them
  const SIMILAR_VERSION = 4; // raise it when matching changes, so saved results are redone
  // Suggestions are prepared before you ask, but slowly: YouTube refuses networks that send a lot.
  const AHEAD_A_DAY = 6; // groups, about 70 requests each. Twice that for groups you open.
  const AHEAD_GAP = 90e3;
  const SIMILAR_TOGETHER = 3; // that many new ones before the page is drawn again
  const SIMILAR_VIDEOS = 8; // per suggested channel, enough to fill the widest row
  const SMALL_CHECKED = 40; // the same, for small channels found by searching
  // A quick first look, so there's something to see within a few seconds.
  const FIRST_ROUND = { seeds: 12, searches: 5, related: 18, small: 14 };
  const SMALL_VIEWS = 30e3; // a search result with fewer views probably comes from a small channel
  const SIMILAR_MIN_SUBSCRIBERS = 1000; // below this, related videos turn up mostly spam
  const KEYS = ["channels", "profiles", "videos", "extras", "overrides", "customGroups", "layout", "numbers", "previous", "popular", "opened", "topics", "dismissed", "today", "suggested", "sorted", "kept", "watching"];
  const RESTORABLE = { overrides: {}, customGroups: [], layout: null, sorted: null, topics: {}, dismissed: {}, kept: {} }; // what a backup replaces

  const state = {
    channels: [], // [{ id, title, url, avatar }]
    profiles: {}, // channelId -> { group, about, at }
    videos: {}, // channelId -> { at, items: [{ id, title, published, views, short }] }
    extras: {}, // videoId -> { length, progress }
    overrides: {}, // channelId -> groupId, set by the user
    customGroups: [], // [{ id, name }]
    sorted: null, // my-groups.json from a backup, for a browser that has no such file: [{ id, name, channels }]
    layout: null, // groups an AI assistant sorted: [{ id, name, channels: [channelId] }]
    numbers: {}, // channelId -> its number in the prompt; never reused, so old answers still fit
    previous: null, // { layout, overrides, customGroups } from before the last sort, for Undo
    popular: {}, // channelId -> { at, items }, its most-watched long videos of all time
    opened: {}, // videoId -> when you opened it from this page
    topics: {}, // groupId -> [{ name, words }] you chose; other groups get automatic ones
    dismissed: {}, // channelId -> when you said a suggested channel isn't for you
    kept: {}, // channelId -> when you chose to keep it, so tidying up leaves it alone
    watching: {}, // channelId -> { at, watched, total }: how many of its newest videos you've watched
    tidying: null, // while tidying up: { done, total, failed }
    today: null, // Home: { date, picks: [video, with its channel and group], tryout: [channel] }
    suggested: {}, // channelId -> when Home last suggested it
    history: [], // videos from your YouTube history. Never saved here.
    later: [], // the start of your Watch Later list. Never saved here.
    watch: null, // what the watch page shows: { id, title, channel, groupId, status, similar, latest, more, chapters, transcript }
    search: null, // the search page: { key, query, time, status, theirs, results, channels, corrected, next, more, found, looking }
    page: null, // a channel's page: { channel, status, videos, recent, topics, suggested, search: { query, status, videos, related } }
    current: false, // whether channels with new uploads have been read since the page loaded
    progress: null, // { done, total } while loading
    problem: "",
  };

  // From my-groups.json, if there is one.
  const sortedGroups = []; // [{ id, name }]
  const sortedChannels = new Map(); // channelId -> groupId

  // How YouTube's own page identifies itself; needed to ask for playlists.
  let youtubeClient = { clientName: "WEB", clientVersion: "2.20261221.00.00" };

  let notify = () => {};
  let running = null;

  const storageKey = (key) => `subs.${key}`;
  const save = (...keys) =>
    chrome.storage.local.set(Object.fromEntries(keys.map((key) => [storageKey(key), state[key]])));

  async function restore() {
    const stored = await chrome.storage.local.get(KEYS.map(storageKey));
    for (const key of KEYS) if (stored[storageKey(key)]) state[key] = stored[storageKey(key)];

    const sorted = await chrome.runtime.sendMessage({ type: "YT_SUBS_GET_MY_GROUPS" }).catch(() => null);
    hasMyGroups = Boolean(sorted);
    useSorted(sorted?.map((group) => ({ ...group, channels: Object.keys(group.channels) })) || state.sorted);
  }

  let hasMyGroups = false;

  function useSorted(groups) {
    sortedGroups.length = 0;
    sortedChannels.clear();
    for (const { id, name, channels } of groups || []) {
      sortedGroups.push({ id, name });
      for (const channelId of channels) sortedChannels.set(channelId, id);
    }
  }

  // A backup was restored on its own page. Without this, the next change made here would
  // save the old choices over the restored ones.
  chrome.storage.onChanged.addListener(async (changes) => {
    const followed = changes["subs.followed"]?.newValue;
    if (followed) setFollowed(followed);
    if (!changes["subs.restored"]) return;
    const stored = await chrome.storage.local.get(Object.keys(RESTORABLE).map(storageKey));
    for (const [key, empty] of Object.entries(RESTORABLE)) state[key] = stored[storageKey(key)] ?? structuredClone(empty);
    if (!hasMyGroups) useSorted(state.sorted);
    automatic.clear();
    notify();
  });

  // ---------- YouTube sources ----------

  function requestChannels() {
    return new Promise((resolve) => {
      window.addEventListener("yt-subs-channels", (event) => {
        const { channels, client } = JSON.parse(event.detail);
        if (client.clientVersion) youtubeClient = client;
        resolve(channels);
      }, { once: true });
      window.dispatchEvent(new CustomEvent("yt-subs-request-channels"));
      setTimeout(() => resolve([]), 500);
    });
  }

  async function loadChannels() {
    // The sidebar fills in a moment after the page does.
    for (let attempt = 0; attempt < 20; attempt++) {
      const channels = await requestChannels();
      if (channels.length) return channels;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return [];
  }

  const fetchVideos = (channelId) => fetchFeed(`channel_id=${channelId}`, VIDEOS_PER_CHANNEL);

  // Every channel has a hidden playlist of its long videos, most watched first. Its
  // address isn't documented, so the rest of the page must work without it.
  const fetchPopular = (channelId) => fetchFeed(`playlist_id=UULP${channelId.slice(2)}`);

  // Asks YouTube the way its own pages do.
  async function askYouTube(endpoint, body, client = {}, { fields, ...options } = {}) {
    const response = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      // fields: the only parts of the answer wanted, which makes it much smaller.
      headers: { "content-type": "application/json", ...(fields && { "x-goog-fieldmask": fields }) },
      body: JSON.stringify({ context: { client: { ...youtubeClient, ...client } }, ...body }),
      ...options,
    });
    if (response.status === 404) return null;
    if (!response.ok) throw Object.assign(new Error(`YouTube returned ${response.status} for ${endpoint}`), { status: response.status });
    return response.json();
  }

  // The same hidden playlist, but up to 100 videos from it, with lengths. Dates and view
  // counts come as text in the page's language.
  const fetchLibrary = (channelId) => fetchPlaylist(`UULP${channelId.slice(2)}`);
  // And another with the newest first.
  const fetchUploads = (channelId) => fetchPlaylist(`UULF${channelId.slice(2)}`);

  async function fetchPlaylist(id) {
    const playlist = await askYouTube("browse", { browseId: `VL${id}` });
    return findAll(playlist?.contents, "lockupViewModel")
      .map((lockup) => {
        const details = findAll(lockup.metadata, "metadataParts").flat().map((part) => part.text?.content).filter(Boolean);
        return {
          id: lockup.contentId,
          title: lockup.metadata?.lockupMetadataViewModel?.title?.content,
          details: details.slice(-2).join(" · "),
          length: findAll(lockup.contentImage, "thumbnailBadgeViewModel").find((badge) => /^[\d:]+$/.test(badge.text))?.text,
        };
      })
      .filter((video) => video.id && video.title);
  }

  async function fetchFeed(query, limit) {
    const response = await fetch(`/feeds/videos.xml?${query}`);
    // A channel with no public uploads has no feed.
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`Feed returned ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), "text/xml");
    return [...xml.getElementsByTagName("entry")].slice(0, limit).map((entry) => ({
      id: entry.getElementsByTagName("yt:videoId")[0]?.textContent,
      title: entry.getElementsByTagName("title")[0]?.textContent || "",
      published: Date.parse(entry.getElementsByTagName("published")[0]?.textContent),
      views: Number(entry.getElementsByTagName("media:statistics")[0]?.getAttribute("views")) || 0,
      short: (entry.getElementsByTagName("link")[0]?.getAttribute("href") || "").includes("/shorts/"),
    }));
  }

  async function fetchAbout(channelId) {
    const response = await fetch(`/channel/${channelId}`);
    if (!response.ok) throw new Error(`Channel page returned ${response.status}`);
    // The tags we need come early in a very large page, so stop reading once they arrive.
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let html = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      html += value;
      // Only look at the newest text, plus enough overlap to catch a tag split across chunks.
      if (/<meta property="og:description"[^>]*>/.test(html.slice(-value.length - 3000))) {
        reader.cancel().catch(() => {});
        break;
      }
    }
    const page = new DOMParser().parseFromString(html, "text/html");
    const meta = (selector) => page.querySelector(selector)?.content || "";
    return { keywords: meta('meta[name="keywords"]'), description: meta('meta[property="og:description"]') };
  }

  function findAll(node, key, found = []) {
    if (!node || typeof node !== "object") return found;
    if (node[key]) found.push(node[key]);
    for (const child in node) findAll(node[child], key, found);
    return found;
  }

  // The native timeline knows video lengths and how much you have watched, and
  // shows which channels have uploaded since we last looked.
  async function fetchTimeline() {
    const html = await fetch("/feed/subscriptions").then((response) => response.text());
    const json = html.match(/var ytInitialData = (\{.*?\});<\/script>/s)?.[1];
    if (!json) return [];
    return findAll(JSON.parse(json).contents, "lockupViewModel").map((lockup) => ({
      videoId: lockup.contentId,
      channelId: findAll(lockup.metadata, "browseEndpoint").find((end) => end.browseId?.startsWith("UC"))?.browseId,
      length: findAll(lockup.contentImage, "thumbnailBadgeViewModel").find((badge) => /^[\d:]+$/.test(badge.text))?.text,
      progress: findAll(lockup.contentImage, "thumbnailOverlayProgressBarViewModel")[0]?.startPercent,
    }));
  }

  // The first page of your history: what you watched lately and where you stopped.
  async function fetchHistory() {
    const html = await fetch("/feed/history").then((response) => response.text());
    const json = html.match(/var ytInitialData = (\{.*?\});<\/script>/s)?.[1];
    if (!json) return [];
    const videos = findAll(JSON.parse(json).contents, "lockupViewModel").map((lockup) => {
      const [channel, ...details] = findAll(lockup.metadata, "metadataParts").flat().map((part) => part.text?.content).filter(Boolean);
      const channelId = findAll(lockup.metadata, "browseEndpoint").find((end) => end.browseId?.startsWith("UC"))?.browseId;
      return {
        id: lockup.contentId,
        title: lockup.metadata?.lockupMetadataViewModel?.title?.content || "",
        // Other channels in the video ("and SAMMIT") are left out, and views come as a bare "252K".
        details: details.filter((part) => !/^(and|&) /.test(part)).map((part) => (/^[\d.,]+\s?[a-z]?$/i.test(part) ? `${part} views` : part)).join(" · "),
        length: findAll(lockup.contentImage, "thumbnailBadgeViewModel").find((badge) => /^[\d:]+$/.test(badge.text))?.text,
        progress: findAll(lockup.contentImage, "thumbnailOverlayProgressBarViewModel")[0]?.startPercent || 0,
        start: findAll(lockup.rendererContext, "watchEndpoint")[0]?.startTimeSeconds,
        channel: channelId && { id: channelId, title: channel, url: `/channel/${channelId}` },
      };
    });
    // A video watched on two days is listed on both. The newest, listed first, knows where you stopped.
    return videos.filter(({ id }, index) => videos.findIndex((video) => video.id === id) === index);
  }

  // The first hundred videos on your Watch Later list, in its own order.
  async function fetchWatchLater() {
    const html = await fetch("/playlist?list=WL").then((response) => response.text());
    const json = html.match(/var ytInitialData = (\{.*?\});<\/script>/s)?.[1];
    if (!json) return [];
    const text = (part) => part?.simpleText || (part?.runs || []).map((run) => run.text).join("");
    return findAll(JSON.parse(json).contents, "playlistVideoRenderer")
      .map((video) => {
        const channelId = findAll(video.shortBylineText, "browseEndpoint")[0]?.browseId;
        return {
          id: video.videoId,
          title: text(video.title),
          details: text(video.videoInfo),
          length: text(video.lengthText),
          progress: findAll(video.thumbnailOverlays, "thumbnailOverlayResumePlaybackRenderer")[0]?.percentDurationWatched || 0,
          start: video.navigationEndpoint?.watchEndpoint?.startTimeSeconds,
          playable: video.isPlayable !== false,
          channel: channelId && { id: channelId, title: text(video.shortBylineText), url: `/channel/${channelId}` },
        };
      })
      .filter(({ channel, playable }) => channel && playable);
  }

  // ---------- Refresh ----------

  // Also true for profiles saved by an older version, with a group that has since
  // left the word list or without a description.
  function needsSorting(channelId) {
    const profile = state.profiles[channelId];
    return profile?.about === undefined || !Classifier.GROUPS.some((group) => group.id === profile.group);
  }

  async function refreshChannel(channel) {
    const needsProfile = needsSorting(channel.id) || Date.now() - state.profiles[channel.id].at > PROFILE_TTL;
    const [items, about] = await Promise.all([fetchVideos(channel.id), needsProfile ? fetchAbout(channel.id) : null]);
    state.videos[channel.id] = { at: Date.now(), items };
    if (about) {
      const { group } = Classifier.classify({
        title: channel.title,
        ...about,
        videos: items.map((video) => video.title),
      });
      state.profiles[channel.id] = { group, about: about.description.slice(0, 160), at: Date.now() };
    }
  }

  const changed = new Map(); // channelId -> channel you subscribed to, or null if you left it

  async function followPlaying(following) {
    const { watch } = state;
    const { videoId, channelId, author, url, avatar } = await requestFromPage("playing");
    if (!channelId || videoId !== watch?.id) return;
    const channel = { id: channelId, title: author || "", url: url || `/channel/${channelId}`, avatar: avatar || "" };
    if (following) watch.channel = channel;
    await follow(channel, following);
  }

  // channel: null if you left it.
  function setFollowed({ id, channel }) {
    changed.set(id, channel);
    state.channels = state.channels.filter((other) => other.id !== id);
    if (channel) state.channels.push(channel);
    notify();
  }

  // Called when you subscribe to a channel, or unsubscribe from it.
  async function follow(channel, following) {
    const channelId = channel.id;
    const followed = { id: channelId, channel: following ? channel : null };
    setFollowed(followed);
    chrome.storage.local.set({ "subs.followed": { ...followed, at: Date.now() } }); // for other tabs
    if (following) {
      await refreshChannel(channel).catch(() => {});
    }
    notify();
    await save("channels", "videos", "profiles");
  }

  async function runRefresh() {
    state.problem = "";
    const [channels, timeline] = await Promise.all([loadChannels(), fetchTimeline().catch(() => [])]);
    if (channels.length) {
      // The sidebar may not have caught up with what you did since the page loaded.
      const joined = [...changed.values()].filter((channel) => channel && !channels.some(({ id }) => id === channel.id));
      state.channels = [...channels.filter(({ id }) => changed.get(id) !== null), ...joined];
      await save("channels");
    }
    if (!state.channels.length) {
      state.problem = "No subscriptions found. Check that you're signed in, then reload the page.";
      notify();
      return;
    }

    const known = new Set(Object.values(state.videos).flatMap(({ items }) => items.map((video) => video.id)));
    const uploaded = new Set();
    for (const { videoId, channelId, length, progress } of timeline) {
      state.extras[videoId] = { length, progress };
      if (!known.has(videoId)) uploaded.add(channelId);
    }

    const age = ({ id }) => Date.now() - (state.videos[id]?.at || 0);
    const queue = state.channels
      .filter((channel) => {
        const limit = uploaded.has(channel.id) ? FEED_RECHECK : VIDEOS_TTL;
        return needsSorting(channel.id) || age(channel) > limit;
      })
      // Channels with new uploads first, so the top of the page is right soonest.
      .sort((a, b) => uploaded.has(b.id) - uploaded.has(a.id));

    // On the first visit, everything has to be read before anything is known.
    const unread = state.channels.filter(({ id }) => !state.videos[id]).length;
    const urgent = unread > state.channels.length * 0.2 ? queue.length : queue.filter(({ id }) => uploaded.has(id)).length;
    if (!urgent) state.current = true;

    let failed = 0;
    let next = 0;
    state.progress = { done: 0, total: queue.length, first: unread === state.channels.length };
    notify();
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (next < queue.length) {
          const channel = queue[next++];
          await refreshChannel(channel).catch(() => failed++);
          state.progress.done++;
          if (state.progress.done >= urgent) state.current = true;
          if (state.progress.done % 40 === 0) await save("videos", "profiles");
          notify();
        }
      })
    );

    // Forget lengths of videos that no longer appear anywhere.
    const current = new Set(Object.values(state.videos).flatMap(({ items }) => items.map((video) => video.id)));
    for (const id in state.extras) if (!current.has(id)) delete state.extras[id];

    state.progress = null;
    if (failed) state.problem = `Couldn't update ${failed} of ${queue.length} channels. Reload the page to try again.`;
    await save("videos", "profiles", "extras");
    notify();
    loadPopular();
    prepareSimilar();
  }

  function refresh() {
    running ??= runRefresh()
      .catch((error) => {
        console.error("[YouTube subscriptions]", error);
        state.progress = null;
        state.current = true;
        state.problem = "Couldn't update your subscriptions. Reload the page to try again.";
        notify();
      })
      .finally(() => (running = null));
    return running;
  }

  // ---------- Best of ----------

  const popularTried = new Set(); // since the page loaded, so failures aren't retried in a loop
  const popularDone = new Set(); // tried, and answered or failed
  let popularFirst = null; // the open group, which is loaded before the others
  let popularWorkers = 0;

  const needsPopular = ({ id }) => {
    const known = state.popular[id];
    const limit = known?.items.length ? POPULAR_TTL : POPULAR_EMPTY_TTL;
    return !popularTried.has(id) && (!known || Date.now() - known.at > limit);
  };

  const popularReady = (channel) =>
    popularDone.has(channel.id) || (!popularTried.has(channel.id) && !needsPopular(channel));

  // Loads the open group straight away, and everything else once the page is up to date.
  function loadPopular(groupId = popularFirst) {
    popularFirst = groupId;
    while (popularWorkers < PARALLEL) {
      popularWorkers++;
      popularWorker().finally(() => popularWorkers--);
    }
  }

  async function popularWorker() {
    let loaded = 0;
    while (true) {
      const waiting = state.channels.filter(needsPopular);
      const channel = waiting.find(({ id }) => groupOf(id) === popularFirst) || (!state.progress && waiting[0]);
      if (!channel) break;
      popularTried.add(channel.id);
      try {
        state.popular[channel.id] = { items: await fetchPopular(channel.id), at: Date.now() };
        if (++loaded % 10 === 0) await save("popular");
      } catch {
        // Tried again next time the page loads.
      }
      popularDone.add(channel.id);
      if (groupOf(channel.id) === popularFirst) notify();
    }
    if (loaded) await save("popular");
  }

  const median = (numbers) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] || 0;

  // What a video on this channel normally gets, ignoring ones too new to have settled.
  function usualViews(channelId) {
    const settled = (state.videos[channelId]?.items || []).filter(
      (video) => !video.short && Date.now() - video.published > 3 * 24 * HOUR
    );
    const sample = settled.length >= 3 ? settled : state.popular[channelId]?.items || [];
    return Math.max(1, median(sample.map((video) => video.views)));
  }

  // The same number all day for one video, from 0 to 1, so the mix changes daily but
  // doesn't jump around while you're looking at it.
  function dailyChance(videoId) {
    let hash = 0;
    for (const letter of new Date().toDateString() + videoId) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) | 0;
    return (Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0) / 2 ** 32;
  }

  // Standout videos of any age. Each is scored against its own channel's usual views,
  // and every channel gets a turn before any gets a second one.
  function best(channels) {
    const videos = channels.map((channel) => {
      const usual = usualViews(channel.id);
      return (state.popular[channel.id]?.items || []).map((video) => ({
        ...video,
        ...state.extras[video.id],
        channel,
        score: Math.log2(1 + video.views / usual) + 2 * dailyChance(video.id),
      }));
    });
    return { videos: takeTurns(videos), waiting: channels.filter((channel) => !popularReady(channel)).length };
  }

  const FEATURED = 5;
  const featuredLists = new Map(); // groupId, or null for all of them -> its videos

  // For the top of the page: new videos doing well for their channel, one from each group,
  // or from each channel inside a group. Settled once your channels are up to date.
  function featured(groupId = null) {
    if (featuredLists.has(groupId)) return featuredLists.get(groupId);
    const from = groups().filter(({ id }) => (groupId ? id === groupId : id !== "other"));
    const score = (video) =>
      Math.log2((video.views + 1) / usualViews(video.channel.id)) - (Date.now() - video.published) / (2 * DAY) + dailyChance(video.id);
    const ranked = from
      .flatMap(({ id, name, videos }) => videos.filter((video) => !video.short).map((video) => ({ ...video, groupId: id, group: name })))
      .filter((video) => video.published && !isSeen(video))
      .map((video) => ({ ...video, score: score(video) }))
      .sort((a, b) => b.score - a.score);
    const used = new Set();
    const videos = ranked
      .filter((video) => {
        const source = groupId ? video.channel.id : video.groupId;
        return !used.has(source) && used.add(source);
      })
      .slice(0, FEATURED);
    if (state.current) featuredLists.set(groupId, videos);
    return videos;
  }

  // lists: one per channel. Videos you've opened go last.
  function takeTurns(lists) {
    const inTurn = (keep) =>
      lists
        .flatMap((list) =>
          list
            .filter(keep)
            .sort((a, b) => b.score - a.score)
            .map((video, turn) => ({ ...video, turn }))
        )
        .sort((a, b) => a.turn - b.turn || b.score - a.score);
    return [...inTurn((video) => !isSeen(video)), ...inTurn(isSeen)];
  }

  // ---------- Topics ----------

  // channelId -> its 100 most-watched videos. Large, so each channel is stored on its
  // own and only read for groups you open.
  const library = new Map();
  const libraryTried = new Set();
  const libraryKey = (channelId) => `subs.library.${channelId}`;

  let libraryLoading = Promise.resolve();

  function loadLibrary(groupId) {
    const members = state.channels.filter(({ id }) => groupOf(id) === groupId && !libraryTried.has(id));
    if (members.length) libraryLoading = Promise.all([libraryLoading, readLibrary(members)]);
    return libraryLoading;
  }

  async function readLibrary(members) {
    members.forEach(({ id }) => libraryTried.add(id));

    const stored = await chrome.storage.local.get(members.map(({ id }) => libraryKey(id)));
    const queue = members.filter(({ id }) => {
      const known = stored[libraryKey(id)];
      const fresh = known && Date.now() - known.at < (known.items.length ? POPULAR_TTL : POPULAR_EMPTY_TTL);
      if (fresh) library.set(id, known.items);
      return !fresh;
    });
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (queue.length) {
          const { id } = queue.shift();
          try {
            const items = await fetchLibrary(id);
            library.set(id, items);
            await chrome.storage.local.set({ [libraryKey(id)]: { at: Date.now(), items } });
          } catch {
            library.set(id, []); // Recent and popular videos can still be matched.
          }
        }
      })
    );
    notify();
  }

  const libraryReady = (channels) => channels.every(({ id }) => library.has(id));

  // Everything known about a channel's long videos, most watched first, then recent ones.
  function allVideos(channel) {
    const videos = new Map();
    const lists = [library.get(channel.id), state.popular[channel.id]?.items, state.videos[channel.id]?.items];
    for (const video of lists.flatMap((list) => list || [])) {
      videos.set(video.id, { ...videos.get(video.id), ...video, ...state.extras[video.id], channel });
    }
    return [...videos.values()];
  }

  const titlesOf = (channels) =>
    channels.map((channel) => ({
      title: channel.title,
      videos: allVideos(channel).filter((video) => !video.short).map((video) => video.title),
    }));

  const recentTitles = (channels) =>
    channels.map(({ id, title }) => ({ title, videos: (state.videos[id]?.items || []).map((video) => video.title) }));

  const automatic = new Map(); // groupId -> { key, topics }

  function topicsFor(group) {
    if (state.topics[group.id]) return state.topics[group.id];
    if (!libraryReady(group.channels)) return [];
    const key = group.channels.map(({ id }) => id).join();
    if (automatic.get(group.id)?.key !== key) {
      const inside = new Set(group.channels.map(({ id }) => id));
      const topics = Topics.suggest({
        groupName: group.name,
        channels: titlesOf(group.channels),
        elsewhere: recentTitles(state.channels.filter(({ id }) => !inside.has(id))),
      });
      automatic.set(group.id, { key, topics });
    }
    return automatic.get(group.id).topics;
  }

  // YouTube's "7 years ago" or "3 mo ago", as a time. Other languages return 0 and sort last.
  function roughTime(details = "") {
    const [, count, unit] = details.match(/(\d+) ?(min|h|d|w|mo|y)[a-z]* ago/) || [];
    const hours = { min: 1 / 60, h: 1, d: 24, w: 168, mo: 730, y: 8766 };
    return unit ? Date.now() - count * hours[unit] * HOUR : 0;
  }

  function videosOnTopic(channels, topic, { latest, shorts }) {
    const matches = Topics.matcher(topic.words);
    const found = channels.map((channel) =>
      allVideos(channel)
        .map((video, rank) => ({ ...video, score: 1 - rank / 100 + 0.3 * dailyChance(video.id) }))
        .filter((video) => matches(video.title) && (!video.short || (latest && shorts)))
    );
    if (latest) {
      const time = (video) => video.published || roughTime(video.details);
      return found.flat().sort((a, b) => time(b) - time(a));
    }
    return takeTurns(found);
  }

  function setTopics(groupId, topics) {
    if (topics) state.topics[groupId] = topics;
    else delete state.topics[groupId];
    notify();
    return save("topics");
  }

  const topicsPrompt = (group) =>
    Agent.buildTopicsPrompt({
      groupName: group.name,
      channels: titlesOf(group.channels).map(({ title, videos }) => ({
        title,
        // The recent ones are at the end; show some of both.
        videos: [...videos.slice(0, 30), ...videos.slice(30).slice(-10), ...videos.slice(30, -10)],
      })),
      topics: Topics.format(topicsFor(group)),
    });

  function markOpened(videoId) {
    state.opened[videoId] = Date.now();
    return save("opened");
  }

  // ---------- Why not try? ----------

  // groupId -> { status: "loading" | "failed" | "ready", at, members, items }
  // Each item: { id, title, url, avatar, subscribers, from: [channelId], topics: [name], fit, videos }
  const similar = new Map();
  const similarKey = (groupId) => `subs.similar.${groupId}`;

  async function each(list, run, atOnce = SIMILAR_AT_ONCE) {
    const queue = [...list];
    let failed = 0;
    await Promise.all(
      Array.from({ length: atOnce }, async () => {
        while (queue.length) await run(queue.shift()).catch(() => failed++);
      })
    );
    return failed;
  }

  function pickSome(list, count) {
    const rest = [...list];
    return Array.from({ length: Math.min(count, rest.length) }, () => rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
  }

  // The channels YouTube shows next to a video. Sent without your cookies, so it can't
  // touch your history and your history doesn't steer the answer.
  async function fetchRelated(videoId) {
    const page = await askYouTube("next", { videoId }, {}, {
      credentials: "omit",
      fields: "contents.twoColumnWatchNextResults.secondaryResults",
    });
    return findAll(findAll(page, "secondaryResults"), "lockupViewModel").map((lockup) => ({
      channelId: findAll(lockup.metadata, "browseEndpoint").find((end) => end.browseId?.startsWith("UC"))?.browseId,
      title: lockup.metadata?.lockupMetadataViewModel?.title?.content || "",
    }));
  }

  // YouTube shows popular channels next to popular videos, so small ones have to be
  // searched for. Two searches: any time, and this year.
  // YouTube refuses these for a while if a network sends many, and takes up to ten seconds
  // to say so. Then none are sent for an hour, from any tab.
  let refusal = new AbortController();
  let pausedUntil = 0;
  const searchesPaused = () => Date.now() < pausedUntil;

  async function searchSmall(query) {
    if (searchesPaused()) throw new Error("Searches are paused");
    const options = { credentials: "omit", fields: "contents", signal: refusal.signal };
    const pages = await Promise.all(
      ["EgIQAQ==", "EgQIBRAB"].map((params) => askYouTube("search", { query, params }, { hl: "en" }, options))
    ).catch((error) => {
      if ([403, 429].includes(error.status) && !searchesPaused()) {
        pausedUntil = Date.now() + SEARCH_PAUSE;
        chrome.storage.local.set({ "subs.searchesPaused": pausedUntil });
        refusal.abort(); // The others on their way would only be refused too.
        refusal = new AbortController();
      }
      throw error;
    });
    return findAll(pages, "videoRenderer")
      .filter((video) => parseInt((video.viewCountText?.simpleText || "").replace(/,/g, ""), 10) < SMALL_VIEWS)
      .map((video) => ({
        channelId: findAll(video.ownerText, "browseEndpoint")[0]?.browseId,
        title: (video.title?.runs || []).map((run) => run.text).join(""),
      }));
  }

  // Asks for the channel's Posts tab, the lightest page that has its details. In English,
  // because the subscriber count only comes as text.
  async function fetchChannel(channelId) {
    const page = await askYouTube("browse", { browseId: channelId, params: "Egljb21tdW5pdHnyBgQKAkoA" }, { hl: "en" }, {
      credentials: "omit",
      fields: "metadata,header",
    });
    const about = page?.metadata?.channelMetadataRenderer;
    if (!about) throw new Error("No channel details");
    const count = findAll(page.header, "content")
      .map((text) => String(text).match(/^([\d.,]+)([KMB]?) subscribers?$/))
      .find(Boolean);
    return {
      id: channelId,
      title: about.title,
      url: `/channel/${channelId}`,
      avatar: (about.avatar?.thumbnails?.[0]?.url || "").replace(/=s\d+/, "=s176"),
      subscribers: count ? Number(count[1].replace(/,/g, "")) * { "": 1, K: 1e3, M: 1e6, B: 1e9 }[count[2]] : 0,
    };
  }

  // Calls onFound(items) whenever there are a few more to show. Looks in two places at the
  // same time, next to the group's videos and in searches, as either can be slow. Each has a
  // quick first round and a thorough second one.
  // quick: only the first round. ahead: without searches, which YouTube minds most.
  async function findSimilar(group, { quick, ahead }, onFound) {
    const followed = new Set(state.channels.map(({ id }) => id));
    const inside = new Set(group.channels.map(({ id }) => id));
    const likeness = Topics.likeness({
      channels: titlesOf(group.channels),
      elsewhere: recentTitles(state.channels.filter(({ id }) => !inside.has(id))),
    });
    // Newcomers must look about as much like the group as its own channels do. A handful
    // of channels is too few to measure that from.
    const own = median(recentTitles(group.channels).map(({ videos }) => likeness(videos)));
    const enough = group.channels.length < 5 ? 0.3 : Math.max(0.2, own * 0.65);

    // How well a channel would suit your other groups, measured the same way.
    const measure = (id, channels) => {
      const members = new Set(channels.map((channel) => channel.id));
      const like = Topics.likeness({
        channels: recentTitles(channels),
        elsewhere: recentTitles(state.channels.filter((channel) => !members.has(channel.id))),
      });
      const usual = Math.max(0.1, median(recentTitles(channels).map(({ videos }) => like(videos))));
      return { id, suits: (titles, nearby) => (like(titles) + like(nearby)) / usual };
    };
    const measures = groups()
      .filter(({ id, channels }) => id !== "other" && channels.length >= 5)
      .map(({ id, channels }) => measure(id, channels));

    // Titles alone mislead: "Pro setups compared" is as likely to be about carp fishing as
    // about computers, and words no channel of yours uses can't count against it. What
    // YouTube shows next to a channel's videos gives its real subject away.
    // The limits here come from 1,100 suggestions for 20 hand-sorted groups.
    const belongs = ({ titles, like, nearby, from }) => {
      const known = nearby.length >= 5;
      const surroundings = known ? Math.min(2.5, likeness(nearby) / enough) : 1;
      if (like / enough + surroundings + 0.15 * Math.min(4, from) < 2.1) return false;
      if (from >= 4) return true; // YouTube shows it next to many of the group's channels.
      const suits = ({ suits }) => suits(titles, known ? nearby : titles);
      const here = measures.find(({ id }) => id === group.id);
      const elsewhere = Math.max(0, ...measures.filter(({ id }) => id !== group.id).map(suits));
      return !here || elsewhere < 1.5 || elsewhere < 3 * suits(here);
    };

    // One video from every channel, then a second from each, so any first few are a fair sample.
    const perChannel = Math.min(4, Math.max(1, Math.floor(SIMILAR_SEEDS / group.channels.length)));
    const picked = pickSome(group.channels, SIMILAR_SEEDS).map((channel) =>
      pickSome(allVideos(channel).filter((video) => !video.short).slice(0, 30), perChannel)
    );
    const seeds = Array.from({ length: perChannel }, (_, turn) => picked.map((list) => list[turn]).filter(Boolean)).flat();
    // Groups with too few channels for topics are searched by their own videos' titles.
    const topics = topicsFor(group).slice(0, 12).map(({ name }) => ({ query: `${group.name} ${name}`, topic: name }));
    const searches = topics.length ? topics : pickSome(seeds, 8).map(({ title, channel }) => ({ query: title, from: channel.id }));

    const related = new Map(); // channelId -> { id, from, topics, titles }
    const small = new Map();
    const note = (found, videos, { from, topic }) => {
      for (const { channelId, title } of videos) {
        if (!channelId?.startsWith("UC") || followed.has(channelId)) continue;
        if (!found.has(channelId)) found.set(channelId, { id: channelId, from: new Set(), topics: new Set(), titles: [] });
        if (from) found.get(channelId).from.add(from);
        if (topic) found.get(channelId).topics.add(topic);
        found.get(channelId).titles.push(title);
      }
    };
    const mostPromising = (found, limit) => {
      const promise = ({ from, topics, titles }) => (from.size + topics.size) * (0.3 + likeness(titles));
      return [...found.values()].sort((a, b) => promise(b) - promise(a)).slice(0, limit);
    };

    const checked = new Map(); // channelId -> its item, or null if it isn't similar enough
    const why = (id) => {
      const from = [...(related.get(id)?.from || []), ...(small.get(id)?.from || [])];
      return { from: [...new Set(from)], topics: [...(small.get(id)?.topics || [])] };
    };
    let stopped = false;
    let shown = 0;
    const publish = (atLeast = 1) => {
      const items = [...checked].filter(([, item]) => item);
      if (stopped || items.length < shown + atLeast) return;
      shown = items.length;
      onFound(
        items.map(([id, { like, ...item }]) => {
          const { from, topics } = why(id);
          return { ...item, from, topics, fit: like * Math.log2(1 + from.length + topics.length) };
        })
      );
    };

    const examine = async (id) => {
      const recent = await fetchVideos(id);
      const titles = recent.map((video) => video.title);
      const like = likeness(titles);
      if (recent.length < 3 || like < enough) return;
      const example = recent.find((video) => !video.short) || recent[0];
      const [channel, popular, beside] = await Promise.all([
        fetchChannel(id),
        // Only for choosing which videos to show. Recent ones will do if it's slow.
        Promise.race([fetchPopular(id).catch(() => []), new Promise((resolve) => setTimeout(resolve, 2000, []))]),
        fetchRelated(example.id).catch(() => []),
      ]);
      if (channel.subscribers < SIMILAR_MIN_SUBSCRIBERS) return;
      const nearby = beside.filter(({ channelId }) => channelId !== id).map(({ title }) => title);
      if (!belongs({ titles, like, nearby, from: why(id).from.length })) return;
      // Most watched first, but only what the group is about: channels change subject.
      const videos = [...popular, ...recent.filter((video) => !video.short)].sort(
        (a, b) => (likeness([b.title]) > 0.25) - (likeness([a.title]) > 0.25)
      );
      checked.set(id, {
        ...channel,
        like,
        videos: videos.filter((video, index) => videos.findIndex(({ id }) => id === video.id) === index).slice(0, SIMILAR_VIDEOS),
      });
      publish(SIMILAR_TOGETHER);
    };

    async function examineBest(found, limit) {
      const waiting = mostPromising(found, limit).map(({ id }) => id).filter((id) => !checked.has(id));
      for (const id of waiting) checked.set(id, null); // So the other search doesn't take it too.
      const failed = await each(waiting, (id) =>
        examine(id).catch((error) => {
          checked.delete(id);
          throw error;
        })
      );
      if (failed && failed >= waiting.length / 2) throw new Error("Couldn't load similar channels");
      publish();
    }

    const rounds = (list, first) => (quick ? [list.slice(0, first)] : [list.slice(0, first), list.slice(first)]);

    async function lookBeside() {
      for (const [round, some] of rounds(seeds, FIRST_ROUND.seeds).entries()) {
        const failed = await each(some, async ({ id, channel }) => note(related, await fetchRelated(id), { from: channel.id }));
        if (failed && failed >= some.length / 2) throw new Error("Couldn't load related videos");
        await examineBest(related, round ? SIMILAR_CHECKED : FIRST_ROUND.related);
      }
    }

    // Without the searches there are fewer small channels, but still something to show.
    async function lookInSearch() {
      for (const [round, some] of rounds(searches, FIRST_ROUND.searches).entries()) {
        await each(some, async ({ query, ...reason }) => stopped || note(small, await searchSmall(query), reason), SEARCHES_AT_ONCE);
        if (stopped) return;
        await examineBest(small, round ? SMALL_CHECKED : FIRST_ROUND.small);
      }
    }

    try {
      await Promise.all([lookBeside(), !ahead && lookInSearch()]);
    } finally {
      stopped = true;
    }
  }

  const isCurrent = (stored, members) =>
    stored?.version === SIMILAR_VERSION &&
    Date.now() - stored.at < SIMILAR_TTL &&
    // Sorting again can fill a group with quite different channels.
    members.filter((id) => stored.members.includes(id)).length >= members.length * 0.7;

  const wanted = new Set(); // groups you opened while only a few were being looked for

  // more: look again from other videos, and add to what's already there.
  // quick: a few will do. Opening the group's own page finds the rest.
  // ahead: nobody is waiting for it.
  async function loadSimilar(groupId, { more = false, quick = false, ahead = false } = {}) {
    const known = similar.get(groupId);
    if (known?.status === "loading" && !quick) wanted.add(groupId);
    if (known?.status === "loading" || (known && !more && (ahead || (quick && !known.ahead) || !known.quick))) return;
    similar.set(groupId, { items: [], ...known, status: "loading" });
    notify();
    try {
      const saved = await chrome.storage.local.get([similarKey(groupId), "subs.searchesPaused"]);
      pausedUntil = saved["subs.searchesPaused"] || 0;
      const stored = known?.at ? known : saved[similarKey(groupId)];
      // Comparing with your other groups needs their videos. Slightly old ones will do.
      const unread = state.channels.filter(({ id }) => !state.videos[id]).length;
      if (unread > state.channels.length * 0.2) await running;
      const group = groups().find(({ id }) => id === groupId);
      if (!group) return void similar.delete(groupId);
      const members = group.channels.map(({ id }) => id);
      const current = isCurrent(stored, members);
      if (current) {
        // Home wants small channels too, which only searches find.
        const enough = !more && (ahead || (quick && !stored.ahead) || !stored.quick);
        similar.set(groupId, { ...stored, status: enough ? "ready" : "loading" });
        if (enough) return;
        notify();
      }
      // Full video lists make better matches, but aren't worth a long wait.
      await Promise.race([loadLibrary(groupId), new Promise((resolve) => setTimeout(resolve, 1500))]);

      const items = new Map((current ? stored.items : known?.items || []).map((item) => [item.id, item]));
      let batch = Math.max(0, ...[...items.values()].map((item) => item.batch || 0));
      await findSimilar(group, { quick, ahead }, (found) => {
        batch++;
        for (const item of found) {
          const shown = items.get(item.id);
          const from = [...new Set([...(shown?.from || []), ...item.from])];
          // What's on screen keeps its place; newcomers go below it.
          items.set(item.id, shown ? { ...item, from, fit: shown.fit, batch: shown.batch } : { ...item, batch });
        }
        similar.set(groupId, { items: [...items.values()], status: "loading" });
        notify();
      });
      // Without searches, small channels are missing. Those are looked for again tomorrow.
      const at = searchesPaused() ? Date.now() - SIMILAR_TTL + DAY : Date.now();
      const result = { at, version: SIMILAR_VERSION, quick, ahead, members, items: [...items.values()] };
      similar.set(groupId, { ...result, status: "ready" });
      // On the next visit they're all ranked together.
      const unordered = result.items.map(({ batch, ...item }) => item);
      await chrome.storage.local.set({ [similarKey(groupId)]: { ...result, items: unordered } });
    } catch (error) {
      console.warn("[YouTube similar channels]", error);
      // If nobody asked yet, it's tried again when they do.
      if (ahead) similar.delete(groupId);
      else similar.set(groupId, { ...similar.get(groupId), status: "failed" });
    } finally {
      if (!quick) wanted.delete(groupId);
      notify();
    }
    if (wanted.delete(groupId)) await loadSimilar(groupId);
  }

  // Finds a few suggestions for the group you're looking at, and then for others, so
  // they're there when you open them.
  let aheadTimer = 0;
  let aheadGroup = null;

  function prepareSimilar(groupId) {
    if (groupId) aheadGroup = groupId;
    clearTimeout(aheadTimer);
    aheadTimer = setTimeout(() => prepareNext().catch((error) => console.warn("[YouTube similar channels]", error)), groupId ? 3000 : 30e3);
  }

  async function prepareNext() {
    const later = (wait) => (aheadTimer = setTimeout(() => prepareNext().catch(() => {}), wait));
    const busy = running || popularWorkers || [...similar.values()].some(({ status }) => status === "loading");
    if (document.hidden || busy) return void later(10e3);

    const options = groups().filter(({ id, channels }) => id === aheadGroup || (id !== Classifier.OTHER && channels.length >= 3));
    const first = options.find(({ id }) => id === aheadGroup);
    const stored = await chrome.storage.local.get(["subs.ahead", "subs.searchesPaused", ...options.map(({ id }) => similarKey(id))]);
    if (Date.now() < stored["subs.searchesPaused"]) return; // YouTube has had enough for now.
    const known = stored["subs.ahead"];
    const done = known?.date === todaysDate() ? known : { date: todaysDate(), count: 0, at: 0 }; // by any tab

    const missing = ({ id, channels }) => !similar.has(id) && !isCurrent(stored[similarKey(id)], channels.map((channel) => channel.id));
    const isFirst = first && missing(first);
    const group = isFirst ? first : options.find(missing);
    if (!group || done.count >= AHEAD_A_DAY * (isFirst ? 2 : 1)) return;
    const wait = done.at + AHEAD_GAP - Date.now();
    if (!isFirst && wait > 0) return void later(wait);

    await chrome.storage.local.set({ "subs.ahead": { ...done, count: done.count + 1, at: Date.now() } });
    await loadSimilar(group.id, { quick: true, ahead: true });
    if (similar.has(group.id)) later(AHEAD_GAP); // Otherwise it failed, so leave YouTube alone.
  }

  const SIZES = { small: [0, 50e3], medium: [50e3, 500e3], large: [500e3, Infinity] };

  // Suggested channels, first found first, then best fits, taking turns between small,
  // medium and large ones so the famous don't fill the page.
  function similarTo(groupId, { size, channelId } = {}) {
    const { status, items = [] } = similar.get(groupId) || { status: "loading" };
    const titles = new Map(state.channels.map(({ id, title }) => [id, title]));
    const fits = items
      .filter(({ id, from }) => !titles.has(id) && !state.dismissed[id] && (!channelId || from.includes(channelId)))
      .sort((a, b) => b.fit - a.fit);
    const inTurn = (list) => {
      const bySize = Object.entries(SIZES)
        .filter(([name]) => !size || name === size)
        .map(([, [from, to]]) => list.filter(({ subscribers }) => subscribers >= from && subscribers < to));
      return list.flatMap((_, turn) => bySize.map((sized) => sized[turn]).filter(Boolean));
    };
    const batches = [...new Set(fits.map(({ batch = 0 }) => batch))].sort((a, b) => a - b);
    const channels = batches.flatMap((number) => inTurn(fits.filter(({ batch = 0 }) => batch === number)));
    return {
      status,
      channels: channels.map((channel) => ({ ...channel, from: channel.from.map((id) => titles.get(id)).filter(Boolean) })),
    };
  }

  function dismiss(channelId, dismissed = true) {
    if (dismissed) state.dismissed[channelId] = Date.now();
    else delete state.dismissed[channelId];
    notify();
    return save("dismissed");
  }

  // ---------- Tidying up ----------

  const QUIET = 365 * DAY; // since its last video
  const WATCHING_TTL = 7 * DAY;
  const FEWEST = 5; // videos, before not having watched any means something

  // How many of a channel's newest videos, up to 100, YouTube marks as watched. Only the
  // numbers are kept. Searched as text, as reading each page in full would take far longer.
  async function fetchWatching(channelId) {
    const response = await fetch(`/playlist?list=UULF${channelId.slice(2)}`);
    if (!response.ok) throw new Error(`Playlist returned ${response.status}`);
    const json = (await response.text()).match(/var ytInitialData = (\{.*?\});<\/script>/s)?.[1];
    if (!json) throw new Error("No videos in the page");
    const videos = json.split(/"(?:lockupViewModel|playlistVideoRenderer)":/).slice(1);
    return { total: videos.length, watched: videos.filter((video) => /"thumbnailOverlay(?:ProgressBarViewModel|ResumePlaybackRenderer)":/.test(video)).length };
  }

  let tidyLoading = null;
  let tidyFailed = new Set(); // not tried again until asked

  // retry: also the channels that couldn't be checked before.
  function loadTidy({ retry = false } = {}) {
    if (retry) tidyFailed = new Set();
    tidyLoading ??= runTidy()
      .catch((error) => console.error("[YouTube subscriptions]", error))
      .finally(() => (tidyLoading = null));
    return tidyLoading;
  }

  async function runTidy() {
    const queue = state.channels.filter(({ id }) => !tidyFailed.has(id) && !(Date.now() - state.watching[id]?.at < WATCHING_TTL));
    if (!queue.length) return;
    state.tidying = { done: 0, total: queue.length };
    notify();
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (queue.length) {
          const { id } = queue.shift();
          try {
            state.watching[id] = { at: Date.now(), ...(await fetchWatching(id)) };
          } catch {
            tidyFailed.add(id);
          }
          if (++state.tidying.done % 10 === 0) notify();
          if (state.tidying.done % 60 === 0) await save("watching");
        }
      })
    );
    state.tidying = null;
    const followed = new Set(state.channels.map(({ id }) => id));
    for (const id in state.watching) if (!followed.has(id)) delete state.watching[id];
    notify();
    await save("watching");
  }

  // Channels you might not need any more, most obvious first. known: false if YouTube marks
  // nothing at all as watched, such as when your history is off.
  function tidyUp() {
    const known = state.channels.some(({ id }) => state.watching[id]?.watched);
    const names = new Map(allGroups().map(({ id, name }) => [id, name]));
    const recent = new Set(state.history.map(({ channel }) => channel?.id));
    const items = state.channels.flatMap((channel) => {
      const { id } = channel;
      const feed = state.videos[id];
      const watching = state.watching[id];
      if (!feed) return []; // Not read yet.
      const videos = feed.items;
      const newest = Math.max(0, ...videos.map(({ published }) => published || 0));
      // YouTube's feeds are sometimes missing for a while, so an empty one isn't enough.
      const empty = !videos.length && watching?.total === 0;
      const quiet = empty || (newest > 0 && Date.now() - newest > QUIET);
      const opened = recent.has(id) || videos.some((video) => state.opened[video.id] || state.extras[video.id]?.progress);
      const unwatched = known && watching?.total >= FEWEST && !watching.watched && !opened;
      if (!quiet && !unwatched) return [];
      const lately = videos.filter(({ published }) => published > Date.now() - 30 * DAY).length;
      return [{ channel, group: names.get(groupOf(id)), quiet, unwatched, empty, newest, total: watching?.total, lately, many: lately >= VIDEOS_PER_CHANNEL, videos: videos.slice(0, 3), kept: Boolean(state.kept[id]) }];
    });
    items.sort((a, b) => b.quiet + b.unwatched - (a.quiet + a.unwatched) || b.quiet - a.quiet || (a.quiet ? a.newest - b.newest : b.lately - a.lately) || a.channel.title.localeCompare(b.channel.title));
    return { items, known, failed: state.channels.filter(({ id }) => tidyFailed.has(id)).length };
  }

  function keep(channelId, kept = true) {
    if (kept) state.kept[channelId] = Date.now();
    else delete state.kept[channelId];
    notify();
    return save("kept");
  }

  // ---------- Home ----------

  const PICKS = 12;
  let watched = new Set(); // video ids from your history
  let homeLoading = null;

  const todaysDate = () => new Date().toDateString();
  const today = () => (state.today?.date === todaysDate() ? state.today : null);
  const isSeen = (video) => Boolean(state.opened[video.id] || video.progress || watched.has(video.id));

  // One video from each group in turn, alternating something new with an older standout.
  // Never two from one channel. Bigger groups come up more often.
  function choosePicks() {
    const speed = ({ published, views, channel }) =>
      // How it's doing for its age, compared with what this channel usually gets.
      Math.log2(1 + views / (usualViews(channel.id) * Math.min(1, Math.max(0.1, (Date.now() - published) / (2 * DAY)))));
    const lists = groups()
      .map(({ id, name, channels, videos }) => ({
        name,
        fresh: videos
          .filter((video) => !video.short && video.views && video.published > Date.now() - 2 * DAY && !isSeen(video))
          .map((video) => ({ ...video, score: speed(video) + dailyChance(video.id) }))
          .sort((a, b) => b.score - a.score),
        classics: best(channels).videos.filter((video) => video.published < Date.now() - 60 * DAY && !isSeen(video)),
        turn: dailyChance(id) ** (1 / Math.sqrt(channels.length)),
      }))
      .sort((a, b) => b.turn - a.turn);

    const picks = [];
    const used = new Set();
    for (let round = 0; round < PICKS; round++) {
      for (const { name, fresh, classics } of lists) {
        if (picks.length === PICKS) return picks;
        const order = picks.length % 2 ? [classics, fresh] : [fresh, classics];
        const video = order.map((list) => list.find(({ channel }) => !used.has(channel.id))).find(Boolean);
        if (!video) continue;
        used.add(video.channel.id);
        const { id, title, published, views, length, channel } = video;
        picks.push({ id, title, published, views, length, channel, group: name });
      }
    }
    return picks;
  }

  // A small, a medium and a large channel, each from a different group.
  async function chooseTryout() {
    const options = groups()
      .filter(({ id, channels }) => id !== Classifier.OTHER && channels.length >= 3)
      .sort((a, b) => dailyChance(`try ${b.id}`) - dailyChance(`try ${a.id}`))
      .slice(0, 5); // Each may take a few dozen requests, so don't go through them all.
    const chosen = [];
    for (const size of Object.keys(SIZES)) {
      for (const group of options.filter(({ name }) => !chosen.some((channel) => channel.group === name))) {
        await loadSimilar(group.id, { quick: true });
        const channel = similarTo(group.id, { size }).channels.find(
          ({ id }) => !(Date.now() - state.suggested[id] < SIMILAR_TTL) && !chosen.some((other) => other.id === id)
        );
        if (!channel) continue;
        chosen.push({ ...channel, group: group.name });
        break;
      }
    }
    return chosen;
  }

  async function runHome() {
    fetchWatchLater()
      .then((videos) => {
        state.later = videos;
        notify();
      })
      .catch(() => {});
    state.history = await fetchHistory().catch(() => []);
    watched = new Set(state.history.map(({ id }) => id));
    notify();

    if (!today()) {
      // Older standouts come from the most-watched lists, which load after everything else.
      const ready = () => state.current && state.channels.filter(popularReady).length >= state.channels.length * 0.6;
      while (!ready()) {
        if (!running && !state.channels.length) return; // Signed out, or no subscriptions.
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      state.today = { date: todaysDate(), picks: choosePicks() };
      notify();
      await save("today");
    }

    const page = state.today;
    if (page.tryout) return;
    const tryout = await chooseTryout();
    if (!tryout.length) return; // Tried again next time.
    page.tryout = tryout;
    for (const { id } of tryout) state.suggested[id] = Date.now();
    notify();
    await save("today", "suggested");
  }

  function loadHome() {
    homeLoading ??= runHome()
      .catch((error) => console.error("[YouTube subscriptions]", error))
      .finally(() => (homeLoading = null));
    return homeLoading;
  }

  const unfinished = () => state.history.filter(({ progress, channel }) => channel && progress >= 5 && progress <= 90);

  // Leaves out finished videos, and ones already offered under "Carry on watching".
  function watchLater(shown) {
    const offered = new Set(shown.map(({ id }) => id));
    return state.later.filter(({ id, progress }) => progress <= 90 && !offered.has(id));
  }

  function tryoutToday() {
    const followed = new Set(state.channels.map(({ id }) => id));
    return (today()?.tryout || []).filter(({ id }) => !followed.has(id) && !state.dismissed[id]);
  }

  // ---------- Watch page ----------

  const ALONGSIDE = 12; // videos in each list next to the player

  // Asks bridge.js, which can see what YouTube's own page knows.
  function requestFromPage(name) {
    return new Promise((resolve) => {
      window.addEventListener(`yt-subs-${name}`, (event) => resolve(JSON.parse(event.detail)), { once: true });
      window.dispatchEvent(new CustomEvent(`yt-subs-request-${name}`));
      setTimeout(() => resolve({}), 500);
    });
  }

  // The request behind YouTube's own "Show transcript". What it asks for is the video's id,
  // wrapped the way YouTube encodes it. Only made when you open the transcript.
  async function loadTranscript() {
    const { watch } = state;
    if (!watch || ["loading", "ready"].includes(watch.transcript?.status)) return;
    watch.transcript = { status: "loading", lines: [] };
    notify();
    try {
      const params = btoa(`\xaa\x09\x0f\x0a\x0b${watch.id}\x18\x04`);
      const answer = await askYouTube("get_panel", { panelId: "PAmodern_transcript_view", params });
      const lines = findAll(answer, "transcriptSegmentViewModel")
        .map(({ simpleText = "", timestamp = "" }) => ({
          text: simpleText.replace(/\s+/g, " ").trim(),
          time: timestamp,
          start: timestamp.split(":").reduce((total, part) => total * 60 + Number(part), 0),
        }))
        .filter(({ text, start }) => text && Number.isFinite(start));
      if (!lines.length) throw new Error("No transcript in the answer");
      watch.transcript = { status: "ready", lines };
    } catch (error) {
      console.warn("[YouTube transcript]", error);
      watch.transcript = { status: "failed", lines: [] };
    }
    notify();
  }

  // These arrive a little after the video does.
  async function loadChapters(watch) {
    for (let attempt = 0; attempt < 20 && state.watch === watch; attempt++) {
      const { videoId, chapters } = await requestFromPage("chapters");
      if (state.watch === watch && videoId === watch.id) {
        watch.chapters = chapters;
        return notify();
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  // For a channel you don't follow. Null if it isn't clearly like one group.
  const guessGroup = (titles) =>
    Topics.guesser(
      groups()
        .filter(({ id }) => id !== Classifier.OTHER)
        .map(({ id, channels }) => ({ id, channels: recentTitles(channels) }))
    )(titles);

  const latestFirst = (videos) => videos.filter((video) => !video.short).sort((a, b) => b.published - a.published);

  async function loadWatch(videoId) {
    if (state.watch?.id === videoId || !state.channels.length) return;
    const watch = (state.watch = { id: videoId, title: "", tags: [], channel: null, titles: [], groupId: null, status: "loading", similar: [], latest: [], more: [], chapters: [], suggested: null, captioned: false, transcript: null });
    notify();
    loadChapters(watch);

    let playing = {};
    for (let attempt = 0; attempt < 40 && playing.videoId !== videoId; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
      if (state.watch !== watch) return;
      playing = await requestFromPage("playing");
    }
    if (playing.videoId !== videoId) {
      watch.status = "failed";
      return notify();
    }
    markOpened(videoId);
    watch.title = playing.title;
    watch.captioned = playing.captioned;
    watch.tags = playing.keywords || [];
    watch.channel = state.channels.find(({ id }) => id === playing.channelId) || { id: playing.channelId, title: playing.author || "" };

    const followed = isFollowed(playing.channelId);
    const [recent, popular] = followed
      ? [state.videos[playing.channelId]?.items || [], state.popular[playing.channelId]?.items || []]
      : await Promise.all([fetchVideos(playing.channelId).catch(() => []), fetchPopular(playing.channelId).catch(() => [])]);
    if (state.watch !== watch) return;
    const more = [...latestFirst(recent), ...popular].map((video) => ({ ...video, ...state.extras[video.id] }));
    watch.titles = more.map(({ title }) => title);
    watch.more = more
      .filter(({ id }, index) => id !== videoId && more.findIndex((video) => video.id === id) === index)
      .slice(0, ALONGSIDE);
    const chosen = chosenGroup(playing.channelId);
    if (!chosen || chosen === Classifier.OTHER) watch.suggested = guessGroup([playing.title, ...recent.map(({ title }) => title)]);
    const groupId = chosen || watch.suggested;
    // A group with nobody else in it has nothing to add.
    const company = state.channels.some(({ id }) => id !== playing.channelId && groupOf(id) === groupId);
    await fillWatch(company ? groupId : null);
  }

  // groupId: null for all your subscriptions.
  async function fillWatch(groupId) {
    const watch = state.watch;
    Object.assign(watch, { groupId, status: "loading" });
    notify();

    const members = () => (groupId ? state.channels.filter(({ id }) => groupOf(id) === groupId) : state.channels);
    if (groupId) {
      // Worth a short wait, but not a long one.
      const stale = members().filter(({ id }) => Date.now() - (state.videos[id]?.at || 0) > VIDEOS_TTL);
      const refreshed = each(stale, refreshChannel).then(() => stale.length && save("videos", "profiles"));
      await Promise.race([Promise.all([loadLibrary(groupId), refreshed]), new Promise((resolve) => setTimeout(resolve, 2000))]);
      if (state.watch !== watch || watch.groupId !== groupId) return;
    }

    const others = members().filter(({ id }) => id !== watch.channel.id);
    const about = { title: watch.title, tags: watch.tags, channel: { title: watch.channel.title, videos: watch.titles } };
    const shared = Topics.comparer(about, Topics.commonness(recentTitles(state.channels)), state.channels.length);
    const isNew = (video) => !video.short && video.id !== watch.id && !isSeen(video);
    const lists = others.map((channel) =>
      allVideos(channel)
        .filter(isNew)
        .map((video, rank) => ({ ...video, shared: shared(video.title), score: 1 - rank / 100 + dailyChance(video.id) }))
    );
    // At most two from one channel, or whoever covers the subject most fills the list.
    const alike = lists
      .flatMap((list) => list.filter((video) => video.shared > 0).sort((a, b) => b.shared - a.shared || b.score - a.score).slice(0, 2))
      .sort((a, b) => b.shared - a.shared || b.score - a.score)
      .slice(0, ALONGSIDE);
    const used = new Set(alike.map(({ id }) => id));
    watch.similar = [...alike, ...takeTurns(lists).filter(({ id }) => !used.has(id))].slice(0, ALONGSIDE);
    watch.latest = latestFirst(
      others.flatMap((channel) => (state.videos[channel.id]?.items || []).map((video) => ({ ...video, ...state.extras[video.id], channel })))
    )
      .filter(isNew)
      .slice(0, ALONGSIDE);
    watch.status = "ready";
    notify();
  }

  // ---------- Search ----------

  // YouTube's own codes for "uploaded this week" and so on.
  // "1 year ago" can mean nearly two, so each limit stops just short of it.
  const SEARCH_TIMES = [
    { id: "", name: "Any time" },
    { id: "EgIIAg==", name: "Today", days: 1 },
    { id: "EgIIAw==", name: "This week", days: 7 },
    { id: "EgIIBA==", name: "This month", days: 30 },
    { id: "EgIIBQ==", name: "This year", days: 365 },
  ];
  const FEW_RESULTS = 8;
  const SEARCHED_CHANNELS = 10; // of yours, looked through for a search without a group

  const textOf = (part) => part?.simpleText ?? (part?.runs || []).map((run) => run.text).join("");
  const shortNumber = new Intl.NumberFormat(document.documentElement.lang || "en", { notation: "compact" });
  // "1,690,265 views" is a lot to read on every card.
  const shorten = (text) => text.replace(/\d[\d.,\s']*\d/, (number) => shortNumber.format(Number(number.replace(/\D/g, ""))));

  function readVideo(video) {
    const end = findAll(video.ownerText || video.longBylineText || video.shortBylineText, "browseEndpoint")[0];
    return {
      id: video.videoId,
      title: textOf(video.title),
      about: textOf(video.descriptionSnippet) || findAll(video.detailedMetadataSnippets, "snippetText").map(textOf).join(" "),
      length: textOf(video.lengthText),
      details: [shorten(textOf(video.viewCountText)), textOf(video.publishedTimeText)].filter(Boolean).join(" · "),
      progress: findAll(video.thumbnailOverlays, "thumbnailOverlayResumePlaybackRenderer")[0]?.percentDurationWatched || 0,
      start: video.navigationEndpoint?.watchEndpoint?.startTimeSeconds,
      short: Boolean(video.navigationEndpoint?.reelWatchEndpoint),
      channel: end && { id: end.browseId, title: textOf(video.ownerText || video.longBylineText || video.shortBylineText), url: end.canonicalBaseUrl || `/channel/${end.browseId}` },
    };
  }

  // Playlists, and whatever else YouTube shows as a card.
  function readLockup(lockup) {
    const image = findAll(lockup.contentImage, "sources").flat().find(({ url }) => url)?.url;
    const url = findAll(lockup.rendererContext, "webCommandMetadata").find((command) => command.url)?.url;
    const parts = findAll(lockup.metadata, "metadataParts").flat().map((part) => part.text?.content).filter(Boolean);
    const badge = findAll(lockup.contentImage, "thumbnailBadgeViewModel").find(({ text }) => text)?.text;
    return { id: lockup.contentId, url, image, title: lockup.metadata?.lockupMetadataViewModel?.title?.content || "", details: parts.slice(0, 2).join(" · "), length: badge };
  }

  // Adds a page of YouTube's results. Shorts, ads and rows such as "People also watched"
  // are a different kind of item, so they're left out by not being picked up here.
  function readResults(search, sections) {
    const seen = new Set(search.results.map(({ id }) => id));
    search.next = null;
    for (const section of sections || []) {
      search.next = section.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token || search.next;
      for (const item of section.itemSectionRenderer?.contents || []) {
        const video = item.videoRenderer || item.movieRenderer;
        const result = video ? readVideo(video) : item.lockupViewModel && readLockup(item.lockupViewModel);
        if (result?.id && result.title && !result.short && (result.channel || result.url) && !seen.has(result.id)) {
          seen.add(result.id);
          search.results.push(result);
        }
        const channel = item.channelRenderer;
        if (channel && !search.channels.some(({ id }) => id === channel.channelId)) {
          search.channels.push({
            id: channel.channelId,
            title: textOf(channel.title),
            url: channel.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || `/channel/${channel.channelId}`,
            avatar: channel.thumbnail?.thumbnails?.at(-1)?.url || "",
            details: [channel.videoCountText, channel.subscriberCountText].map(textOf).find((text) => text && !text.startsWith("@")) || "",
          });
        }
        const corrected = item.showingResultsForRenderer || item.didYouMeanRenderer;
        if (corrected) {
          search.corrected = {
            to: textOf(corrected.correctedQuery),
            from: textOf(corrected.originalQuery),
            only: Boolean(item.didYouMeanRenderer), // a suggestion YouTube didn't act on
            params: corrected.originalQueryEndpoint?.searchEndpoint?.params,
          };
        }
      }
    }
  }

  // Helplines, first aid and notes on disputed subjects matter more than our layout, so
  // YouTube's own page is shown for those. The same if it found nothing we can show.
  function needsTheirs(search, sections) {
    const items = sections.flatMap((section) => section.itemSectionRenderer?.contents || []);
    const panel = items.some((item) => Object.keys(item).some((kind) => /friction|infoPanel|emergency|crisis/i.test(kind)));
    return panel || Boolean(items[0]?.shelfRenderer?.content?.horizontalListRenderer) || !(search.results.length + search.channels.length);
  }

  async function loadSearch(query, time, groupId) {
    const key = `${query}\n${time}`;
    if (state.search?.key === key && state.search.status === "ready") return findMine(state.search, groupId);
    // Asked again while it's being read, as happens when YouTube finishes loading. Which of
    // your channels to look through depends on the results, so that has to wait for them.
    if (state.search?.key === key && state.search.status === "loading") return void (state.search.group = groupId || null);
    const search = (state.search = { key, query, time, status: "loading", theirs: false, results: [], channels: [], corrected: null, next: null, more: "", found: new Map(), looking: {}, group: groupId || null });
    const { href } = location;
    notify();
    for (let attempt = 0; attempt < 60 && search.status === "loading"; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
      if (location.href.split("#")[0] !== href.split("#")[0]) {
        if (state.search === search) state.search = null;
        return;
      }
      const { contents, client } = await requestFromPage("search");
      const sections = contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
      if (!sections) continue;
      if (client?.clientVersion) youtubeClient = client;
      readResults(search, sections);
      search.theirs = needsTheirs(search, sections);
      search.status = "ready";
    }
    if (search.status === "loading") search.status = "failed";
    notify();
    if (search.status !== "ready" || search.theirs) return;
    await findMine(search, search.group);
    // When most of the results were your channels' own, there's little left below them.
    const mine = new Set(state.channels.map(({ id }) => id));
    if (state.search === search && search.results.filter(({ channel }) => !mine.has(channel?.id)).length < FEW_RESULTS) await moreResults();
  }

  async function moreResults() {
    const { search } = state;
    if (!search?.next || search.more === "loading") return;
    search.more = "loading";
    notify();
    try {
      const enough = search.results.length + FEW_RESULTS;
      // Some pages are nearly all Shorts or repeats, which would look like nothing had happened.
      for (let page = 0; page < 4 && search.next && search.results.length < enough; page++) {
        const answer = await askYouTube("search", { continuation: search.next });
        const sections = findAll(answer, "continuationItems").flat();
        if (!sections.length) throw new Error("No more results in the answer");
        readResults(search, sections);
      }
      search.more = "";
    } catch (error) {
      console.warn("[YouTube search]", error);
      search.more = "failed";
    }
    notify();
  }

  // What's left to look for once a channel's own name is taken out of the search. Null if
  // the search doesn't name the channel, empty if it's only the name.
  function afterName(query, title) {
    const words = (text) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
    const name = words(title);
    if (name.length < 6) return null;
    if (words(query).includes(name)) return words(query).replace(name, " ").trim();
    return Topics.searcher(query)(title) ? "" : null;
  }

  const knownMatches = (channel, matches) => allVideos(channel).filter((video) => !video.short && matches(video.title));

  // YouTube's spelling, if it corrected yours.
  const wordsOf = ({ query, corrected }) => (corrected?.to && !corrected.only ? corrected.to : query);

  // Which of your channels to look through: the group's, or without one, those that seem to
  // have something on this.
  function channelsFor(search, groupId) {
    if (groupId) return groups().find(({ id }) => id === groupId)?.channels || [];
    const few = state.channels.length <= SEARCHED_CHANNELS; // then there's no need to choose
    const matches = Topics.searcher(wordsOf(search));
    const listed = new Set(search.results.map(({ channel }) => channel?.id));
    const scored = state.channels.map((channel) => ({
      channel,
      group: groupOf(channel.id),
      score: (afterName(wordsOf(search), channel.title) !== null ? 1000 : 0) + (listed.has(channel.id) ? 100 : 0) + Math.min(99, knownMatches(channel, matches).length),
    }));
    // Not everything a channel ever made is known here, so the group that fits best fills
    // the places left over.
    const totals = new Map();
    for (const { group, score } of scored) totals.set(group, (totals.get(group) || 0) + Math.min(100, score));
    const [known, total = 0] = [...totals].filter(([group, total]) => total && group !== Classifier.OTHER).sort((a, b) => b[1] - a[1])[0] || [];
    // One stray title says little, so then YouTube's results decide what this is about.
    const likely = (total < 3 && guessGroup(search.results.map(({ title }) => title))) || known;
    return scored
      .filter(({ group, score }) => few || score || (likely && group === likely))
      .sort((a, b) => b.score - a.score)
      .slice(0, SEARCHED_CHANNELS)
      .map(({ channel }) => channel);
  }

  async function findMine(search, groupId) {
    const place = groupId || "";
    search.group = groupId || null;
    if (search.looking[place]) return notify();
    const channels = channelsFor(search, groupId);
    const looking = (search.looking[place] = { status: "loading", channels, failed: 0 });
    notify();
    looking.failed = await each(channels.filter(({ id }) => !search.found.has(id)), async (channel) => {
      const query = afterName(wordsOf(search), channel.title) ?? wordsOf(search);
      search.found.set(channel.id, query ? await searchChannel(channel.id, query) : []);
    });
    looking.status = "ready";
    notify();
  }

  // Your channels' videos for a search, best first and taking turns between channels.
  function searchMine(groupId) {
    const { search } = state;
    const looking = search.looking[groupId || ""];
    if (looking?.status !== "ready") return { waiting: true, channels: looking?.channels || [], failed: 0, videos: [] };
    const days = SEARCH_TIMES.find(({ id }) => id === search.time)?.days;
    const inTime = (video) => {
      const time = video.published || roughTime(video.details);
      return !days || !time || time > Date.now() - days * 24 * HOUR;
    };
    const lists = looking.channels.map((channel) => {
      const rest = afterName(wordsOf(search), channel.title);
      const matches = Topics.searcher(rest ?? wordsOf(search));
      const own = search.results.filter((video) => video.channel?.id === channel.id);
      const known = rest === "" ? latestFirst(allVideos(channel).filter(({ published }) => published)) : knownMatches(channel, matches);
      const videos = new Map();
      // YouTube pads a channel's results with videos about something else.
      for (const video of [...own, ...(search.found.get(channel.id) || []).filter(({ title, about }) => matches(`${title} ${about}`)), ...known]) {
        if (!video.short && inTime(video)) videos.set(video.id, { ...video, ...videos.get(video.id), channel });
      }
      return [...videos.values()].map((video, rank) => ({
        ...video,
        score: 1 - rank / 100 + (matches(video.title) ? 0.5 : 0) + (own.some(({ id }) => id === video.id) ? 0.3 : 0) + (rest !== null ? 1 : 0),
      }));
    });
    return { waiting: false, channels: looking.channels, failed: looking.failed, videos: takeTurns(lists) };
  }

  // ---------- A channel's page ----------

  // The search on the channel's own page, which covers everything it ever uploaded. Sent
  // without your cookies, so these don't fill up your search history.
  async function searchChannel(channelId, query) {
    const answer = await askYouTube("browse", { browseId: channelId, params: "EgZzZWFyY2jyBgQKAloA", query }, {}, { credentials: "omit", fields: "contents" });
    return findAll(answer, "videoRenderer").map(readVideo);
  }

  // Whether that's the channel in the address. Null for older kinds of address, which
  // don't say.
  function isAddressed({ id, handle }) {
    const [, kind, name] = decodeURIComponent(location.pathname).match(/^\/(@|channel\/)([^/]+)/) || [];
    if (!kind) return null;
    return kind === "@" ? handle.toLowerCase() === `/@${name}`.toLowerCase() : id === name;
  }

  // Reads whichever channel YouTube's page is about.
  async function loadPage() {
    const { pathname } = location; // The end of the address changes when you search.
    let channel;
    for (let attempt = 0; attempt < 40 && !channel; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
      if (location.pathname !== pathname) return;
      const answer = await requestFromPage("channel");
      if (answer.client?.clientVersion) youtubeClient = answer.client;
      // Just after going from one channel to another, the page still describes the last one.
      // A channel that changed its name may never match, so that's only waited for briefly.
      const right = answer.channel && isAddressed(answer.channel);
      if (right || (answer.channel && attempt >= (right === null ? 2 : 8))) channel = answer.channel;
    }
    if (location.pathname !== pathname) return;
    if (channel && state.page?.channel?.id === channel.id && state.page.status !== "failed") return notify();
    const followed = state.channels.find(({ id }) => id === channel?.id);
    const page = (state.page = { channel: followed || channel || null, status: channel ? "loading" : "failed", videos: [], recent: [], topics: [], suggested: null, search: null });
    notify();
    if (!channel) return;

    const { id } = channel;
    const [uploads, feed] = await Promise.all([
      fetchUploads(id).catch(() => []),
      fetchFeed(`channel_id=${id}`).catch(() => []),
      // Only channels you follow are kept for next time.
      followed ? readLibrary([followed].filter(() => !libraryTried.has(id))) : library.has(id) || fetchLibrary(id).then((items) => library.set(id, items), () => {}),
    ]);
    const time = (video) => video.published || roughTime(video.details);
    const recent = new Map();
    // The feed has exact dates and live streams; the uploads go back further and have lengths.
    for (const video of [...uploads, ...feed]) recent.set(video.id, { ...recent.get(video.id), ...video, ...state.extras[video.id] });
    page.recent = [...recent.values()].filter(({ short }) => !short).sort((a, b) => time(b) - time(a));
    const videos = new Map(allVideos(page.channel).filter(({ short }) => !short).map((video) => [video.id, video]));
    for (const video of page.recent) videos.set(video.id, { ...video, ...videos.get(video.id) });
    page.videos = [...videos.values()];

    const titles = page.videos.map(({ title }) => title);
    page.topics = Topics.suggest({
      groupName: "",
      channels: [{ title: channel.title, videos: titles }],
      elsewhere: recentTitles(state.channels.filter((other) => other.id !== id)),
    });
    const chosen = chosenGroup(id);
    if (!chosen || chosen === Classifier.OTHER) page.suggested = guessGroup(titles.slice(0, 40));
    // Nothing to show, such as a channel with only Shorts: YouTube's page is better.
    page.status = page.videos.length ? "ready" : "failed";
    // A search made meanwhile didn't have these videos to look through.
    const query = page.search?.query;
    page.search = null;
    notify();
    if (query) await searchPage(query);
  }

  // The most watched, with ones you've already seen at the end.
  function bestOfPage() {
    const { id } = state.page.channel;
    const top = library.get(id)?.length ? library.get(id) : state.popular[id]?.items || [];
    const listed = new Set(top.map((video) => video.id));
    const videos = state.page.videos.filter((video) => listed.has(video.id));
    return [...videos.filter((video) => !isSeen(video)), ...videos.filter(isSeen)];
  }

  function pageOnTopic(name) {
    const topic = state.page.topics.find((other) => other.name === name);
    if (!topic) return null;
    const matches = Topics.matcher(topic.words);
    return state.page.videos.filter(({ title }) => matches(title));
  }

  // query: empty to go back to the channel's page.
  async function searchPage(query) {
    const { page } = state;
    if (!page || (page.search?.query || "") === query) return;
    const search = (page.search = query ? { query, status: "loading", videos: [], related: [] } : null);
    notify();
    if (!search) return;
    const matches = Topics.searcher(query);
    let found = [];
    try {
      found = await searchChannel(page.channel.id, query);
      search.status = "ready";
    } catch (error) {
      console.warn("[YouTube channel search]", error);
      search.status = "failed";
    }
    const known = new Map(page.videos.map((video) => [video.id, video]));
    const all = new Map(found.filter(({ short }) => !short).map((video) => [video.id, { ...video, ...known.get(video.id) }]));
    // YouTube fills up a channel's results with videos about something else.
    const fits = ({ title, about = "" }) => matches(`${title} ${about}`);
    search.related = [...all.values()].filter((video) => !fits(video));
    search.videos = [...all.values(), ...page.videos.filter(({ id }) => !all.has(id))].filter(fits);
    search.videos.sort((a, b) => matches(b.title) - matches(a.title));
    if (page.search === search) notify();
  }

  // ---------- Groups ----------

  const allGroups = () => {
    // An assistant's layout replaces the ready-made groups instead of mixing with them.
    const base = state.layout
      ? [...state.layout, Classifier.GROUPS.find(({ id }) => id === Classifier.OTHER)]
      : [...sortedGroups, ...Classifier.GROUPS];
    const groups = [...state.customGroups, ...base];
    return groups.filter(({ id }, index) => groups.findIndex((group) => group.id === id) === index);
  };

  // Your own choice wins, then the assistant's, then my-groups.json, then the word list.
  const groupOf = (channelId) => {
    const word = state.profiles[channelId]?.group;
    const choices = [
      state.overrides[channelId],
      state.layout?.find(({ channels }) => channels.includes(channelId))?.id,
      sortedChannels.get(channelId),
      word,
    ];
    const known = new Set(allGroups().map(({ id }) => id));
    return choices.find((id) => id && known.has(id)) || (word && Classifier.OTHER);
  };

  // For a channel you don't follow, only what you chose counts, not a guess.
  const isFollowed = (channelId) => state.channels.some(({ id }) => id === channelId);
  const chosenGroup = (channelId) => (isFollowed(channelId) || state.overrides[channelId] ? groupOf(channelId) : undefined);

  // Every group that has channels, each with its videos, newest first.
  function groups() {
    const byId = new Map(allGroups().map((group) => [group.id, { ...group, channels: [], videos: [] }]));
    for (const channel of state.channels) {
      const group = byId.get(groupOf(channel.id));
      if (!group) continue; // Not sorted yet.
      group.channels.push(channel);
      for (const video of state.videos[channel.id]?.items || []) {
        group.videos.push({ ...video, ...state.extras[video.id], channel });
      }
    }
    for (const group of byId.values()) group.videos.sort((a, b) => b.published - a.published);
    return [...byId.values()].filter((group) => group.channels.length);
  }

  // groupId: null to take back a choice.
  function moveChannel(channelId, groupId) {
    if (groupId) state.overrides[channelId] = groupId;
    else delete state.overrides[channelId];
    notify();
    return save("overrides");
  }

  async function addGroup(name) {
    const existing = allGroups().find((group) => group.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const id = `custom-${Date.now()}`;
    state.customGroups.push({ id, name });
    await save("customGroups");
    return id;
  }

  // ---------- Sorting with an AI assistant ----------

  function agentPrompt() {
    let next = Math.max(0, ...Object.values(state.numbers)) + 1;
    for (const { id } of state.channels) state.numbers[id] ??= next++;
    save("numbers");

    const settled = Boolean(state.layout || state.customGroups.length || sortedGroups.length);
    const nameOf = new Map(allGroups().map(({ id, name }) => [id, name]));
    return Agent.buildPrompt({
      groups: settled ? groups().map(({ name }) => name) : [],
      channels: state.channels
        .map(({ id, title }) => ({
          number: state.numbers[id],
          title,
          about: state.profiles[id]?.about,
          videos: (state.videos[id]?.items || []).map((video) => video.title),
          chosen: nameOf.get(state.overrides[id]) || "",
        }))
        .sort((a, b) => a.number - b.number),
    });
  }

  const readAnswer = (text) =>
    Agent.parseAnswer(text, state.channels.map(({ id }) => state.numbers[id]).filter(Boolean));

  function applyAnswer({ groups: answer }) {
    const { layout, overrides, customGroups } = state;
    state.previous = { layout, overrides, customGroups };

    const byNumber = new Map(Object.entries(state.numbers).map(([id, number]) => [number, id]));
    // Reusing the id of a ready-made group lets new subscriptions still find their way into it.
    const existing = new Map([...allGroups(), ...Classifier.GROUPS].map(({ id, name }) => [name.toLowerCase(), id]));
    state.layout = answer.map(({ name, numbers }, index) => ({
      id: existing.get(name.toLowerCase()) || `sorted-${Date.now()}-${index}`,
      name,
      channels: numbers.map((number) => byNumber.get(number)),
    }));

    // The answer already took your own choices into account, so it replaces them.
    const sorted = new Set(state.layout.flatMap(({ channels }) => channels));
    state.overrides = Object.fromEntries(Object.entries(overrides).filter(([id]) => !sorted.has(id)));
    const inUse = new Set(Object.values(state.overrides));
    const inLayout = new Set(state.layout.map(({ id }) => id));
    state.customGroups = customGroups.filter(({ id }) => inUse.has(id) && !inLayout.has(id));
    notify();
    return save("layout", "overrides", "customGroups", "previous");
  }

  function undoAnswer() {
    if (!state.previous) return;
    Object.assign(state, state.previous, { previous: null });
    notify();
    return save("layout", "overrides", "customGroups", "previous");
  }

  globalThis.YTSubsData = {
    state,
    restore,
    refresh,
    groups,
    best,
    featured,
    loadPopular,
    loadLibrary,
    libraryReady,
    topicsFor,
    videosOnTopic,
    setTopics,
    topicsPrompt,
    loadSimilar,
    prepareSimilar,
    similarTo,
    dismiss,
    loadTidy,
    tidyUp,
    keep,
    loadHome,
    today,
    isSeen,
    unfinished,
    watchLater,
    loadWatch,
    fillWatch,
    follow,
    followPlaying,
    loadPage,
    bestOfPage,
    pageOnTopic,
    searchPage,
    loadTranscript,
    SEARCH_TIMES,
    loadSearch,
    moreResults,
    searchMine,
    retryMine: (groupId) => {
      delete state.search.looking[groupId || ""];
      return findMine(state.search, groupId);
    },
    tryoutToday,
    markOpened,
    allGroups,
    groupOf,
    isFollowed,
    chosenGroup,
    moveChannel,
    addGroup,
    agentPrompt,
    readAnswer,
    askForMissing: Agent.askForMissing,
    applyAnswer,
    undoAnswer,
    hasSortedList: () => sortedGroups.length > 0,
    onChange: (callback) => (notify = callback),
  };
})();
