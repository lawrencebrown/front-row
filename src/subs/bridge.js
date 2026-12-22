// Runs in YouTube's own JavaScript context, because the sidebar's data and the
// in-page router are not visible to an ordinary content script.
(() => {
  function channelsFromGuide() {
    const data = document.querySelector("ytd-guide-renderer")?.data;
    const collect = (node, found) => {
      if (!node || typeof node !== "object") return found;
      const entry = node.guideEntryRenderer;
      const id = entry?.navigationEndpoint?.browseEndpoint?.browseId;
      if (id?.startsWith("UC")) {
        const title = entry.formattedTitle;
        found.set(id, {
          id,
          title: (title?.simpleText || title?.runs?.map((run) => run.text).join("") || "").trim(),
          url: entry.navigationEndpoint.browseEndpoint.canonicalBaseUrl || `/channel/${id}`,
          avatar: entry.thumbnail?.thumbnails?.[0]?.url || "",
        });
      }
      for (const key in node) collect(node[key], found);
      return found;
    };

    // Other sections link YouTube's own Music, Live and Gaming channels, so take
    // only the section whose heading leads to the subscriptions page.
    const section = (data?.items || [])
      .flatMap((item) => item.guideSectionRenderer?.items || [])
      .map((item) => item.guideCollapsibleSectionEntryRenderer)
      .find(
        (item) =>
          item?.headerEntry?.guideEntryRenderer?.navigationEndpoint?.browseEndpoint?.browseId === "FEsubscriptions"
      );
    return [...collect(section?.sectionItems, new Map()).values()];
  }

  window.addEventListener("yt-subs-request-channels", () => {
    const { hl, gl, clientName, clientVersion } = window.ytcfg?.get("INNERTUBE_CONTEXT")?.client || {};
    const detail = { channels: channelsFromGuide(), client: { hl, gl, clientName, clientVersion } };
    window.dispatchEvent(new CustomEvent("yt-subs-channels", { detail: JSON.stringify(detail) }));
  });

  // What's playing, which the page's address doesn't fully say.
  window.addEventListener("yt-subs-request-playing", () => {
    const { playerData, data } = document.querySelector("ytd-watch-flexy") || {};
    const { videoDetails, captions } = playerData || {};
    const { videoId, channelId, title, author, keywords } = videoDetails || {};
    const captioned = Boolean(captions?.playerCaptionsTracklistRenderer?.captionTracks?.length);
    // The row under the video can still be about the last one, so its channel is checked.
    const owner = data?.contents?.twoColumnWatchNextResults?.results?.results?.contents?.find((item) => item.videoSecondaryInfoRenderer)
      ?.videoSecondaryInfoRenderer.owner?.videoOwnerRenderer;
    const page = owner?.navigationEndpoint?.browseEndpoint;
    const about = page?.browseId === channelId ? { url: page?.canonicalBaseUrl, avatar: owner?.thumbnail?.thumbnails?.at(-1)?.url } : {};
    const detail = { videoId, channelId, title, author, keywords, captioned, ...about };
    window.dispatchEvent(new CustomEvent("yt-subs-playing", { detail: JSON.stringify(detail) }));
  });

  // The playing video's chapters, once the page's own details are about that video.
  window.addEventListener("yt-subs-request-chapters", () => {
    const { data } = document.querySelector("ytd-watch-flexy") || {};
    const chapters = new Map();
    const collect = (node) => {
      if (!node || typeof node !== "object") return;
      const item = node.macroMarkersListItemRenderer;
      const start = item?.onTap?.watchEndpoint?.startTimeSeconds;
      if (start !== undefined && !chapters.has(start)) {
        const title = item.title?.simpleText || item.title?.runs?.map((run) => run.text).join("") || "";
        chapters.set(start, { start, title, time: item.timeDescription?.simpleText || "", image: item.thumbnail?.thumbnails?.at(-1)?.url || "" });
      }
      for (const key in node) collect(node[key]);
    };
    collect(data?.engagementPanels);
    const detail = { videoId: data?.currentVideoEndpoint?.watchEndpoint?.videoId, chapters: [...chapters.values()].sort((a, b) => a.start - b.start) };
    window.dispatchEvent(new CustomEvent("yt-subs-chapters", { detail: JSON.stringify(detail) }));
  });

  // The results YouTube has loaded for the search on screen.
  window.addEventListener("yt-subs-request-search", () => {
    const { hl, gl, clientName, clientVersion } = window.ytcfg?.get("INNERTUBE_CONTEXT")?.client || {};
    const contents = document.querySelector("ytd-search")?.data?.contents;
    window.dispatchEvent(new CustomEvent("yt-subs-search", { detail: JSON.stringify({ contents, client: { hl, gl, clientName, clientVersion } }) }));
  });

  // The channel whose page is open, whichever of its tabs that is.
  window.addEventListener("yt-subs-request-channel", () => {
    const { hl, gl, clientName, clientVersion } = window.ytcfg?.get("INNERTUBE_CONTEXT")?.client || {};
    const about = document.querySelector('ytd-browse[page-subtype="channels"][role="main"]')?.data?.metadata?.channelMetadataRenderer;
    const channel = about?.externalId && {
      id: about.externalId,
      title: about.title || "",
      url: about.vanityChannelUrl ? new URL(about.vanityChannelUrl).pathname : `/channel/${about.externalId}`,
      handle: about.vanityChannelUrl ? decodeURIComponent(new URL(about.vanityChannelUrl).pathname) : "",
      avatar: (about.avatar?.thumbnails?.[0]?.url || "").replace(/=s\d+/, "=s176"),
    };
    window.dispatchEvent(new CustomEvent("yt-subs-channel", { detail: JSON.stringify({ channel, client: { hl, gl, clientName, clientVersion } }) }));
  });

  // Opens pages without a full page load, so the miniplayer and Back keep working.
  const navigate = (webCommandMetadata, target) =>
    document.querySelector("ytd-app")?.dispatchEvent(
      new CustomEvent("yt-navigate", { detail: { endpoint: { commandMetadata: { webCommandMetadata }, ...target } } })
    );

  window.addEventListener("yt-subs-open-video", (event) => {
    const { videoId, start } = JSON.parse(event.detail);
    navigate(
      { url: `/watch?v=${videoId}${start ? `&t=${start}s` : ""}`, webPageType: "WEB_PAGE_TYPE_WATCH", rootVe: 3832 },
      { watchEndpoint: { videoId, ...(start && { startTimeSeconds: start }) } }
    );
  });

  window.addEventListener("yt-subs-open-search", (event) => {
    const { url, query, params } = JSON.parse(event.detail);
    navigate({ url, webPageType: "WEB_PAGE_TYPE_SEARCH", rootVe: 4724 }, { searchEndpoint: { query, ...(params && { params }) } });
  });

  window.addEventListener("yt-subs-open-subscriptions", () =>
    navigate(
      { url: "/feed/subscriptions", webPageType: "WEB_PAGE_TYPE_SUBSCRIPTIONS", rootVe: 96368 },
      { browseEndpoint: { browseId: "FEsubscriptions" } }
    )
  );
})();
