// What's new in your groups, from what the extension last read. Nothing is fetched here
// except thumbnails.
(async () => {
  const Data = globalThis.YTSubsData;
  const SUBSCRIPTIONS = "https://www.youtube.com/feed/subscriptions";
  const DAY = 86400e3;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  }

  // Reuses the YouTube tab you're on, unless something is playing there.
  document.addEventListener("click", async (event) => {
    const link = event.target.closest("a[href]");
    if (!link) return;
    event.preventDefault();
    const url = link.href;
    const newTab = event.metaKey || event.ctrlKey;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const here = tab?.url ? new URL(tab.url) : null;
    if (!newTab && here?.hostname === "www.youtube.com" && here.pathname !== "/watch") await chrome.tabs.update(tab.id, { url });
    else await chrome.tabs.create({ url, active: !newTab });
    if (!newTab) window.close();
  });

  const main = document.querySelector("main");
  await Data.restore();
  const groups = Data.groups().map((group) => {
    const videos = group.videos.filter((video) => !video.short);
    return { ...group, newest: videos[0], fresh: videos.filter((video) => video.published > Date.now() - DAY) };
  });

  const row = ({ id, name, newest, fresh }) => {
    const who = [...new Set(fresh.map(({ channel }) => channel.title))].join(", ");
    return el(
      "a",
      { href: `${SUBSCRIPTIONS}#${id}`, className: fresh.length ? "group is-new" : "group" },
      newest ? el("img", { src: `https://i.ytimg.com/vi/${newest.id}/mqdefault.jpg`, alt: "" }) : el("i"),
      el("strong", {}, name),
      el("span", {}, who || "Nothing new today"),
      fresh.length > 0 && el("b", { title: `${fresh.length} new today` }, String(fresh.length))
    );
  };

  if (groups.length) {
    const total = groups.reduce((sum, { fresh }) => sum + fresh.length, 0);
    const read = Math.max(0, ...Object.values(Data.state.videos).map(({ at }) => at));
    const hours = Math.floor((Date.now() - read) / 3600e3);
    const parts = [
      el("h1", {}, total ? `${total} new video${total === 1 ? "" : "s"} today` : "Nothing new today"),
      hours >= 6 && el("p", {}, "Open YouTube to check for more recent videos."),
      ...groups.sort((a, b) => (b.fresh.length > 0) - (a.fresh.length > 0)).map(row),
    ];
    main.append(...parts.filter(Boolean));
  } else {
    main.append(
      el("h1", {}, "Your subscriptions, sorted into groups"),
      el("p", {}, "Sign in to YouTube and open your subscriptions. Your channels are sorted the first time, which takes a few seconds.")
    );
  }

  // Open YouTube tabs follow these straight away.
  const settings = [
    ["home", "today", "youtube", "Short Home page for today"],
    ["mode", "groups", "timeline", "Subscriptions in groups"],
    ["search", "groups", "youtube", "My channels first in search"],
    ["watch", "groups", "youtube", "My groups on video pages"],
    ["page", "best", "youtube", "Best videos first on channel pages"],
    ["shops", "hide", "show", "Hide shops on video pages"],
    ["comments", "closed", "open", "Keep comments closed until I ask"],
  ];
  const saved = await chrome.storage.local.get(settings.map(([name]) => `subs.${name}`));
  document.querySelector("form").append(
    ...settings.map(([name, on, off, label]) => {
      const box = el("input", { type: "checkbox", name, checked: (saved[`subs.${name}`] || on) === on });
      box.addEventListener("change", () => chrome.storage.local.set({ [`subs.${name}`]: box.checked ? on : off }));
      return el("label", {}, el("span", {}, label), box);
    })
  );
  // In a tab of its own, as choosing a file can close this popup.
  document.querySelector("#backup").addEventListener("click", async () => {
    await chrome.tabs.create({ url: chrome.runtime.getURL("backup.html") });
    window.close();
  });
  document.body.dataset.ready = "true";
})();
