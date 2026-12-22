// Hides the YouTube pages we replace before they first appear, so the usual feed
// doesn't flash up. view.js takes over once the page has loaded.
chrome.storage.local.get(["subs.home", "subs.mode", "subs.watch", "subs.search", "subs.page", "subs.channels"]).then((saved) => {
  if (!saved["subs.channels"]?.length) return;
  const html = document.documentElement;
  html.toggleAttribute("ytsubs-home", saved["subs.home"] !== "youtube");
  html.toggleAttribute("ytsubs-groups", saved["subs.mode"] !== "timeline");
  html.toggleAttribute("ytsubs-watch", saved["subs.watch"] !== "youtube");
  html.toggleAttribute("ytsubs-search", saved["subs.search"] !== "youtube");
  const onChannel = /^\/(@[^/]+|(channel|c|user)\/[^/]+)(\/featured)?\/?$/.test(location.pathname);
  html.toggleAttribute("ytsubs-channel", onChannel && saved["subs.page"] !== "youtube");
  // If ours never turned up, YouTube's page is better than an empty one.
  setTimeout(() => {
    if ((onChannel || ["/", "/feed/subscriptions", "/watch", "/results"].includes(location.pathname)) && !document.querySelector("#ytsubs")) {
      html.removeAttribute("ytsubs-home");
      html.removeAttribute("ytsubs-groups");
      html.removeAttribute("ytsubs-watch");
      html.removeAttribute("ytsubs-search");
      html.removeAttribute("ytsubs-channel");
    }
  }, 10_000);
});
