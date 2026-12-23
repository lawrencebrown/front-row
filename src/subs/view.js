// Replaces the subscriptions timeline with one row of videos per group, and the Home
// feed with a short page for today. Next to a playing video, shows more from your groups.
// On a channel's front page, puts its best videos first.
(() => {
  const Data = globalThis.YTSubsData;
  const Topics = globalThis.YTSubsTopics;
  const { state } = Data;

  const PATH = "/feed/subscriptions";
  const HOME = "/";
  const WATCH = "/watch";
  const SEARCH = "/results";
  // A channel, on any of its tabs. [2] is the tab, if it isn't the front one.
  const CHANNEL = /^\/(@[^/]+|(?:channel|c|user)\/[^/]+)(?:\/(?:featured)?|\/([^/]+).*)?$/;
  const TIDY = "tidy-up"; // in the address, where a group's id would be
  const TIDY_PAGE = 30;
  const ROW_SIZE = 8; // fills the widest page; narrower ones clip the rest
  const PAGE_SIZE = 48;
  const TRY_PAGE_SIZE = 12;
  const DAY = 86400e3;
  const COUNTDOWN = 8; // seconds before autoplay, the same as YouTube's

  const ui = {
    watch: "groups", // next to a video; or "youtube", its own suggestions
    watchTab: "similar", // or "chapters" or "transcript"
    shops: "hide", // on the video page; or "show"
    comments: "closed", // until you ask for them; or "open"
    commentsFor: null, // id of the video whose comments you opened
    search: "groups", // or "youtube", its own results page
    page: "best", // on a channel's page; or "youtube", its own
    pageTopic: null, // name of the topic a channel's page is narrowed to
    allMine: false, // whether a search shows more than a row from your channels
    home: "today", // or "youtube", YouTube's own feed
    mode: "groups", // or "timeline", YouTube's own view
    group: null, // open group id, or null for the overview
    topic: null, // name of the topic the open group is filtered to
    channel: null, // channel id the open group is filtered to
    view: "best", // inside a group: "best", "latest" or "try"
    size: null, // of suggested channels: "small", "medium", "large", or null for any
    tidy: "all", // or "quiet", "unwatched" or "kept"
    tidyKept: null, // the channel just kept, for Undo
    dismissed: null, // the suggested channel just dismissed, for Undo
    featured: null, // id of the video chosen at the top of the page
    shorts: false,
    shown: PAGE_SIZE,
    shownChannels: TRY_PAGE_SIZE,
    sorted: false, // just applied an assistant's answer
    tipClosed: false,
  };

  let root;
  let below; // the part of ours under a playing video
  let owner; // the part of ours next to the Subscribe button
  let dialog;
  let renderTimer;
  let ending = null; // while a video has finished: { id, player, auto, node, timer }
  let pendingGroup; // to open once we've moved from Home to Subscriptions
  let started; // promise, once startup has begun

  // ---------- Helpers ----------

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key in node && key !== "list") node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children.flat().filter((child) => child != null && child !== false));
    return node;
  }

  const relative = new Intl.RelativeTimeFormat(document.documentElement.lang || "en", { numeric: "auto" });
  const compact = new Intl.NumberFormat(document.documentElement.lang || "en", { notation: "compact" });

  function timeAgo(time) {
    const seconds = (time - Date.now()) / 1000;
    const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
    for (const [unit, size] of units) {
      if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit);
    }
    return relative.format(0, "minute");
  }

  const onHome = () => location.pathname === HOME;
  const onWatch = () => location.pathname === WATCH;
  const onSearch = () => location.pathname === SEARCH;
  const onChannel = () => CHANNEL.test(location.pathname);
  const onFront = () => onChannel() && !location.pathname.match(CHANNEL)[2];
  const isOurs = () => [HOME, PATH, WATCH, SEARCH].includes(location.pathname) || onChannel();
  const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
  const visibleVideos = (videos) => videos.filter((video) => ui.shorts || !video.short);

  // One video per channel, so a channel that posts all day can't fill the row.
  function latestPerChannel(videos) {
    const seen = new Set();
    return visibleVideos(videos).filter(({ channel }) => !seen.has(channel.id) && seen.add(channel.id));
  }

  // ---------- Pieces ----------

  const addressOf = (video) =>
    `/${video.short ? "shorts/" : "watch?v="}${video.id}${video.start ? `&t=${video.start}s` : ""}`;

  // If YouTube's router ignores us, load the page the ordinary way. Called before asking it.
  // Going back quickly leaves the address as it was too, so that alone doesn't tell.
  function orLoad(url) {
    const heard = () => clearTimeout(timer);
    const timer = setTimeout(() => {
      window.removeEventListener("yt-navigate-start", heard);
      location.assign(url);
    }, 1500);
    window.addEventListener("yt-navigate-start", heard, { once: true });
  }

  function openVideo(video) {
    Data.markOpened(video.id);
    orLoad(addressOf(video));
    window.dispatchEvent(new CustomEvent("yt-subs-open-video", { detail: JSON.stringify({ videoId: video.id, start: video.start }) }));
  }

  function videoCard(video) {
    const href = addressOf(video);
    const open = (event) => {
      if (video.short || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return void Data.markOpened(video.id);
      event.preventDefault();
      openVideo(video);
    };
    return el(
      "article",
      { className: `ytsubs-card${video.seen ? " is-seen" : ""}`, onauxclick: (event) => event.button === 1 && Data.markOpened(video.id) },
      el(
        "a",
        { className: "ytsubs-thumb", href, onclick: open, tabIndex: -1, "aria-hidden": "true" },
        el("img", { src: `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`, alt: "", loading: "lazy" }),
        (video.length || video.short) && el("span", { className: "ytsubs-length" }, video.length || "Short"),
        video.progress && el("span", { className: "ytsubs-watched", style: `width:${Number(video.progress)}%` })
      ),
      el("h3", {}, el("a", { href, onclick: open, title: video.title }, video.title)),
      video.channel && el("a", { className: "ytsubs-byline", href: video.channel.url }, video.channel.title),
      video.group && el("p", {}, video.group),
      el("p", {}, video.published ? `${compact.format(video.views)} views · ${timeAgo(video.published)}` : video.details)
    );
  }

  // One scrolling line, with arrows when there's more to either side.
  function rail(name, scroller) {
    const arrow = (side, label) =>
      el(
        "button",
        {
          type: "button",
          className: `ytsubs-arrow is-${label}`,
          tabIndex: -1, // Tabbing through the items scrolls by itself.
          "aria-hidden": "true",
          onclick: () => scroller.scrollBy({ left: side * scroller.clientWidth * 0.8, behavior: "smooth" }),
        },
        el("span")
      );
    scroller.addEventListener("scroll", () => showArrows(node), { passive: true });
    const node = el("div", { className: "ytsubs-rail", "data-rail": name }, scroller, arrow(-1, "back"), arrow(1, "on"));
    return node;
  }

  function showArrows(node) {
    const { scrollLeft, scrollWidth, clientWidth } = node.firstChild;
    node.classList.toggle("has-back", scrollLeft > 4);
    node.classList.toggle("has-on", scrollLeft + clientWidth < scrollWidth - 4);
  }

  // Swaps the page for a new one without losing how far each line was scrolled.
  function replacePage(...children) {
    replaceIn(root, ...children);
  }

  // New data redraws the page at any moment, which would drop the keyboard back to the start.
  function keepFocus(place, node) {
    const label = (one) => one.getAttribute("aria-label") || one.textContent;
    const twin = () => node.matches("a, button") && [...place.querySelectorAll(node.localName)].find((one) => one.className === node.className && one.href === node.href && label(one) === label(node));
    (node.isConnected ? node : twin())?.focus?.({ preventScroll: true });
  }

  function replaceIn(place, ...children) {
    const rails = () => [...place.querySelectorAll(".ytsubs-rail")];
    const before = new Map(rails().map((node) => [node.dataset.rail, node.firstChild.scrollLeft]));
    const pressed = new Map(rails().map((node) => [node.dataset.rail, node.querySelector('[aria-pressed="true"]')?.textContent]));
    const focused = place.contains(document.activeElement) && document.activeElement;
    place.replaceChildren(...children.flat().filter(Boolean));
    if (focused) keepFocus(place, focused);
    for (const node of rails()) {
      const scroller = node.firstChild;
      scroller.scrollLeft = before.get(node.dataset.rail) || 0;
      const chosen = scroller.querySelector('[aria-pressed="true"]');
      // Bring the chosen one into view when it changes, such as after "See all", but leave your own scrolling alone.
      const moved = chosen && chosen.textContent !== pressed.get(node.dataset.rail);
      if (moved && (chosen.offsetLeft < scroller.scrollLeft || chosen.offsetLeft + chosen.offsetWidth > scroller.scrollLeft + scroller.clientWidth)) {
        scroller.scrollLeft = chosen.offsetLeft - scroller.clientWidth / 2;
      }
      showArrows(node);
    }
  }

  const groupChips = (groups, current, choose = openGroup) => {
    const chip = (id, name) =>
      el("button", { type: "button", ...(current !== undefined && { "aria-pressed": String(current === id) }), onclick: () => choose(id) }, name);
    return rail(
      "groups",
      el("nav", { className: "ytsubs-chips", "aria-label": "Groups" }, current !== undefined && chip(null, "All"), groups.map(({ id, name }) => chip(id, name)))
    );
  };

  // The large picture at the top. Kept between redraws, so it doesn't flicker.
  let heroKept = { key: "", node: null };

  function hero(group) {
    const videos = Data.featured(group?.id);
    const video = videos.find(({ id }) => id === ui.featured) || videos[0];
    if (!video && !group) return null;
    const today = group && visibleVideos(group.videos).filter(({ published }) => published > Date.now() - DAY).length;
    const about = group && [plural(group.channels.length, "channel"), today && `${today} new today`].filter(Boolean).join(" · ");
    const key = JSON.stringify([group?.id, group?.name, about, video?.id, videos.map(({ id }) => id)]);
    if (heroKept.key === key) return heroKept.node;

    const picture = (className) => {
      const image = el("img", { className, alt: "", src: `https://i.ytimg.com/vi/${video.id}/hq720.jpg` });
      const smaller = () => (image.src = `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`);
      image.addEventListener("error", smaller, { once: true });
      // Older videos have no large picture; YouTube sends a tiny grey one instead.
      image.addEventListener("load", () => image.naturalWidth <= 120 && smaller(), { once: true });
      return image;
    };
    const open = (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return void Data.markOpened(video.id);
      event.preventDefault();
      openVideo(video);
    };
    const link = (props, ...children) => el("a", { href: video && addressOf(video), onclick: open, ...props }, ...children);
    const title = video && link({ title: video.title }, video.title);
    const node = el(
      "section",
      { className: `ytsubs-hero${group ? " is-group" : ""}`, "aria-label": group ? group.name : "Featured" },
      video && picture("ytsubs-hero-glow"),
      video && link({ className: "ytsubs-hero-art", tabIndex: -1, "aria-hidden": "true" }, picture("")),
      el(
        "div",
        { className: "ytsubs-hero-text" },
        group ? el("h2", {}, group.name) : el("p", { className: "ytsubs-hero-label" }, `New in ${video.group}`),
        group && el("p", { className: "ytsubs-hero-about" }, about),
        video && el(group ? "h3" : "h2", { className: "ytsubs-hero-title" }, title),
        video &&
          el(
            "p",
            { className: "ytsubs-hero-byline" },
            video.channel.avatar && el("img", { src: video.channel.avatar, alt: "" }),
            el("a", { href: video.channel.url }, video.channel.title),
            el("span", {}, `${compact.format(video.views)} views · ${timeAgo(video.published)}`)
          ),
        video &&
          el(
            "div",
            { className: "ytsubs-hero-actions" },
            link({ className: "ytsubs-button is-main ytsubs-play" }, "Play"),
            !group && el("button", { type: "button", className: "ytsubs-button", onclick: () => openGroup(video.groupId) }, `Go to ${video.group}`)
          ),
        videos.length > 1 &&
          el(
            "div",
            { className: "ytsubs-hero-others", role: "group", "aria-label": "Featured videos" },
            videos.map((other) =>
              el(
                "button",
                {
                  type: "button",
                  title: other.title,
                  "aria-label": other.title,
                  "aria-pressed": String(other === video),
                  onclick: () => {
                    set({ featured: other.id });
                    // The banner was redrawn, so put the keyboard back where it was.
                    root.querySelector('.ytsubs-hero-others [aria-pressed="true"]')?.focus({ preventScroll: true });
                  },
                },
                el("img", { src: `https://i.ytimg.com/vi/${other.id}/mqdefault.jpg`, alt: "" })
              )
            )
          )
      )
    );
    heroKept = { key, node };
    return node;
  }

  function groupRow(group) {
    const videos = latestPerChannel(group.videos).slice(0, ROW_SIZE);
    if (!videos.length) return null;
    const today = visibleVideos(group.videos).filter((video) => video.published > Date.now() - DAY).length;
    return el(
      "section",
      { className: "ytsubs-row", "data-group": group.id },
      el(
        "header",
        {},
        el("h2", {}, el("button", { type: "button", onclick: () => openGroup(group.id) }, group.name)),
        el("span", {}, [plural(group.channels.length, "channel"), today && `${today} new today`].filter(Boolean).join(" · ")),
        el("button", { type: "button", className: "ytsubs-link", onclick: () => openGroup(group.id) }, "See all")
      ),
      el("div", { className: "ytsubs-grid is-row" }, videos.map(videoCard))
    );
  }

  // A channel you don't follow yet, with a few videos to judge it by.
  function suggestion(channel) {
    const [first, ...others] = channel.from;
    const reason = first
      ? `Similar to ${first}${others.length ? ` and ${plural(others.length, "other")}` : ""}`
      : `Found by searching for ${new Intl.ListFormat(document.documentElement.lang || "en").format(channel.topics.slice(0, 3))}`;
    return el(
      "section",
      { className: "ytsubs-try", "data-channel": channel.id },
      el(
        "div",
        {},
        channel.avatar && el("img", { src: channel.avatar, alt: "", loading: "lazy" }),
        el("h3", {}, el("a", { href: channel.url }, channel.title)),
        el("p", {}, `${compact.format(channel.subscribers)} subscribers`),
        (first || channel.topics.length > 0) && el("p", { title: channel.from.join(", ") }, reason),
        el(
          "footer",
          {},
          el("a", { className: "ytsubs-button", href: channel.url }, "View channel"),
          el(
            "button",
            {
              type: "button",
              className: "ytsubs-button",
              "aria-label": `Not for me: ${channel.title}`,
              onclick: () => {
                ui.dismissed = channel;
                Data.dismiss(channel.id);
              },
            },
            "Not for me"
          )
        )
      ),
      el("div", { className: "ytsubs-grid is-row" }, channel.videos.map(videoCard))
    );
  }

  const dismissedNotice = () =>
    ui.dismissed &&
    el(
      "div",
      { className: "ytsubs-notice" },
      el("p", { role: "status" }, `${ui.dismissed.title} won't be suggested again.`),
      el(
        "button",
        {
          type: "button",
          className: "ytsubs-button",
          onclick: () => {
            const { id } = ui.dismissed;
            ui.dismissed = null;
            Data.dismiss(id, false);
          },
        },
        "Undo"
      )
    );

  function homePage() {
    const today = Data.today();
    const unfinished = Data.unfinished().slice(0, ROW_SIZE);
    const later = Data.watchLater(unfinished).slice(0, ROW_SIZE);
    const tryout = Data.tryoutToday();
    const section = (title, ...children) => el("section", { className: "ytsubs-home-section" }, el("h2", {}, title), ...children);
    return [
      section(
        "Today's picks",
        today
          ? el("div", { className: "ytsubs-grid is-picks" }, today.picks.map((video) => videoCard({ ...video, seen: Data.isSeen(video) })))
          : el("p", { className: "ytsubs-empty", role: "status" }, "Choosing today's videos…")
      ),
      unfinished.length > 0 && section("Carry on watching", el("div", { className: "ytsubs-grid is-row" }, unfinished.map(videoCard))),
      later.length > 0 &&
        el(
          "section",
          { className: "ytsubs-row" },
          el("header", {}, el("h2", {}, "Watch Later"), el("a", { className: "ytsubs-link", href: "/playlist?list=WL" }, "See all")),
          el("div", { className: "ytsubs-grid is-row" }, later.map(videoCard))
        ),
      (tryout.length > 0 || ui.dismissed) && section("Why not try?", dismissedNotice(), ...tryout.map(suggestion)),
      today &&
        el(
          "p",
          { className: "ytsubs-end" },
          "That's everything for today. There'll be new picks tomorrow. ",
          el("button", { type: "button", className: "ytsubs-link", onclick: () => openGroup(null) }, "Go to your subscriptions")
        ),
    ];
  }

  // ---------- Search ----------

  // A playlist, which has its own picture and address.
  const playlistCard = ({ url, image, title, details, length }) =>
    el(
      "article",
      { className: "ytsubs-card" },
      el(
        "a",
        { className: "ytsubs-thumb", href: url, tabIndex: -1, "aria-hidden": "true" },
        image && el("img", { src: image, alt: "", loading: "lazy" }),
        length && el("span", { className: "ytsubs-length" }, length)
      ),
      el("h3", {}, el("a", { href: url, title }, title)),
      el("p", {}, details)
    );

  const resultCard = (result) => (result.url ? playlistCard(result) : videoCard({ ...result, seen: Data.isSeen(result) }));

  const searchAddress = (query, params) =>
    `${SEARCH}?search_query=${encodeURIComponent(query).replace(/%20/g, "+")}${params ? `&sp=${encodeURIComponent(encodeURIComponent(params))}` : ""}`;

  function openSearch(query, params = "") {
    const url = searchAddress(query, params);
    orLoad(url);
    root.classList.add("is-changing"); // until the new results are here
    window.dispatchEvent(new CustomEvent("yt-subs-open-search", { detail: JSON.stringify({ url, query, params }) }));
  }

  function searchIn(group) {
    history.replaceState(history.state, "", `${location.pathname}${location.search}${group ? `#${group}` : ""}`);
    set({ group, allMine: false });
    Data.loadSearch(...searched(), group);
    window.scrollTo(0, 0);
  }

  // What's in the address: the words, and YouTube's code for any filter.
  function searched() {
    const address = new URLSearchParams(location.search);
    let filter = address.get("sp") || "";
    try {
      filter = decodeURIComponent(filter);
    } catch {}
    return [(address.get("search_query") || "").trim(), filter];
  }

  function correction({ corrected, query }) {
    if (!corrected?.to) return null;
    const link = (words, params) =>
      el(
        "a",
        {
          href: searchAddress(words, params),
          className: "ytsubs-link",
          onclick: (event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            openSearch(words, params);
          },
        },
        words
      );
    return el(
      "p",
      { className: "ytsubs-correction" },
      corrected.only ? ["Did you mean ", link(corrected.to), "?"] : ["Showing results for ", el("strong", {}, corrected.to), ". Search instead for ", link(corrected.from || query, corrected.params && decodeURIComponent(corrected.params)), "."]
    );
  }

  const channelResult = ({ id, title, url, avatar, details }) =>
    el(
      "a",
      { className: "ytsubs-channel", href: url },
      avatar && el("img", { src: avatar, alt: "", loading: "lazy" }),
      el("strong", {}, title),
      el("span", {}, [state.channels.some((channel) => channel.id === id) && "Following", details].filter(Boolean).join(" · "))
    );

  function searchPage(group) {
    const { search } = state;
    const button = (label, onclick) => el("button", { type: "button", className: "ytsubs-button ytsubs-more", onclick }, label);
    if (!search || search.status === "loading") return [el("p", { className: "ytsubs-empty", role: "status" }, "Searching…")];
    const mine = Data.searchMine(group?.id);
    const shown = new Set(mine.videos.map(({ id }) => id));
    const others = search.results.filter(({ id }) => !shown.has(id));
    const everything = group || ui.allMine;
    const listed = everything ? mine.videos.slice(0, ui.shown) : mine.videos.slice(0, ROW_SIZE);
    const where = group ? group.name : "your channels";
    return [
      !group && correction(search),
      !group && search.channels.length > 0 && el("div", { className: "ytsubs-found-channels" }, search.channels.slice(0, 3).map(channelResult)),
      (group || mine.videos.length > 0 || (mine.waiting && mine.channels.length > 0)) &&
        el(
          "section",
          { className: "ytsubs-row", "data-results": "mine" },
          el(
            "header",
            {},
            el("h2", {}, `From ${where}`),
            !group &&
              !everything &&
              mine.videos.length > 4 &&
              el("button", { type: "button", className: "ytsubs-link", onclick: () => set({ allMine: true, shown: PAGE_SIZE }) }, `See all ${mine.videos.length}`)
          ),
          mine.waiting
            ? el("p", { className: "ytsubs-empty is-row", role: "status" }, `Searching ${plural(mine.channels.length, "channel")}…`)
            : el("div", { className: `ytsubs-grid${everything ? "" : " is-row"}` }, listed.map(resultCard)),
          group && !mine.waiting && !mine.videos.length && !mine.failed && el("p", { className: "ytsubs-empty" }, `Nothing found in ${group.name}.`),
          mine.failed > 0 &&
            el(
              "p",
              { className: "ytsubs-empty" },
              `Couldn't search ${plural(mine.failed, "channel")}. `,
              el("button", { type: "button", className: "ytsubs-button", onclick: () => Data.retryMine(group?.id) }, "Try again")
            ),
          everything && mine.videos.length > ui.shown && button("Show more", () => set({ shown: ui.shown + PAGE_SIZE }))
        ),
      group
        ? !mine.waiting && el("button", { type: "button", className: "ytsubs-link ytsubs-everywhere", onclick: () => searchIn(null) }, "Search all of YouTube")
        : el(
            "section",
            { className: "ytsubs-row", "data-results": "others" },
            el("header", {}, el("h2", {}, mine.videos.length || mine.waiting ? "Everything else" : "Results")),
            others.length ? el("div", { className: "ytsubs-grid" }, others.map(resultCard)) : el("p", { className: "ytsubs-empty" }, mine.videos.length ? "Nothing else found." : "Nothing found. Try different words."),
            search.more === "failed" && el("p", { className: "ytsubs-empty", role: "status" }, "Couldn't load more results."),
            search.next && button(search.more === "loading" ? "Loading…" : search.more === "failed" ? "Try again" : "Show more", Data.moreResults)
          ),
    ];
  }

  function renderSearch() {
    if (!state.channels.length || state.search?.theirs || state.search?.status === "failed") return root.replaceChildren();
    const searchSwitch = segmented("Search view", ui.search, [["groups", "Your channels first"], ["youtube", "YouTube"]], setSearch);
    if (ui.search === "youtube") {
      root.replaceChildren(el("div", { className: "ytsubs-top" }, el("div", { className: "ytsubs-actions" }, searchSwitch)));
      return;
    }
    const [query, filter] = searched();
    const groups = Data.groups();
    const group = groups.find(({ id }) => id === ui.group);
    const known = Data.SEARCH_TIMES.some(({ id }) => id === filter);
    // The code for "search instead for" isn't a filter you chose.
    const times = known || filter === "QgIIAQ==" ? Data.SEARCH_TIMES : [...Data.SEARCH_TIMES, { id: filter, name: "Filtered" }];
    const time = el(
      "select",
      { "aria-label": "Uploaded", onchange: () => openSearch(query, time.value) },
      times.map(({ id, name }) => el("option", { value: id, selected: id === filter }, name))
    );
    replacePage(
      el("div", { className: "ytsubs-top" }, el("h1", {}, query), el("div", { className: "ytsubs-actions" }, time, searchSwitch)),
      el("div", { className: "ytsubs-bar" }, groupChips(groups, group?.id || null, searchIn)),
      searchPage(group)
    );
  }

  // ---------- A channel's page ----------

  const showsPage = () => ui.page === "best" && state.channels.length > 0 && state.page?.status !== "failed";

  // YouTube's own page is hidden only on the front tab, and as soon as that's opened.
  function hideTheirPage() {
    document.documentElement.toggleAttribute("ytsubs-channel", onFront() && showsPage());
    if (root?.classList.contains("is-channel") && !onFront()) root.remove();
  }

  // The topic or search is kept in the address, so it's still there when you come back.
  function choosePage({ topic = null, query = "" }) {
    const chosen = topic ? `#topic=${encodeURIComponent(topic)}` : query ? `#search=${encodeURIComponent(query)}` : "";
    history.replaceState(history.state, "", `${location.pathname}${location.search}${chosen}`);
    pageSearch.querySelector("input").value = query;
    set({ pageTopic: topic, shown: PAGE_SIZE });
    Data.searchPage(query);
  }

  function readPageAddress() {
    const [, name, value = ""] = location.hash.match(/^#(topic|search)=(.*)$/) || [];
    try {
      return { [name === "topic" ? "topic" : "query"]: decodeURIComponent(value) };
    } catch {
      return {};
    }
  }

  // One box for good, so redrawing doesn't lose what you're typing.
  let pageSearch;

  function makePageSearch() {
    const input = el("input", { type: "search", placeholder: "Search this channel", "aria-label": "Search this channel", maxLength: 100 });
    const form = el("form", { className: "ytsubs-page-search", role: "search" }, input);
    // YouTube's own shortcuts shouldn't hear what you type.
    for (const type of ["keydown", "keyup", "keypress"]) form.addEventListener(type, (event) => event.stopPropagation());
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      choosePage({ query: input.value.trim() });
    });
    input.addEventListener("input", () => !input.value && state.page?.search && choosePage({}));
    return form;
  }

  function channelPage() {
    const { page } = state;
    if (page?.status !== "ready") return [el("p", { className: "ytsubs-empty is-row", role: "status" }, "Finding the best videos…")];
    // Everything here is from one channel, so its name isn't repeated on each.
    const cards = (videos) => videos.map((video) => videoCard({ ...video, channel: null, seen: Data.isSeen(video) }));
    const grid = (videos) => [
      el("div", { className: "ytsubs-grid" }, cards(videos.slice(0, ui.shown))),
      videos.length > ui.shown && el("button", { type: "button", className: "ytsubs-button ytsubs-more", onclick: () => set({ shown: ui.shown + PAGE_SIZE }) }, "Show more"),
    ];
    const section = (name, title, aside, ...children) =>
      el("section", { className: "ytsubs-row", "data-part": name }, el("header", {}, el("h2", {}, title), aside), ...children);
    const theirs = (tab, label) => el("a", { className: "ytsubs-link", href: `${page.channel.url}/${tab}` }, label);

    const { search } = page;
    if (search) {
      if (search.status === "loading") return [el("p", { className: "ytsubs-empty is-row", role: "status" }, `Searching ${page.channel.title}…`)];
      return [
        section(
          "found",
          `Results for “${search.query}”`,
          theirs(`search?query=${encodeURIComponent(search.query)}`, "YouTube's results"),
          search.status === "failed" && el("p", { className: "ytsubs-empty" }, "Couldn't search older videos, so these are only the best-known and most recent."),
          search.videos.length ? grid(search.videos) : el("p", { className: "ytsubs-empty" }, "Nothing with those words. Try fewer or different ones.")
        ),
        search.related.length > 0 && section("related", "Might also fit", null, el("div", { className: "ytsubs-grid is-row" }, cards(search.related.slice(0, ROW_SIZE)))),
      ];
    }

    const onTopic = Data.pageOnTopic(ui.pageTopic);
    if (onTopic) {
      const older = el("button", { type: "button", className: "ytsubs-link", onclick: () => choosePage({ query: ui.pageTopic }) }, "Search older videos too");
      return [section("topic", ui.pageTopic, older, grid(onTopic))];
    }

    const best = Data.bestOfPage();
    const latest = page.recent;
    return [
      latest.length > 0 && section("latest", "Latest", theirs("videos", "See all"), best.length ? el("div", { className: "ytsubs-grid is-row" }, cards(latest.slice(0, ROW_SIZE))) : grid(latest)),
      best.length > 0 && section("best", "Best of", el("span", {}, "Most watched, from any year"), grid(best)),
    ];
  }

  function renderChannel() {
    hideTheirPage();
    renderOwner();
    if (!onFront()) return;
    const { page } = state;
    if (!state.channels.length || page?.status === "failed") return root.replaceChildren();
    const pageSwitch = segmented("Channel view", ui.page, [["best", "Best of"], ["youtube", "YouTube"]], setPage);
    if (ui.page === "youtube") {
      root.replaceChildren(el("div", { className: "ytsubs-line" }, el("div", { className: "ytsubs-actions" }, pageSwitch)));
      return;
    }
    const chip = (name, label) =>
      el("button", { type: "button", "aria-pressed": String(!page.search && ui.pageTopic === name), onclick: () => choosePage({ topic: name }) }, label);
    const topics = page?.topics || [];
    const typing = pageSearch.contains(document.activeElement);
    replacePage(
      el(
        "div",
        { className: "ytsubs-line" },
        pageSearch,
        rail(`topics ${page?.channel.id}`, el("div", { className: "ytsubs-topics", role: "group", "aria-label": "Topics" }, topics.length > 0 && [chip(null, "Everything"), ...topics.map(({ name }) => chip(name, name))])),
        pageSwitch
      ),
      channelPage()
    );
    if (typing) pageSearch.querySelector("input").focus({ preventScroll: true });
  }

  // ---------- Next to a video ----------

  const alongside = () => state.watch.similar;

  function watchPanel() {
    const { watch } = state;
    const groups = Data.groups();
    const ALL = "all";
    const select = el(
      "select",
      { "aria-label": "Show videos from", onchange: () => Data.fillWatch(select.value === ALL ? null : select.value) },
      el("option", { value: ALL }, "All subscriptions"),
      groups.map(({ id, name }) => el("option", { value: id }, name))
    );
    select.value = watch.groupId || ALL;
    const tabs = [["similar", "Up next"], watch.chapters.length && ["chapters", "Chapters"], watch.captioned && ["transcript", "Transcript"]].filter(Boolean);
    const tab = tabs.some(([name]) => name === ui.watchTab) ? ui.watchTab : "similar";
    const videos = alongside();
    const list = () => {
      if (watch.status === "loading") return el("p", { className: "ytsubs-empty", role: "status" }, "Finding videos…");
      if (!videos.length) return el("p", { className: "ytsubs-empty" }, "Nothing here you haven't already watched.");
      return el("div", { className: "ytsubs-list has-first" }, videos.map(videoCard));
    };
    return [
      el(
        "header",
        { className: "ytsubs-side-header" },
        tabs.length > 1
          ? segmented("Beside the video", tab, tabs, (watchTab) => {
              set({ watchTab });
              if (watchTab === "transcript") Data.loadTranscript();
            })
          : el("h2", {}, "Up next"),
        tab === "similar" && select
      ),
      tab === "chapters" ? chapterList(watch.chapters) : tab === "transcript" ? transcriptPanel(watch) : list(),
      el("button", { type: "button", className: "ytsubs-link", onclick: () => setWatch("youtube") }, "Show YouTube's suggestions"),
    ];
  }

  // Next to YouTube's Subscribe button: which group this channel is in. Only rebuilt when
  // something in it changes, or an open menu would close.
  let ownerKey = "";
  let ownerId = null;

  function renderOwner() {
    // Under a video, or at the top of a channel's page.
    const watch = onWatch() ? state.watch : state.page;
    const channel = (onWatch() ? showsOurs() : ui.page === "best" && state.channels.length > 0) && watch?.channel;
    const { id } = channel || {};
    const followed = Data.isFollowed(id);
    const group = Data.chosenGroup(id);
    const names = new Map(Data.allGroups().map((other) => [other.id, other.name]));
    const { suggested } = watch || {};
    const key = id ? JSON.stringify([id, followed, group, suggested, [...names]]) : "";
    if (key === ownerKey) return;
    // Still naming a new group for the same channel.
    if (owner.querySelector("form") && ownerId === id) return;
    ownerKey = key;
    ownerId = id;
    if (!id) return owner.replaceChildren();
    const first = [
      // A channel you follow is always in a group, once it has been read.
      (!followed || !group) && el("option", { value: "" }, group ? "No group" : "Add to group"),
      suggested && suggested !== group && el("option", { value: suggested }, `${names.get(suggested)} (suggested)`),
    ].filter(Boolean);
    const menu = groupMenu(channel, {
      first,
      onMove: (groupId) => {
        renderOwner();
        owner.querySelector("select")?.focus();
        // The list beside the video follows, if the group has other channels in it.
        const others = groupId && state.channels.some((other) => other.id !== id && Data.groupOf(other.id) === groupId);
        if (others && onWatch() && state.watch === watch) Data.fillWatch(groupId);
      },
    });
    owner.replaceChildren(menu, el("p", { role: "status" }, !followed && group ? "once you subscribe" : ""));
  }

  const playingVideo = () => document.querySelector("#movie_player video");

  let waiting = null; // Where to go once the ad is over.

  function playFrom(start) {
    const video = playingVideo();
    if (!video) return;
    // An ad plays in the same element, so moving it now would only move the ad.
    const inAd = video.closest(".ad-showing");
    waiting = inAd ? { start, id: state.watch?.id } : null;
    if (!inAd) video.currentTime = start;
    video.play().catch(() => {});
  }

  // Kept between redraws, with what you searched for and how far you'd scrolled.
  let transcriptKept = { lines: null, node: null };

  function transcriptPanel({ transcript }) {
    if (!transcript || transcript.status === "loading") return el("p", { className: "ytsubs-empty", role: "status" }, "Loading the transcript…");
    if (transcript.status === "failed") {
      return el(
        "div",
        { className: "ytsubs-empty" },
        el("p", { role: "status" }, "Couldn't load the transcript."),
        el("button", { type: "button", className: "ytsubs-button", onclick: Data.loadTranscript }, "Try again")
      );
    }
    const { lines } = transcript;
    if (transcriptKept.lines === lines) return transcriptKept.node;

    const found = el("p", { className: "ytsubs-found", role: "status" });
    const list = el("ol", { className: "ytsubs-lines", tabIndex: -1 });
    const input = el("input", { type: "search", placeholder: "Search this video", "aria-label": "Search the transcript" });
    const marked = (text, ranges = []) => {
      let done = 0;
      const parts = ranges.flatMap(([from, to]) => {
        const before = text.slice(done, from);
        done = to;
        return [before, el("mark", {}, text.slice(from, to))];
      });
      return [...parts, text.slice(done)];
    };
    const fill = () => {
      const searching = Boolean(input.value.trim());
      const { ranges, count } = Topics.findInLines(lines.map(({ text }) => text), input.value);
      found.textContent = !searching ? "" : count ? `Found ${count === 1 ? "once" : plural(count, "time")}` : "Not found in this video.";
      list.replaceChildren(
        ...lines.flatMap(({ start, time, text }, index) =>
          searching && !ranges.has(index)
            ? []
            : [
                el(
                  "li",
                  {},
                  el("button", { type: "button", "data-start": start, onclick: () => playFrom(start) }, el("span", {}, time), el("span", {}, marked(text, ranges.get(index))))
                ),
              ]
        )
      );
      list.classList.toggle("is-searching", searching);
      list.scrollTop = 0;
      markPlaying(node);
    };
    // YouTube's own shortcuts shouldn't hear what you type.
    for (const type of ["keydown", "keyup", "keypress"]) input.addEventListener(type, (event) => event.stopPropagation());
    input.addEventListener("keydown", (event) => event.key === "Enter" && list.querySelector("button")?.click());
    input.addEventListener("input", fill);
    const node = el("div", { className: "ytsubs-transcript" }, input, found, list);
    list.addEventListener("mouseleave", () => markPlaying());
    list.style.setProperty("--time-width", `${Math.max(...lines.map(({ time }) => time.length))}ch`);
    transcriptKept = { lines, node };
    fill();
    return node;
  }

  function chapterList(chapters) {
    const node = el(
      "ol",
      { className: "ytsubs-chapters" },
      chapters.map(({ start, title, time, image }) =>
        el(
          "li",
          {},
          el(
            "button",
            {
              type: "button",
              "data-start": start,
              onclick: () => playFrom(start),
            },
            image && el("img", { src: image, alt: "", loading: "lazy" }),
            el("strong", {}, title),
            el("span", {}, time)
          )
        )
      )
    );
    markPlaying(node);
    return node;
  }

  // Shows which chapter or line is playing. During an ad, the time isn't the video's.
  function markPlaying(node = root?.querySelector(".ytsubs-chapters, .ytsubs-transcript")) {
    const video = playingVideo();
    if (!node || !video || video.closest(".ad-showing")) return;
    const current = [...node.querySelectorAll("[data-start]")].findLast((button) => Number(button.dataset.start) <= video.currentTime + 0.3);
    const before = node.querySelector("[aria-current]");
    if (before !== current) {
      before?.removeAttribute("aria-current");
      current?.setAttribute("aria-current", "true");
    }
    // The transcript follows along, unless you're reading or searching it.
    const list = node.querySelector(".ytsubs-lines");
    if (!list || !current || list.matches(":hover, :focus-within, .is-searching")) return;
    const away = current.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
    if (before !== current || Math.abs(away) > list.clientHeight / 2) list.scrollTop += away;
  }

  // Under the video: rows to browse, then the comments when you want them.
  function belowPanel() {
    const { watch } = state;
    const group = Data.groups().find(({ id }) => id === watch.groupId);
    const row = (name, title, videos, onclick) =>
      videos.length > 0 &&
      el(
        "section",
        { className: "ytsubs-row" },
        el("header", {}, el("h2", {}, title), onclick && el("button", { type: "button", className: "ytsubs-link", onclick }, "See all")),
        rail(`${name} ${watch.id}`, el("div", { className: "ytsubs-strip" }, videos.map(videoCard)))
      );
    const ready = watch.status === "ready";
    return [
      ready && row("more", `More from ${watch.channel.title}`, watch.more),
      ready && row("latest", group ? `New in ${group.name}` : "New from your subscriptions", watch.latest, group && (() => openGroup(group.id))),
      commentsClosed() &&
        el("button", { type: "button", className: "ytsubs-button ytsubs-comments", onclick: () => set({ commentsFor: playingId() }) }, "Show comments"),
    ];
  }

  const showsOurs = () => ui.watch === "groups" && state.channels.length > 0 && state.watch?.status !== "failed";
  // A link to one comment should still show it.
  const commentsClosed = () =>
    showsOurs() && ui.comments === "closed" && ui.commentsFor !== playingId() && !new URLSearchParams(location.search).has("lc");

  // ---------- When a video ends ----------

  // Playlists carry on in their own order, so those are left to YouTube.
  const endsWithOurs = () =>
    ui.watch === "groups" &&
    state.channels.length > 0 &&
    state.watch?.status !== "failed" &&
    !new URLSearchParams(location.search).has("list");

  function videoEnded({ target }) {
    const player = target.closest?.("#movie_player");
    if (!player || player.classList.contains("ad-showing") || !onWatch() || !root || !endsWithOurs()) return;
    closeEnding();
    const auto = player.querySelector(".ytp-autonav-toggle-button")?.getAttribute("aria-checked") === "true";
    ending = { id: playingId(), player, auto };
    if (auto) stopTheirCountdown(ending);
    showEnding();
  }

  // Presses YouTube's own Cancel, which leaves your autoplay setting as it is.
  async function stopTheirCountdown(ended) {
    for (let attempt = 0; attempt < 30 && ending === ended; attempt++) {
      if (!ended.player.classList.contains("ytp-autonav-endscreen-cancelled-state")) {
        ended.player.querySelector(".ytp-autonav-endscreen-upnext-cancel-button")?.click();
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  // Also called when videos arrive, in case the video ended before they did.
  function showEnding() {
    if (!ending || ending.node || state.watch?.id !== ending.id || state.watch.status !== "ready") return;
    const videos = alongside().filter((video) => !Data.isSeen(video));
    if (!videos.length) return;
    const [next] = videos;
    const button = (label, onclick, className = "") => el("button", { type: "button", className, onclick }, label);
    const seconds = el("span", { role: "status" });
    const upNext =
      ending.auto &&
      el(
        "div",
        { className: "ytsubs-end-next" },
        el("img", { src: `https://i.ytimg.com/vi/${next.id}/mqdefault.jpg`, alt: "" }),
        el(
          "div",
          {},
          seconds,
          el("h2", {}, next.title),
          next.channel && el("p", {}, next.channel.title),
          button("Play now", () => playNext(next), "is-main"),
          button("Cancel", () => {
            clearInterval(ending.timer);
            upNext.remove();
          })
        )
      );
    ending.node = el(
      "div",
      { className: "ytsubs-end-screen", role: "group", "aria-label": "What to watch next" },
      upNext,
      el(
        "div",
        { className: "ytsubs-end-grid" },
        videos.slice(ending.auto ? 1 : 0).slice(0, 6).map((video) =>
          el(
            "a",
            {
              href: addressOf(video),
              onclick: (event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                playNext(video);
              },
            },
            el("img", { src: `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`, alt: "" }),
            el("strong", {}, video.title),
            video.channel && el("span", {}, video.channel.title)
          )
        )
      )
    );
    // A click here shouldn't also reach the player, which would replay the video.
    for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "keydown"]) {
      ending.node.addEventListener(type, (event) => event.stopPropagation());
    }
    ending.player.append(ending.node);

    if (!ending.auto) return;
    const until = Date.now() + COUNTDOWN * 1000;
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) return playNext(next);
      seconds.textContent = `Up next in ${left}`;
    };
    ending.timer = setInterval(tick, 250);
    tick();
  }

  function playNext(video) {
    closeEnding();
    openVideo(video);
  }

  function closeEnding() {
    if (!ending) return;
    clearInterval(ending.timer);
    ending.node?.remove();
    ending = null;
  }

  function suggestions(group) {
    const { status, channels } = Data.similarTo(group.id, { size: ui.size, channelId: ui.channel });
    const only = group.channels.find(({ id }) => id === ui.channel);
    const button = (label, onclick) => el("button", { type: "button", className: "ytsubs-button", onclick }, label);
    const find = () => Data.loadSimilar(group.id, { more: true });
    const note = (text, ...actions) => el("div", { className: "ytsubs-empty" }, el("p", { role: "status" }, text), actions);
    const sizes = [[null, "Any size"], ["small", "Under 50K"], ["medium", "50K to 500K"], ["large", "Over 500K"]];
    return [
      el(
        "div",
        { className: "ytsubs-try-header" },
        el("p", {}, `Channels you don't follow, similar to ${only ? only.title : "the ones in this group"}.`),
        status === "loading" && channels.length > 0 && el("p", { className: "ytsubs-finding", role: "status" }, "Finding more…"),
        segmented("Subscribers", ui.size, sizes, (size) => set({ size, shownChannels: TRY_PAGE_SIZE }))
      ),
      dismissedNotice(),
      ...channels.slice(0, ui.shownChannels).map(suggestion),
      status === "loading" && !channels.length && note("Looking for similar channels…"),
      status === "failed" && note("Couldn't load similar channels.", button("Try again", find)),
      channels.length > ui.shownChannels
        ? button("Show more", () => set({ shownChannels: ui.shownChannels + TRY_PAGE_SIZE }))
        : status === "ready" && note(channels.length ? "That's everything found so far." : "No similar channels found.", button("Look for more", find)),
    ];
  }

  function groupPage(group) {
    const isBest = ui.view === "best";
    const isTry = ui.view === "try";
    const shownChannels = group.channels.filter((channel) => !ui.channel || channel.id === ui.channel);
    const topics = Data.topicsFor(group);
    const topic = topics.find(({ name }) => name === ui.topic);
    const listed = () => {
      if (topic) {
        const videos = Data.videosOnTopic(shownChannels, topic, { latest: !isBest, shorts: ui.shorts });
        return { videos, waiting: !Data.libraryReady(shownChannels) };
      }
      if (isBest) return Data.best(shownChannels);
      return { videos: visibleVideos(group.videos).filter((video) => shownChannels.includes(video.channel)) };
    };
    const { videos, waiting } = isTry ? { videos: [] } : listed();
    const emptyMessage = () => {
      if (topic) return `No videos about ${topic.name} here.`;
      if (isBest) return "Couldn't find any standout videos here. Try Latest instead.";
      return ui.shorts ? "No recent videos." : "No recent videos. Turn on Shorts to see those too.";
    };
    const topicChip = (name, label) =>
      el("button", { type: "button", "aria-pressed": String((topic?.name || null) === name), onclick: () => set({ topic: name, shown: PAGE_SIZE }) }, label);
    const latest = (channel) => state.videos[channel.id]?.items[0]?.published || 0;
    const channels = [...group.channels].sort((a, b) => latest(b) - latest(a));
    const isNew = (channel) => latest(channel) > Date.now() - DAY;
    const views = segmented("Videos to show", ui.view, [["best", "Best of"], ["latest", "Latest"], ["try", "Why not try?"]], setView);
    const top = [
      hero(group),
      el(
        "div",
        { className: "ytsubs-line" },
        rail(
          `channels ${group.id}`,
          el(
            "div",
            { className: "ytsubs-channels" },
            channels.map((channel) =>
              el(
                "button",
                {
                  type: "button",
                  className: isNew(channel) ? "is-new" : "",
                  title: isNew(channel) ? `${channel.title}: new today` : channel.title,
                  "aria-pressed": String(ui.channel === channel.id),
                  onclick: () => set({ channel: ui.channel === channel.id ? null : channel.id, shown: PAGE_SIZE }),
                },
                el("img", { src: channel.avatar, alt: "", loading: "lazy" }),
                el("span", {}, channel.title)
              )
            )
          )
        ),
        el("button", { type: "button", className: "ytsubs-button", onclick: () => editChannels(group.id) }, "Edit channels")
      ),
    ];
    if (isTry) return [...top, el("div", { className: "ytsubs-line" }, views), ...suggestions(group)];
    return [
      ...top,
      el(
        "div",
        { className: "ytsubs-line" },
        views,
        ui.view === "latest" &&
          el(
            "button",
            { type: "button", className: "ytsubs-button", "aria-pressed": String(ui.shorts), onclick: () => set({ shorts: !ui.shorts }) },
            "Shorts"
          ),
        rail(
          `topics ${group.id}`,
          el(
            "div",
            { className: "ytsubs-topics", role: "group", "aria-label": "Topics" },
            topics.length > 0 && [topicChip(null, "All topics"), ...topics.map(({ name }) => topicChip(name, name))],
            !topics.length && !Data.libraryReady(group.channels) && el("span", { role: "status" }, "Finding topics…")
          )
        ),
        el("button", { type: "button", className: "ytsubs-link", onclick: () => editTopics(group) }, topics.length ? "Edit topics" : "Add topics")
      ),
      // Shown all at once, so videos don't shuffle while you're choosing one.
      waiting
        ? el("p", { className: "ytsubs-empty", role: "status" }, `Finding videos from ${plural(shownChannels.length, "channel")}…`)
        : videos.length
          ? el("div", { className: "ytsubs-grid" }, videos.slice(0, ui.shown).map(videoCard))
          : el("p", { className: "ytsubs-empty" }, emptyMessage()),
      !waiting &&
        videos.length > ui.shown &&
        el("button", { type: "button", className: "ytsubs-button ytsubs-more", onclick: () => set({ shown: ui.shown + PAGE_SIZE }) }, "Show more"),
    ];
  }

  // Channels you follow but might not need any more. Only ever a suggestion: unsubscribing
  // is left to YouTube's own button.
  function tidyPage() {
    const { items, known, failed } = Data.tidyUp();
    const { tidying } = state;
    const lists = {
      all: items.filter(({ kept }) => !kept),
      quiet: items.filter(({ kept, quiet }) => !kept && quiet),
      unwatched: items.filter(({ kept, unwatched }) => !kept && unwatched),
      kept: items.filter(({ kept }) => kept),
    };
    const names = { all: "Everything", quiet: "Gone quiet", unwatched: "Not watching", kept: "Kept" };
    const options = Object.keys(lists).filter((name) => name !== "kept" || lists.kept.length);
    const chosen = options.includes(ui.tidy) ? ui.tidy : "all";
    const listed = lists[chosen];

    const choose = (channel, kept) => {
      // The row goes away, so move the keyboard to the one that takes its place.
      const index = listed.findIndex((item) => item.channel === channel);
      ui.tidyKept = kept ? channel : null;
      Data.keep(channel.id, kept);
      const buttons = root.querySelectorAll(".ytsubs-tidy button");
      (buttons[index] || buttons[buttons.length - 1])?.focus({ preventScroll: true });
    };
    const row = ({ channel, group, quiet, unwatched, empty, newest, total, lately, many, videos, kept }) => {
      const posts = lately ? `posted ${lately}${many ? " or more" : ""} in the last month` : newest && !quiet ? `last video ${timeAgo(newest)}` : "";
      const reasons = [
        empty ? "It has no videos" : quiet && `Last video ${timeAgo(newest)}`,
        unwatched && `You haven't watched any of its ${total >= 100 ? "newest 100" : total} videos${posts ? `, and it ${posts.replace(/^last video/, "last posted")}` : ""}`,
      ].filter(Boolean);
      return el(
        "li",
        { className: "ytsubs-tidy", "data-channel": channel.id },
        channel.avatar ? el("img", { src: channel.avatar, alt: "", loading: "lazy" }) : el("i"),
        el("div", {}, el("h3", {}, el("a", { href: channel.url }, channel.title)), group && el("p", {}, group), reasons.map((reason) => el("p", {}, reason))),
        el("div", { className: "ytsubs-tidy-videos", "aria-hidden": "true" }, videos.map(({ id, title }) => el("img", { src: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, alt: "", title, loading: "lazy" }))),
        el(
          "footer",
          {},
          el("a", { className: "ytsubs-button", href: channel.url, target: "_blank", rel: "noopener", "aria-label": `Open ${channel.title} in a new tab` }, "Open channel"),
          el("button", { type: "button", className: "ytsubs-button", "aria-label": `${kept ? "Stop keeping" : "Keep"} ${channel.title}`, onclick: () => choose(channel, !kept) }, kept ? "Stop keeping" : "Keep")
        )
      );
    };
    return [
      el(
        "div",
        { className: "ytsubs-tidy-top" },
        el("h2", {}, "Tidy up"),
        el("p", {}, "Channels that haven't posted for a year, or whose videos you don't seem to watch. To leave one, open it and use YouTube's own Subscribed button. It then disappears from here.")
      ),
      el("div", { className: "ytsubs-line" }, segmented("Channels to show", chosen, options.map((name) => [name, `${names[name]} ${lists[name].length}`]), (tidy) => set({ tidy, shown: TIDY_PAGE, tidyKept: null }))),
      tidying && el("p", { className: "ytsubs-status", role: "status" }, `Checking which channels you watch: ${tidying.done} of ${tidying.total}`),
      !tidying && !known && el("p", { className: "ytsubs-status" }, "YouTube isn't marking any videos as watched, so this only has channels that have gone quiet. Your watch history may be turned off."),
      known && chosen !== "quiet" && chosen !== "kept" && el("p", { className: "ytsubs-status" }, "This goes by YouTube's watch history. Shorts and live streams don't count, and neither does anything you watched signed out."),
      failed > 0 &&
        !tidying &&
        el("p", { className: "ytsubs-status" }, `Couldn't check ${plural(failed, "channel")}. `, el("button", { type: "button", className: "ytsubs-button", onclick: () => Data.loadTidy({ retry: true }) }, "Try again")),
      ui.tidyKept &&
        el(
          "div",
          { className: "ytsubs-notice" },
          el("p", { role: "status" }, `${ui.tidyKept.title} is kept, and won't be listed again.`),
          el("button", { type: "button", className: "ytsubs-button", onclick: () => choose(ui.tidyKept, false) }, "Undo")
        ),
      listed.length
        ? el("ul", { className: "ytsubs-tidy-list" }, listed.slice(0, ui.shown).map(row))
        : !tidying && el("p", { className: "ytsubs-empty" }, "Nothing to tidy up here."),
      listed.length > ui.shown && el("button", { type: "button", className: "ytsubs-button ytsubs-more", onclick: () => set({ shown: ui.shown + TIDY_PAGE }) }, "Show more"),
    ];
  }

  function segmented(label, current, options, choose) {
    return el(
      "div",
      { className: "ytsubs-switch", role: "group", "aria-label": label },
      options.map(([value, name]) =>
        el("button", { type: "button", "aria-pressed": String(current === value), onclick: () => choose(value) }, name)
      )
    );
  }

  const modeSwitch = () =>
    segmented("Subscriptions view", ui.mode, [["groups", "Groups"], ["timeline", "Timeline"]], setMode);

  // Chooses a channel's group. first: options to put above the groups.
  function groupMenu(channel, { first = [], onNew, onMove } = {}) {
    const NEW = "new-group";
    const move = async (id) => {
      await Data.moveChannel(channel.id, id || null);
      onMove?.(id || null);
    };
    const select = el(
      "select",
      { "aria-label": `Group for ${channel.title}` },
      first,
      Data.allGroups().map(({ id, name }) => el("option", { value: id }, name)),
      el("option", { value: NEW }, "New group…")
    );
    select.value = Data.chosenGroup(channel.id) || "";
    select.addEventListener("change", () => {
      if (select.value !== NEW) return move(select.value);
      const input = el("input", { type: "text", placeholder: "Group name", maxLength: 40, "aria-label": "Name of the new group" });
      const form = el("form", {}, input, el("button", { type: "submit", className: "ytsubs-button" }, "Add"));
      const close = () => {
        select.value = Data.chosenGroup(channel.id) || "";
        form.replaceWith(select);
      };
      // YouTube's own shortcuts shouldn't hear what you type.
      for (const type of ["keydown", "keyup", "keypress"]) form.addEventListener(type, (event) => event.stopPropagation());
      form.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault(); // Only this closes, not the dialog around it.
        close();
        select.focus();
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const name = input.value.trim();
        if (!name) return input.focus();
        const id = await Data.addGroup(name);
        if (![...select.options].some((option) => option.value === id)) select.prepend(el("option", { value: id }, name));
        onNew?.(id, name);
        // Put back first, as moving the channel can redraw what's around it.
        select.value = id;
        form.replaceWith(select);
        await move(id);
      });
      select.replaceWith(form);
      input.focus();
    });
    return select;
  }

  function editChannels(groupId) {
    const group = Data.groups().find(({ id }) => id === groupId);
    if (!group) return;

    const row = (channel) => {
      const select = groupMenu(channel, {
        // Offer a new group in every other menu too.
        onNew: (id, name) => {
          for (const other of dialog.querySelectorAll("select")) {
            if (![...other.options].some((option) => option.value === id)) other.prepend(el("option", { value: id }, name));
          }
        },
      });
      return el("li", {}, el("img", { src: channel.avatar, alt: "" }), el("span", {}, channel.title), select);
    };

    openDialog(
      `Channels in ${group.name}`,
      "Done",
      el("ul", {}, [...group.channels].sort((a, b) => a.title.localeCompare(b.title)).map(row))
    );
  }

  // Three steps for getting something done with whichever AI assistant the user has.
  // read(text) returns { ready, lines }: whether it can be applied, and what to say about it.
  function askAI({ title, copyNote, prompt, talkNote, pasteTitle, value = "", placeholder, read, applyLabel, onApply, back }) {
    const button = (label, onclick) => el("button", { type: "button", className: "ytsubs-button is-main", onclick }, label);
    const link = (name, href) => el("a", { href, target: "_blank", rel: "noreferrer" }, name);
    const step = (heading, ...children) => el("li", {}, el("h3", {}, heading), ...children);

    const copied = el("p", { role: "status" });
    const copy = button("Copy prompt", async () => {
      try {
        await navigator.clipboard.writeText(prompt());
        copied.textContent = "Copied. Paste it into your AI assistant.";
      } catch {
        copied.textContent = "Couldn't copy the prompt. Click this page, then try again.";
      }
    });

    // Something to send back to the assistant when its answer isn't complete.
    const copyReply = (reply) =>
      el("button", {
        type: "button",
        className: "ytsubs-button",
        onclick: async ({ currentTarget }) => {
          const done = await navigator.clipboard.writeText(reply).then(() => true, () => false);
          currentTarget.textContent = done ? "Copied. Paste it into the same chat." : "Couldn't copy. Try again.";
        },
      }, "Copy a reply asking for them");

    const preview = el("div", { className: "ytsubs-preview", role: "status" });
    const input = el("textarea", { rows: 5, value, placeholder, "aria-label": "The assistant's final answer" });
    const apply = button(applyLabel, async () => {
      await onApply(input.value);
      dialog.close();
    });
    const check = () => {
      const { ready, lines, reply } = read(input.value);
      apply.disabled = !ready;
      preview.replaceChildren(...(input.value.trim() ? lines.filter(Boolean).map((line) => el("p", {}, line)) : []), ...(reply ? [copyReply(reply)] : []));
    };
    input.addEventListener("input", () => {
      check();
      if (!apply.disabled) apply.scrollIntoView({ block: "end" });
    });
    check();

    openDialog(
      title,
      "Close",
      el(
        "ol",
        { className: "ytsubs-steps" },
        step("Copy your prompt", el("p", {}, `${copyNote} Nothing is sent anywhere until you paste it.`), copy, copied),
        step(
          "Talk it through",
          el("p", {}, "Paste it into ", link("Claude", "https://claude.ai/new"), ", ", link("ChatGPT", "https://chatgpt.com/"), ", ", link("Gemini", "https://gemini.google.com/app"), ` or any other assistant, in a new chat. If it turns into an attachment, just send it. ${talkNote}`)
        ),
        step(pasteTitle, input, preview, apply)
      ),
      back &&
        el(
          "footer",
          {},
          el("button", { type: "button", className: "ytsubs-link", onclick: () => (back.run(), dialog.close()) }, back.label)
        )
    );

    dialog.update = () => {
      copy.disabled = Boolean(state.progress) || !state.channels.length;
      copy.textContent = state.progress?.total
        ? `Reading your channels: ${state.progress.done} of ${state.progress.total}`
        : "Copy prompt";
    };
    dialog.update();
  }

  const firstFew = (list) => `${list.slice(0, 12).join(", ")}${list.length > 12 ? "…" : ""}`;

  function sortWithAI() {
    askAI({
      title: "Sort with AI",
      copyNote: "It lists your channels with their descriptions and latest video titles, and explains the job.",
      prompt: Data.agentPrompt,
      talkNote: "It will suggest groups and ask what you'd change. Answer in your own words, or say “just do it”. It then writes the final sorting.",
      pasteTitle: "Paste the final sorting",
      placeholder: "Food: 1, 4, 9\nCars: 2, 3",
      read: (text) => {
        const { groups, missing, unknown, unread, isSuggestion } = Data.readAnswer(text);
        const count = groups.reduce((total, group) => total + group.numbers.length, 0);
        if (isSuggestion) {
          return { ready: false, lines: ["These are the suggested groups, without the channels in them. Tell your assistant what to change, or say “just do it”, then paste its next answer."] };
        }
        if (!count) {
          return { ready: false, lines: ["No groups found. Paste the code block from the end of your chat, with one line per group."] };
        }
        return {
          ready: true,
          lines: [
            `${plural(groups.length, "group")}, ${plural(count, "channel")}:`,
            groups.map((group) => `${group.name} (${group.numbers.length})`).join(", "),
            missing.length > 0 &&
              `${plural(missing.length, "channel")} missing from the answer. You can carry on, and they'll be sorted automatically.`,
            unread.length > 0 && `Couldn't read the numbers for ${firstFew(unread)}.`,
            unknown.length > 0 && `Ignored numbers that aren't in your list: ${firstFew(unknown)}.`,
          ],
          reply: missing.length > 0 && Data.askForMissing(missing),
        };
      },
      applyLabel: "Use these groups",
      onApply: async (text) => {
        await Data.applyAnswer(Data.readAnswer(text));
        ui.sorted = true;
        openGroup(null);
      },
      back: state.previous && { label: "Go back to the groups you had before", run: undoSort },
    });
  }

  function editTopics(group) {
    askAI({
      title: `Topics in ${group.name}`,
      copyNote: "It lists video titles from this group and explains how topics work.",
      prompt: () => Data.topicsPrompt(group),
      talkNote: "It will suggest topics and ask what you'd change. When you're happy, ask for the final list.",
      pasteTitle: "Paste the final list, or edit it yourself",
      value: Topics.format(Data.topicsFor(group)),
      placeholder: "Bread: bread, sourdough, focaccia\nCoffee: coffee, espresso",
      read: (text) => {
        const topics = Topics.parse(text);
        if (!topics.length) {
          return { ready: false, lines: ["No topics found. Put one on each line: a name, a colon, then words to look for in video titles."] };
        }
        const counted = topics.map((topic) => [topic.name, Data.videosOnTopic(group.channels, topic, {}).length]);
        const none = counted.filter(([, count]) => !count).map(([name]) => name);
        return {
          ready: true,
          lines: [
            `${plural(topics.length, "topic")}: ${counted.map(([name, count]) => `${name} (${plural(count, "video")})`).join(", ")}`,
            none.length > 0 && `No videos found for ${none.join(", ")}. Try other words for ${none.length === 1 ? "it" : "them"}.`,
          ],
        };
      },
      applyLabel: "Use these topics",
      onApply: (text) => {
        ui.topic = null;
        return Data.setTopics(group.id, Topics.parse(text));
      },
      back: state.topics[group.id] && {
        label: "Go back to automatic topics",
        run: () => {
          ui.topic = null;
          Data.setTopics(group.id, null);
        },
      },
    });
  }

  function undoSort() {
    ui.sorted = false;
    ui.group = null;
    return Data.undoAnswer();
  }

  function openDialog(title, closeLabel, ...children) {
    dialog = el(
      "dialog",
      { className: "ytsubs-dialog", "aria-label": title },
      el(
        "header",
        {},
        el("h2", {}, title),
        el("button", { type: "button", className: "ytsubs-button", onclick: () => dialog.close() }, closeLabel)
      ),
      ...children
    );
    // Keep YouTube's single-key shortcuts from firing while you type.
    dialog.addEventListener("keydown", (event) => event.stopPropagation());
    dialog.addEventListener("click", (event) => event.target === dialog && dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      dialog = null;
      render();
    });
    root.append(dialog);
    dialog.showModal();
  }

  // ---------- State ----------

  function set(changes) {
    Object.assign(ui, changes);
    render();
  }

  function openGroup(id) {
    if (onHome()) {
      pendingGroup = id;
      orLoad(id ? `${PATH}#${id}` : PATH);
      window.dispatchEvent(new CustomEvent("yt-subs-open-subscriptions"));
      return;
    }
    history.replaceState(history.state, "", id ? `${PATH}#${id}` : PATH);
    set({ group: id, topic: null, channel: null, featured: null, dismissed: null, tidyKept: null, shown: id === TIDY ? TIDY_PAGE : PAGE_SIZE, shownChannels: TRY_PAGE_SIZE });
    loadGroup();
    window.scrollTo(0, 0);
  }

  function closeTip() {
    chrome.storage.local.set({ "subs.tipClosed": true });
    set({ tipClosed: true });
  }

  function loadGroup() {
    if (location.pathname !== PATH || !ui.group || ui.mode !== "groups") return;
    if (ui.group === TIDY) return void Data.loadTidy();
    Data.loadPopular(ui.group);
    Data.loadLibrary(ui.group);
    if (ui.view === "try") Data.loadSimilar(ui.group);
    else Data.prepareSimilar(ui.group);
  }

  function setView(view) {
    // Suggestions take many requests, so they're never where a new visit starts.
    if (view !== "try") chrome.storage.local.set({ "subs.view": view });
    set({ view, dismissed: null, shown: PAGE_SIZE, shownChannels: TRY_PAGE_SIZE });
    loadGroup();
  }

  function setWatch(watch) {
    closeEnding();
    chrome.storage.local.set({ "subs.watch": watch });
    set({ watch });
    if (watch === "groups" && onWatch()) Data.loadWatch(playingId());
  }

  function setSearch(search) {
    chrome.storage.local.set({ "subs.search": search });
    set({ search });
    if (search === "groups" && onSearch()) Data.loadSearch(...searched(), ui.group);
    window.dispatchEvent(new Event("resize"));
  }

  function setPage(page) {
    chrome.storage.local.set({ "subs.page": page });
    set({ page });
    if (onChannel()) showChannel();
    window.dispatchEvent(new Event("resize"));
  }

  function setHome(home) {
    chrome.storage.local.set({ "subs.home": home });
    set({ home });
    if (home === "today" && onHome()) Data.loadHome();
    window.dispatchEvent(new Event("resize"));
  }

  function setMode(mode) {
    chrome.storage.local.set({ "subs.mode": mode });
    set({ mode });
    // YouTube lays out its grid from its width, which was zero while hidden.
    window.dispatchEvent(new Event("resize"));
  }

  // ---------- Render ----------

  function render() {
    clearTimeout(renderTimer);
    renderTimer = null;
    if (!root || dialog || !isOurs()) return;

    // Both stay set on every page: they only hide YouTube's version of each.
    document.documentElement.toggleAttribute("ytsubs-groups", ui.mode === "groups");
    // Without subscriptions there's nothing to make a page from.
    document.documentElement.toggleAttribute("ytsubs-home", ui.home === "today" && state.channels.length > 0);
    // YouTube's page shows helplines and the like for some searches; see needsTheirs.
    document.documentElement.toggleAttribute(
      "ytsubs-search",
      ui.search === "groups" && state.channels.length > 0 && !(onSearch() && (state.search?.theirs || state.search?.status === "failed"))
    );
    // If we can't tell what's playing, YouTube's suggestions are better than none.
    document.documentElement.toggleAttribute(
      "ytsubs-watch",
      showsOurs()
    );
    document.documentElement.toggleAttribute("ytsubs-no-shops", ui.shops === "hide");
    document.documentElement.toggleAttribute("ytsubs-no-comments", onWatch() && commentsClosed());
    document.documentElement.toggleAttribute("ytsubs-ending", onWatch() && endsWithOurs());
    root.classList.toggle("is-side", onWatch());
    root.classList.toggle("is-channel", onChannel());
    if (onChannel()) return renderChannel();
    if (onHome()) return renderHome();
    if (onWatch()) return renderWatch();
    if (onSearch()) return renderSearch();
    if (ui.mode === "timeline") {
      root.replaceChildren(el("div", { className: "ytsubs-top" }, el("div", { className: "ytsubs-actions" }, modeSwitch())));
      return;
    }

    const groups = Data.groups();
    const open = groups.find((group) => group.id === ui.group);
    const tidying = ui.group === TIDY && groups.length > 0;
    const { progress } = state;
    const status = progress?.total
      ? `${progress.first ? "Reading your channels for the first time" : "Updating"}: ${progress.done} of ${progress.total}`
      : state.problem || (groups.length ? "" : "Finding your subscriptions…");

    const sortButton = () => el("button", { type: "button", className: "ytsubs-button", onclick: sortWithAI }, "Sort with AI");
    const suggestSorting = !progress && groups.length > 0 && !state.layout && !ui.tipClosed && !Data.hasSortedList();
    const notice = (text, ...actions) => el("div", { className: "ytsubs-notice" }, el("p", {}, text), actions);

    replacePage(
      [
        el("h1", { className: "ytsubs-unseen" }, "Subscriptions"),
        el(
          "div",
          { className: "ytsubs-bar" },
          groupChips(groups, tidying ? TIDY : open?.id || null),
          el(
            "div",
            { className: "ytsubs-actions" },
            groups.length > 0 && el("button", { type: "button", className: "ytsubs-button", "aria-pressed": String(tidying), onclick: () => openGroup(tidying ? null : TIDY) }, "Tidy up"),
            sortButton(),
            modeSwitch()
          )
        ),
        el("p", { className: "ytsubs-status", role: "status" }, status),
        ui.sorted &&
          notice(
            `Your subscriptions are now in ${plural(groups.length, "group")}.`,
            el("button", { type: "button", className: "ytsubs-button", onclick: undoSort }, "Undo"),
            el("button", { type: "button", className: "ytsubs-button", onclick: () => set({ sorted: false }) }, "Keep")
          ),
        suggestSorting &&
          !tidying &&
          notice(
            "These groups are a first guess. Your own AI assistant can help you choose better ones.",
            sortButton(),
            el("button", { type: "button", className: "ytsubs-button", onclick: closeTip }, "Not now")
          ),
      ],
      tidying ? tidyPage() : open ? groupPage(open) : [hero(), ...groups.map(groupRow)]
    );
  }

  function renderWatch() {
    replaceIn(below, showsOurs() && state.watch ? belowPanel() : []);
    renderOwner();
    if (!state.channels.length || state.watch?.status === "failed") return root.replaceChildren();
    if (ui.watch === "groups") {
      // Redrawing would interrupt someone searching the transcript.
      const typing = document.activeElement?.closest(".ytsubs-transcript") && document.activeElement;
      const scrolled = root.querySelector(".ytsubs-lines")?.scrollTop;
      root.replaceChildren(...(state.watch ? watchPanel().filter(Boolean) : []));
      const lines = root.querySelector(".ytsubs-lines");
      if (lines && scrolled !== undefined) lines.scrollTop = scrolled;
      if (typing && root.contains(typing)) typing.focus({ preventScroll: true });
      return showEnding();
    }
    root.replaceChildren(
      el("button", { type: "button", className: "ytsubs-link", onclick: () => setWatch("groups") }, "Show videos from your groups")
    );
  }

  function renderHome() {
    if (!state.channels.length) return root.replaceChildren();
    const homeSwitch = segmented("Home view", ui.home, [["today", "Today"], ["youtube", "YouTube"]], setHome);
    if (ui.home === "youtube") {
      root.replaceChildren(el("div", { className: "ytsubs-top" }, el("div", { className: "ytsubs-actions" }, homeSwitch)));
      return;
    }
    const { progress } = state;
    const waiting = progress?.total && !Data.today();
    replacePage(
      el(
        "div",
        { className: "ytsubs-top" },
        el("h1", {}, new Date().toLocaleDateString(document.documentElement.lang || "en", { weekday: "long", day: "numeric", month: "long" })),
        el("span", { className: "ytsubs-status", role: "status" }, waiting ? `Reading your channels: ${progress.done} of ${progress.total}` : state.problem),
        el("div", { className: "ytsubs-actions" }, homeSwitch)
      ),
      el("div", { className: "ytsubs-bar" }, groupChips(Data.groups())),
      homePage()
    );
  }

  // Data arrives channel by channel; redraw at most every second and a half.
  const renderSoon = () => {
    dialog?.update?.();
    if (!state.progress) render();
    else renderTimer ??= setTimeout(render, 1500);
  };

  async function start() {
    const [saved] = await Promise.all([chrome.storage.local.get(["subs.watch", "subs.search", "subs.page", "subs.home", "subs.mode", "subs.view", "subs.tipClosed", "subs.shops", "subs.comments"]), Data.restore()]);
    if (saved["subs.watch"]) ui.watch = saved["subs.watch"];
    if (saved["subs.search"]) ui.search = saved["subs.search"];
    if (saved["subs.page"]) ui.page = saved["subs.page"];
    if (saved["subs.home"]) ui.home = saved["subs.home"];
    if (saved["subs.mode"]) ui.mode = saved["subs.mode"];
    if (saved["subs.view"]) ui.view = saved["subs.view"];
    if (saved["subs.shops"]) ui.shops = saved["subs.shops"];
    if (saved["subs.comments"]) ui.comments = saved["subs.comments"];
    ui.tipClosed = Boolean(saved["subs.tipClosed"]);
    root = el("div", { id: "ytsubs" });
    below = el("div", { id: "ytsubs-below" });
    owner = el("div", { id: "ytsubs-owner" });
    pageSearch = makePageSearch();
    Data.onChange(renderSoon);
    // The switches in the toolbar popup.
    chrome.storage.onChanged.addListener((changes) => {
      for (const [name, choose] of Object.entries({
        home: setHome,
        mode: setMode,
        watch: setWatch,
        search: setSearch,
        page: setPage,
        shops: (shops) => set({ shops }),
        comments: (comments) => set({ comments, commentsFor: null }),
      })) {
        const value = changes[`subs.${name}`]?.newValue;
        if (value && value !== ui[name]) choose(value);
      }
    });
  }

  async function show() {
    if (isOurs()) await (started ??= start());
    // Checked again because you may have moved on while saved data was loading.
    if (!isOurs()) {
      root?.remove();
      return;
    }
    if (onWatch()) return showWatch();
    if (onChannel()) return showChannel();
    const pageManager = document.querySelector("ytd-page-manager#page-manager");
    if (!pageManager) return;

    ui.group = location.hash.slice(1) || null;
    if (ui.group === TIDY) ui.shown = Math.max(ui.shown, TIDY_PAGE);
    ui.dismissed = null;
    if (root.parentElement !== pageManager) pageManager.prepend(root);
    if (pendingGroup !== undefined && !onHome()) {
      const id = pendingGroup;
      pendingGroup = undefined;
      openGroup(id);
    }
    if (onSearch()) return showSearch();
    render();
    loadGroup();
    const refreshed = Data.refresh();
    refreshed.then(loadGroup);
    if (onHome() && ui.home === "today") Data.loadHome();
  }

  async function showSearch() {
    root.classList.remove("is-changing");
    const [query, time] = searched();
    // Changing the filter keeps the group you were looking in.
    const last = state.search;
    if (!location.hash && last && last.query === query && last.time !== time) ui.group = last.group;
    if (last?.query !== query || last.time !== time) Object.assign(ui, { allMine: false, shown: PAGE_SIZE });
    render();
    if (!state.channels.length) await Data.refresh();
    if (onSearch() && ui.search === "groups" && query) await Data.loadSearch(query, time, ui.group);
  }

  async function showChannel() {
    const { href } = location;
    if (!state.channels.length) await Data.refresh();
    if (location.href !== href) return;
    if (onFront()) {
      let place;
      for (let attempt = 0; attempt < 40 && !place; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
        if (location.href !== href) return;
        // Not inside its #primary, which YouTube empties when you go to another channel.
        place = document.querySelector('ytd-browse[page-subtype="channels"][role="main"] ytd-two-column-browse-results-renderer');
      }
      if (!place) return hideTheirPage();
      if (root.parentElement !== place) place.prepend(root);
    } else root.remove();
    placeOwner(href);
    render();
    if (ui.page !== "best" || !state.channels.length) return;
    const { topic = null, query = "" } = readPageAddress();
    pageSearch.querySelector("input").value = query;
    set({ pageTopic: topic, shown: PAGE_SIZE });
    await Data.loadPage();
    // Read again, as you may have searched while it was loading.
    if (onChannel()) await Data.searchPage(readPageAddress().query || "");
  }

  const playingId = () => new URLSearchParams(location.search).get("v");

  // YouTube can add its Subscribe button well after the rest of the page.
  async function placeOwner(href) {
    for (let attempt = 0; attempt < 60 && location.href === href; attempt++) {
      const actions = onChannel() && document.querySelector('ytd-browse[page-subtype="channels"][role="main"] yt-flexible-actions-view-model');
      if (actions) {
        if (owner.parentElement !== actions) actions.append(owner);
        return;
      }
      const subscribe = onWatch() && document.querySelector("ytd-watch-metadata #owner #subscribe-button");
      if (subscribe) {
        if (subscribe.nextElementSibling !== owner) subscribe.after(owner);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  async function showWatch() {
    const { href } = location;
    let sidebar;
    // YouTube builds the watch page a moment after opening it.
    for (let attempt = 0; attempt < 40 && !sidebar; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
      if (location.href !== href) return;
      sidebar = document.querySelector("ytd-watch-flexy #related");
    }
    if (!sidebar) return;
    if (root.parentElement !== sidebar) sidebar.prepend(root);
    const comments = document.querySelector("ytd-watch-flexy #below ytd-comments#comments");
    if (comments && below.nextElementSibling !== comments) comments.before(below);
    placeOwner(href);
    if (state.watch?.id !== playingId()) ui.watchTab = "similar";
    render();
    if (ui.watch === "groups") Data.loadWatch(playingId());
    // Resumed near its end, a video can finish before we get here.
    const video = document.querySelector("#movie_player video");
    if (video?.ended && !ending) videoEnded({ target: video });
  }

  // "seeking" too, as a paused or loading video has moved but isn't yet playing.
  for (const type of ["timeupdate", "seeking"]) {
    document.addEventListener(type, ({ target }) => {
      const player = target.closest?.("#movie_player");
      if (!player) return;
      if (waiting && !player.matches(".ad-showing")) {
        const { start, id } = waiting;
        waiting = null;
        if (id === state.watch?.id) playFrom(start);
      }
      markPlaying();
    }, true);
  }

  // YouTube doesn't say when you subscribe, but the request it makes can be seen.
  new PerformanceObserver((list) => {
    for (const { name, responseStatus } of list.getEntries()) {
      const [, action] = name.match(/\/youtubei\/v1\/subscription\/(subscribe|unsubscribe)\b/) || [];
      if (!action || responseStatus !== 200) continue;
      if (onWatch() && state.watch) Data.followPlaying(action === "subscribe");
      // YouTube's version of the page has buttons for other channels too.
      else if (onChannel() && ui.page === "best" && state.page?.channel) Data.follow(state.page.channel, action === "subscribe");
    }
  }).observe({ type: "resource" });

  // The toolbar popup opens a group by changing the end of the address.
  window.addEventListener("hashchange", () => {
    if (location.pathname !== PATH || !root || (location.hash.slice(1) || null) === ui.group) return;
    openGroup(location.hash.slice(1) || null);
  });

  window.addEventListener("resize", () => document.querySelectorAll(".ytsubs-rail").forEach(showArrows));

  // These don't bubble, but can be caught on the way down.
  document.addEventListener("ended", videoEnded, true);
  // Replaying or skipping back.
  for (const type of ["playing", "seeking"]) {
    document.addEventListener(type, ({ target }) => target.closest?.("#movie_player") && closeEnding(), true);
  }
  // A channel's trailer starts by itself, and would be heard from a hidden page.
  document.addEventListener(
    "play",
    ({ target }) => document.documentElement.hasAttribute("ytsubs-channel") && target.closest?.('ytd-browse[page-subtype="channels"]') && target.pause(),
    true
  );
  window.addEventListener("yt-navigate-start", closeEnding);
  // Comes just before a channel's other tab, or another channel, is drawn.
  window.addEventListener("yt-page-data-updated", () => {
    if (!root || !onChannel()) return;
    const { page } = state;
    if (page && !location.pathname.toLowerCase().includes(page.channel?.url.toLowerCase())) state.page = null;
    hideTheirPage();
  });
  window.addEventListener("yt-navigate-finish", show);
  show();
})();
