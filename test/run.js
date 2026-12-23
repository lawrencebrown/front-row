// Runs the extension on the real YouTube site, signed out. The sidebar's channel
// list is filled from a fixture; feeds and channel pages are fetched for real.
//   npm test             8 sample channels
//   npm run test:words   the same, without a my-groups.json
//   npm run test:full    every channel in test/fixtures/local/channels.json, and your my-groups.json
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { launch, ROOT } from "./launch.js";

const full = process.argv.includes("--full");
const wordsOnly = process.argv.includes("--words-only");
// --only=search runs the first check, which loads everything, and those with "search" in their name.
const only = process.argv.find((option) => option.startsWith("--only="))?.slice(7);
let first = true;
const groupsFile = wordsOnly ? null : path.join(ROOT, full ? "my-groups.json" : "test/fixtures/my-groups.sample.json");
const sorted = groupsFile ? JSON.parse(fs.readFileSync(groupsFile, "utf8")).groups : [];
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures", file), "utf8"));
const channels = read(full ? "local/channels.json" : "channels.sample.json");
const output = path.join(ROOT, "test/output", full ? "full" : wordsOnly ? "words" : "sample");
fs.mkdirSync(output, { recursive: true });

const context = await launch({ groupsFile });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://www.youtube.com" });
const page = context.pages()[0];
page.setDefaultTimeout(8000);
page.setDefaultNavigationTimeout(20_000);
const errors = [];
page.on("console", (message) => /\[YouTube subscriptions\]|ytsubs/i.test(message.text()) && errors.push(message.text()));
page.on("pageerror", (error) => /chrome-extension|ytsubs|yt-subs/.test(error.stack || "") && errors.push(error.stack));

// The extension's own request for the timeline gets one known video with a length and progress.
const food = channels.find((channel) => channel.title === "Adam Ragusea");
const timed = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${food.id}`)
  .then((response) => response.text())
  .then((xml) => xml.match(/watch\?v=([\w-]{11})/)[1]);
const timeline = {
  contents: [
    {
      lockupViewModel: {
        contentId: timed,
        contentImage: {
          thumbnailBadgeViewModel: { text: "12:34" },
          thumbnailOverlayProgressBarViewModel: { startPercent: 37 },
        },
        metadata: { browseEndpoint: { browseId: food.id } },
      },
    },
  ],
};
await context.route("**/feed/subscriptions", (route) =>
  route.request().resourceType() === "fetch"
    ? route.fulfill({ contentType: "text/html", body: `<script>var ytInitialData = ${JSON.stringify(timeline)};</script>` })
    : route.fallback()
);

// History, signed out, is empty: two part-watched videos and a finished one.
// One was also watched on an earlier day, so YouTube lists it twice.
const watchedVideo = (contentId, title, startPercent, startTimeSeconds) => ({
  lockupViewModel: {
    contentId,
    contentImage: { thumbnailBadgeViewModel: { text: "10:00" }, thumbnailOverlayProgressBarViewModel: { startPercent } },
    metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { metadataParts: [{ text: { content: "Some Channel" } }, { text: { content: "and Guest" } }, { text: { content: "252k" } }], browseEndpoint: { browseId: "UC0000000000000000000000" } } } },
    rendererContext: { watchEndpoint: { videoId: contentId, startTimeSeconds } },
  },
});
const watchHistory = { contents: [watchedVideo("dQw4w9WgXcQ", "Half watched", 50, 106), watchedVideo("jNQXAC9IVRw", "Finished", 100), watchedVideo("9bZkp7q19f0", "Just started", 8, 20), watchedVideo("dQw4w9WgXcQ", "Half watched", 20, 40)] };
await context.route("**/feed/history", (route) =>
  route.fulfill({ contentType: "text/html", body: `<script>var ytInitialData = ${JSON.stringify(watchHistory)};</script>` })
);

// Watch Later, in the older format YouTube still uses for playlists. One is finished, one is
// already under "Carry on watching", one was deleted.
const savedVideo = (videoId, title, percentDurationWatched, isPlayable = true) => ({
  playlistVideoRenderer: {
    videoId,
    title: { runs: [{ text: title }] },
    shortBylineText: { runs: [{ text: "Some Channel", navigationEndpoint: { browseEndpoint: { browseId: "UC0000000000000000000000" } } }] },
    lengthText: { simpleText: "3:21" },
    videoInfo: { runs: [{ text: "5M views" }, { text: " • " }, { text: "2 years ago" }] },
    thumbnailOverlays: percentDurationWatched ? [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched } }] : [],
    isPlayable,
  },
});
const later = { contents: [savedVideo("kJQP7kiw5Fk", "Saved for later"), savedVideo("jNQXAC9IVRw", "Saved and finished", 100), savedVideo("dQw4w9WgXcQ", "Half watched", 50), savedVideo("aaaaaaaaaaa", "Deleted", 0, false)] };
await context.route("**/playlist?list=WL", (route) =>
  route.fulfill({ contentType: "text/html", body: `<script>var ytInitialData = ${JSON.stringify(later)};</script>` })
);

// This run also covers YouTube dropping the undocumented "most watched" lists.
if (wordsOnly) {
  await context.route("**/feeds/videos.xml?playlist_id=*", (route) => route.fulfill({ status: 500 }));
  await context.route("**/youtubei/v1/browse*", (route) =>
    route.request().postData()?.includes("VLUULP") ? route.fulfill({ status: 500 }) : route.fallback()
  );
}

// Related videos fail at first in that run, to see that trying again works.
let relatedBroken = wordsOnly;
await context.route("**/youtubei/v1/next*", (route) => (relatedBroken ? route.fulfill({ status: 500 }) : route.continue()));

// Searches for small channels are refused in that run, slowly, as YouTube does when a
// network has sent many.
let refused = 0;
if (wordsOnly) {
  await context.route("**/youtubei/v1/search*", async (route) => {
    if (!route.request().postData()?.includes('"hl":"en"') || !/EgIQAQ==|EgQIBRAB/.test(route.request().postData())) return route.fallback();
    refused++;
    await new Promise((resolve) => setTimeout(resolve, 8000));
    await route.fulfill({ status: 403, body: "" }).catch(() => {}); // It may have been given up on.
  });
}

// Suggestions are otherwise also found in the background, which would upset the checks that
// time them or count requests. One check turns it on.
const aheadToday = async (count) => {
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  await worker.evaluate((count) => chrome.storage.local.set({ "subs.ahead": { date: new Date().toDateString(), count, at: 0 }, "subs.searchesPaused": 0 }), count);
};
await aheadToday(99);

const entry = ({ id, title }) => ({
  guideEntryRenderer: {
    navigationEndpoint: { browseEndpoint: { browseId: id, canonicalBaseUrl: `/channel/${id}` } },
    formattedTitle: { simpleText: title },
    thumbnail: { thumbnails: [{ url: "" }] },
  },
});
async function open(path = "/feed/subscriptions") {
  await page.goto(`https://www.youtube.com${path}`, { waitUntil: "domcontentloaded" });
  // Wait for YouTube to fill in the signed-out sidebar first, or it would overwrite ours.
  await page.waitForFunction(() => document.querySelector("ytd-guide-renderer")?.data?.items);
  await page.evaluate((items) => {
    document.querySelector("ytd-guide-renderer").data = { items };
  }, [
    { guideSectionRenderer: { items: [
      {
        guideCollapsibleSectionEntryRenderer: {
          headerEntry: { guideEntryRenderer: { navigationEndpoint: { browseEndpoint: { browseId: "FEsubscriptions" } } } },
          sectionItems: channels.map(entry),
        },
      },
      { guideCollapsibleSectionEntryRenderer: { sectionItems: [entry({ id: "UC-9-kyTW8ZkZNDHQJ6FgpwQ", title: "YouTube Music" })] } },
    ] } },
  ]);
}
const settled = () =>
  page.waitForFunction(
    () => document.querySelector(".ytsubs-row, .ytsubs-hero.is-group") && !/\d+ of \d+/.test(document.querySelector(".ytsubs-status").textContent),
    null,
    { timeout: 110_000 }
  );
const shot = (name) => page.screenshot({ path: path.join(output, `${name}.png`) });
const row = (id) => page.locator(`.ytsubs-row[data-group="${id}"]`);

let failed = 0;
async function check(name, run, { required = false } = {}) {
  if (only && !first && !name.includes(only)) return;
  first = false;
  const start = Date.now();
  try {
    await run();
    console.log(`ok    ${name} (${Date.now() - start} ms)`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(error.message).split("\n").slice(0, 40).join("\n      ")}`);
    await shot(`fail-${failed}`).catch(() => {}); // a frozen page shouldn't end the run
    if (required) {
      console.log("Stopped: the other checks depend on this one.", errors);
      await context.close();
      process.exit(1);
    }
  }
}

await check("sorts channels into groups", async () => {
  await open();
  await settled();
  await shot("overview");
  for (const id of ["food", "cars", "ai", "music"]) assert.ok(await row(id).count(), `no ${id} group`);
  assert.equal(await page.locator("ytd-browse[page-subtype=subscriptions]:visible").count(), 0, "timeline still visible");
  assert.equal(await page.locator("#ytsubs").getByText("YouTube Music", { exact: true }).count(), 0);
  assert.equal(await page.locator(".ytsubs-status").textContent(), "");
}, { required: true });

await check(sorted.length ? "follows my-groups.json" : "works without my-groups.json", async () => {
  const shown = await page.locator(".ytsubs-row").evaluateAll((rows) =>
    rows.map((row) => [row.dataset.group, parseInt(row.querySelector("header span").textContent, 10)]));
  for (const { id, channels: members } of sorted) {
    const expected = channels.filter((channel) => channel.id in members).length;
    if (expected) assert.equal(new Map(shown).get(id), expected, `wrong number of channels in ${id}`);
  }
  assert.equal(shown.reduce((total, [, count]) => total + count, 0), channels.length, "some channels are missing");
});

await check("each row is a single line of loaded thumbnails", async () => {
  const tops = await row("food").locator(".ytsubs-card").evaluateAll((cards) =>
    cards.filter((card) => card.getBoundingClientRect().height > 0).map((card) => card.getBoundingClientRect().top));
  assert.equal(new Set(tops).size, 1);
  await page.waitForFunction(() => document.querySelector(".ytsubs-thumb img")?.naturalWidth > 0);
});

await check(wordsOnly ? "explains when the best videos can't be loaded" : "opens a group on its best videos of any age", async () => {
  await page.locator(".ytsubs-chips button", { hasText: "Food" }).click();
  if (wordsOnly) {
    await page.getByText("Couldn't find any standout videos here. Try Latest instead.").waitFor();
    return;
  }
  const cards = page.locator(".ytsubs-card");
  await cards.first().waitFor();
  await shot("best");
  const count = await page.locator(".ytsubs-channels button").count();
  const bylines = await page.locator(".ytsubs-byline").allTextContents();
  const turns = new Set(bylines).size;
  assert.ok(turns > count / 2, `only ${turns} of ${count} channels have a video`);
  assert.equal(new Set(bylines.slice(0, turns)).size, turns, "a channel got a second turn early");
  assert.ok((await page.locator(".ytsubs-card p").allTextContents()).some((text) => /year/.test(text)), "nothing older than a year");

  // One channel's list should match YouTube's own ranking of its most-watched videos.
  await page.locator(".ytsubs-channels button", { hasText: food.title }).click();
  const hrefs = () => page.locator(".ytsubs-card h3 a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const shownBest = await hrefs();
  const popular = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=UULP${food.id.slice(2)}`)
    .then((response) => response.text())
    .then((xml) => [...xml.matchAll(/<yt:videoId>(.*?)</g)].map((match) => `/watch?v=${match[1]}`));
  assert.deepEqual([...shownBest].sort(), [...popular].sort());

  // Opening a video moves it to the end.
  await page.locator(".ytsubs-card h3 a").first().click();
  await page.waitForURL(/\/watch\?v=/);
  await page.goBack();
  await page.waitForFunction((href) => {
    const links = [...document.querySelectorAll(".ytsubs-card h3 a")];
    return links.length && links.at(-1).getAttribute("href") === href;
  }, shownBest[0]);
});

await check("shows length and watch progress from the timeline", async () => {
  await page.locator(".ytsubs-chips button", { hasText: "Food" }).click();
  await page.getByRole("button", { name: "Latest" }).click();
  const card = page.locator(".ytsubs-card", { has: page.locator(`a[href="/watch?v=${timed}"]`) });
  assert.equal(await card.locator(".ytsubs-length").textContent(), "12:34");
  assert.match(await card.locator(".ytsubs-watched").getAttribute("style"), /37%/);
});

await check("filters a group by channel", async () => {
  await shot("group");
  assert.match(page.url(), /#food$/);
  await page.locator(".ytsubs-channels button", { hasText: food.title }).click();
  const names = await page.locator(".ytsubs-byline").allTextContents();
  assert.deepEqual([...new Set(names)], ["Adam Ragusea"]);
});

await check("moves a channel to a new group, and remembers it", async () => {
  await page.getByRole("button", { name: "Edit channels" }).click();
  await page.getByLabel("Group for Adam Ragusea").selectOption("new-group");
  await page.getByLabel("Name of the new group").fill("Test kitchen");
  await shot("dialog");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('select[aria-label="Group for Adam Ragusea"]')?.selectedOptions[0].text === "Test kitchen");
  await page.getByRole("button", { name: "Done" }).click();
  await open();
  await settled();
  await page.locator(".ytsubs-chips button", { hasText: "Test kitchen" }).click();
  assert.equal(await page.locator(".ytsubs-channels button").count(), 1);
});

await check(wordsOnly ? "matches topics without the full video lists" : "finds topics and shows older videos about them", async () => {
  await page.locator(".ytsubs-chips button", { hasText: "Food" }).click();
  await page.locator(".ytsubs-topics").getByText("Finding topics…").waitFor({ state: "detached" });
  const topics = page.locator(".ytsubs-topics button[aria-pressed]");
  const titles = () => page.locator(".ytsubs-card h3").allTextContents();
  await page.getByRole("button", { name: "Best of" }).click();
  // The sample's Food group is down to one channel by now, too few to have topics in common.
  if (full) {
    assert.ok((await topics.count()) > 3, "too few automatic topics");
    await topics.nth(1).click();
    const word = (await topics.nth(1).textContent()).toLowerCase().replace(/s$/, "");
    const found = await titles();
    await shot("topic");
    assert.ok(found.length >= 5, `only ${found.length} videos about ${word}`);
    assert.ok(found.every((title) => title.toLowerCase().replace(/[-’]/g, " ").includes(word.split(" ")[0])), `off-topic: ${found.join(" | ")}`);
    assert.ok(await page.locator(".ytsubs-card .ytsubs-length").count(), "no lengths on older videos");
  }

  await page.locator(".ytsubs-line > .ytsubs-link").click();
  await page.getByRole("button", { name: "Copy prompt" }).click();
  await page.getByText("Copied.").waitFor();
  fs.writeFileSync(path.join(output, "topics-prompt.txt"), await page.evaluate(() => navigator.clipboard.readText()));
  const colours = await page.getByRole("button", { name: "Copy prompt" }).evaluate((node) => {
    const { color, backgroundColor } = getComputedStyle(node);
    return [color, backgroundColor].map((value) => value.match(/\d+/g).slice(0, 3).reduce((sum, part) => sum + Number(part), 0));
  });
  assert.ok(Math.abs(colours[0] - colours[1]) > 400, "the button under the pointer is hard to read");
  const input = page.getByLabel("The assistant's final answer");
  await input.fill("nothing useful");
  assert.ok(await page.getByRole("button", { name: "Use these topics" }).isDisabled());
  await input.fill("Here you go: enjoy!\n```\n- **Eggs & toast**: egg, toast, breakfast, ramen, recipe, cook\nNonsense: qwxzv\n```\nNote: done");
  const preview = await page.locator(".ytsubs-preview").textContent();
  assert.match(preview, /2 topics: Eggs & toast \(\d+ videos?\), Nonsense \(0 videos\)/);
  assert.match(preview, /No videos found for Nonsense/);
  await shot("topics-dialog");
  await page.getByRole("button", { name: "Use these topics" }).click();
  await page.locator(".ytsubs-dialog").waitFor({ state: "detached" });
  await topics.filter({ hasText: "Eggs & toast" }).click();
  const best = await titles();
  assert.ok(best.length && best.every((title) => /egg|toast|breakfast|ramen|recipe|cook/i.test(title)), best.join(" | "));
  await page.getByRole("button", { name: "Latest" }).click();
  assert.ok((await titles()).length);

  await open();
  await settled();
  await page.locator(".ytsubs-chips button", { hasText: "Food" }).click();
  assert.equal(await topics.filter({ hasText: "Eggs & toast" }).count(), 1, "topics were forgotten");
  await page.locator(".ytsubs-line > .ytsubs-link").click();
  await page.getByRole("button", { name: "Go back to automatic topics" }).click();
  await page.locator(".ytsubs-dialog").waitFor({ state: "detached" });
  assert.equal(await topics.filter({ hasText: "Eggs & toast" }).count(), 0);
});

await check("doesn't mistake a stray word or a slogan for a shared subject", async () => {
  await import("../src/subs/topics.js");
  const ai = Array.from({ length: 10 }, (_, index) => ({
    title: `Channel ${index}`,
    videos: ["Claude Code agents explained", "Prompt the model with context", "ChatGPT versus Gemini", "Coding agents and evals", index < 2 ? "AI wrote this song about Justin" : "Agentic workflow", index < 4 ? "Deep dive on the model" : "OpenAI agents"],
  }));
  const elsewhere = Array.from({ length: 60 }, (_, index) => ({ title: `Other ${index}`, videos: ["Sourdough bread", "Porsche engine rebuild", index < 3 ? "Song of the summer" : "Marathon training"] }));
  const likeness = globalThis.YTSubsTopics.likeness({ channels: ai, elsewhere });
  const real = likeness(["Claude agents course", "ChatGPT and Gemini compared", "Context for coding models", "OpenAI evals"]);
  const songs = likeness(["Top Christmas Songs Justin Bieber", "Christmas Song Playlist", "Christmas Love Song", "Old Christmas Songs"]);
  const slogan = likeness(["Deep Work Music: Flow", "Deep Work Music: Quiet", "Deep Work Music: Winter", "Deep Work Music: Clarity"]);
  assert.ok(real > 0.6 && songs < real * 0.5 && slogan < real * 0.5, `real ${real}, songs ${songs}, slogan ${slogan}`);
});

await check("shows new videos in a large banner you can flip through", async () => {
  await page.locator(".ytsubs-chips button", { hasText: "All" }).click();
  const banner = page.locator(".ytsubs-hero");
  const title = () => banner.locator(".ytsubs-hero-title").textContent();
  const others = banner.locator(".ytsubs-hero-others button");
  const count = await others.count();
  assert.ok(count >= 2 && count <= 5, `${count} featured videos`);
  assert.equal(await others.first().getAttribute("aria-pressed"), "true");
  const labels = new Set();
  for (let index = 0; index < count; index++) {
    await others.nth(index).click();
    labels.add(await banner.locator(".ytsubs-hero-label").textContent());
    assert.equal(await title(), await others.nth(index).getAttribute("aria-label"));
    const inside = await banner.evaluate((node) => {
      const text = node.querySelector(".ytsubs-hero-text");
      return text.offsetHeight <= node.offsetHeight && node.scrollWidth >= node.clientWidth;
    });
    assert.ok(inside, "text doesn't fit the banner");
  }
  assert.equal(labels.size, count, "two featured videos from one group");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-pressed")), "true", "keyboard focus lost");
  // New data redraws the page while someone is using the keyboard.
  const chip = page.locator(".ytsubs-chips button", { hasText: "Food" }).first();
  await chip.focus();
  await chip.evaluate((node) => (node.dataset.old = "yes"));
  await context.serviceWorkers()[0].evaluate(() => chrome.storage.local.set({ "subs.restored": Date.now() }));
  await page.waitForFunction(() => !document.querySelector("[data-old]"), null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Food", "keyboard focus lost when new data arrived");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "page scrolls sideways");
  await shot("banner");
});

await check("suggests similar channels of different sizes, and hides ones you dismiss", async () => {
  await page.locator(".ytsubs-chips button", { hasText: "Food" }).click();
  let asked = Date.now();
  const seconds = () => ((Date.now() - asked) / 1000).toFixed(1);
  await page.getByRole("button", { name: "Why not try?" }).click();
  if (wordsOnly) {
    await page.getByText("Couldn't load similar channels.").waitFor({ timeout: 30_000 });
    relatedBroken = false;
    asked = Date.now();
    await page.getByRole("button", { name: "Try again" }).click();
    // Two channels, no most-watched lists and no searches: a draw can come up nearly empty.
    const more = page.getByRole("button", { name: "Look for more" });
    for (let turn = 0; turn < 4; turn++) {
      await more.waitFor({ timeout: 60_000 });
      if ((await page.locator(".ytsubs-try").count()) >= 2) break;
      console.log("      looked again");
      await more.click();
    }
    asked = Date.now(); // The other runs check how long the first ones take.
  }
  const cards = page.locator(".ytsubs-try");
  const ids = () => cards.evaluateAll((list) => list.map((card) => card.dataset.channel));
  await cards.first().waitFor({ timeout: 60_000 });
  const early = await ids();
  const firstAfter = seconds();
  await shot("try-early");
  await page.locator(".ytsubs-finding").waitFor({ state: "detached", timeout: 60_000 });
  console.log(`      first ${early.length} after ${firstAfter} s, all after ${seconds()} s`);
  assert.ok(Number(firstAfter) < 6, "the first suggestions took too long");
  const paused = await context.serviceWorkers()[0].evaluate(() => chrome.storage.local.get("subs.searchesPaused").then((all) => all["subs.searchesPaused"] > Date.now()));
  if (wordsOnly) {
    assert.ok(paused, "didn't notice that YouTube refused");
    assert.ok(refused <= 12, `${refused} searches sent, though YouTube refused them`); // two tries, 6 at once
  } else if (paused) console.log("      YouTube refused the searches for small channels");
  assert.deepEqual((await ids()).slice(0, early.length), early, "suggestions moved while loading");
  await page.waitForFunction(() => [...document.querySelectorAll(".ytsubs-try .ytsubs-thumb img")].slice(0, 3).every((img) => img.naturalWidth > 0));
  await shot("try");
  const found = await ids();
  console.log("      " + (await cards.evaluateAll((list) => list.map((card) => `${card.querySelector("h3").textContent} (${card.querySelector("p").textContent.split(" ")[0]})`))).join(", "));
  assert.ok(found.length >= (full ? 12 : 2), `only ${found.length} suggestions`);
  assert.equal(new Set(found).size, found.length, "a channel is suggested twice");
  assert.ok(!found.some((id) => channels.some((channel) => channel.id === id)), "suggests a channel you follow");
  assert.ok(await cards.first().locator(".ytsubs-card").count(), "no videos to try");

  // On the widest page, rows are full unless the channel has too few videos.
  await page.setViewportSize({ width: 2600, height: 1300 });
  const rows = await cards.locator(".ytsubs-grid").evaluateAll((grids) => grids.map((grid) => {
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    return { columns, shown: [...grid.children].filter((card) => card.getBoundingClientRect().height > 0).length };
  }));
  console.log(`      videos per row, of ${rows[0].columns}: ${rows.map(({ shown }) => shown).join(" ")}`);
  // Without the most-watched lists there are only recent videos to show.
  if (!wordsOnly) assert.ok(rows.filter(({ columns, shown }) => shown === columns).length >= rows.length * 0.7, "rows aren't full on a wide page");
  await page.waitForTimeout(1000);
  await shot("try-wide");
  await page.setViewportSize({ width: 1440, height: 1000 });
  if (full) {
    const count = async (name) => {
      await page.getByRole("button", { name }).click();
      return cards.count();
    };
    for (const name of ["Under 50K", "50K to 500K", "Over 500K"]) assert.ok((await count(name)) || (paused && name === "Under 50K"), `none ${name}`);
    await page.getByRole("button", { name: "Under 50K" }).click();
    await shot("try-small");
    await page.getByRole("button", { name: "Any size" }).click();
  }

  await page.getByRole("button", { name: /^Not for me/ }).first().click();
  assert.ok(!(await ids()).includes(found[0]), "still there after dismissing it");
  await page.getByRole("button", { name: "Undo" }).click();
  assert.equal((await ids())[0], found[0]);
  await page.getByRole("button", { name: /^Not for me/ }).first().click();

  // Kept for next time: no new requests for related videos.
  await open();
  await settled();
  let requests = 0;
  const count = (request) => request.url().includes("/youtubei/v1/next") && requests++;
  page.on("request", count);
  await page.locator(".ytsubs-chips button", { hasText: "Food" }).click();
  await page.getByRole("button", { name: "Why not try?" }).click();
  await cards.first().waitFor();
  assert.ok(!(await ids()).includes(found[0]), "forgot what was dismissed");
  assert.equal(requests, 0);
  page.off("request", count);
  await page.getByRole("button", { name: "Best of" }).click();
});

await check("finds suggestions in the background for the group you have open", async () => {
  let searches = 0;
  const count = (request) => request.url().includes("/youtubei/v1/search") && searches++;
  const saved = () => context.serviceWorkers()[0].evaluate(() => chrome.storage.local.get("subs.similar.ai").then((all) => all["subs.similar.ai"]));
  await aheadToday(0);
  page.on("request", count);
  await page.locator(".ytsubs-chips button", { hasText: "AI" }).first().click();
  const start = Date.now();
  while (!(await saved()) && Date.now() - start < 40_000) await page.waitForTimeout(250);
  await aheadToday(99);
  const { quick, ahead, items } = await saved();
  assert.ok(quick && ahead && items.length, `${items.length} suggestions`);
  assert.equal(searches, 0, "searched in the background");
  page.off("request", count);
  const asked = Date.now();
  await page.getByRole("button", { name: "Why not try?" }).click();
  await page.locator(".ytsubs-try").first().waitFor();
  console.log(`      ${items.length} ready after ${((asked - start) / 1000).toFixed(1)} s, shown ${Date.now() - asked} ms after asking`);
  assert.ok(Date.now() - asked < 1000, "not there straight away");
  await page.locator(".ytsubs-finding").waitFor({ state: "detached", timeout: 60_000 });
  assert.equal((await saved()).quick, false, "the rest weren't looked for");
  await page.getByRole("button", { name: "Best of" }).click();
});

await check("sorts with an assistant's answer, remembers it, and undoes it", async () => {
  const names = () => page.locator(".ytsubs-chips button").allTextContents();
  await page.locator(".ytsubs-chips button", { hasText: "All" }).click();
  const before = await names();
  assert.equal(await page.locator(".ytsubs-notice").count(), sorted.length ? 0 : 1, "tip shown at the wrong time");

  await page.locator(".ytsubs-actions").getByRole("button", { name: "Sort with AI" }).click();
  await page.getByRole("button", { name: "Copy prompt" }).click();
  await page.getByText("Copied.").waitFor();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  fs.writeFileSync(path.join(output, "prompt.txt"), prompt);
  const numbers = [...prompt.split("My channels:\n")[1].matchAll(/^(\d+)\. /gm)].map((match) => Number(match[1]));
  assert.equal(numbers.length, channels.length);
  assert.match(prompt, /Adam Ragusea \(I put this in: Test kitchen\)/);
  assert.ok(prompt.length <= 28_000, `the prompt is ${prompt.length} characters, too long for some assistants`);
  assert.match(prompt, /\nEND OF LIST\n$/);

  // Messy on purpose: chat text, bold, a bullet, a count, a wrapped line, a repeat, an unknown number, one left out.
  const [first, second, third, ...rest] = numbers;
  const left = rest.pop();
  const input = page.getByLabel("The assistant's final answer");
  await input.fill("Sounds good to me!");
  assert.ok(await page.getByRole("button", { name: "Use these groups" }).isDisabled());
  // The assistant's first reply: group sizes, not channel numbers.
  await input.fill(`| Group | Channels |\n|---|---|\n| Food | ${first} |\n| Cars | ${second} |\n| Tech | ${third} |`);
  await page.getByText("These are the suggested groups").waitFor();
  assert.ok(await page.getByRole("button", { name: "Use these groups" }).isDisabled());
  await input.fill(`Here you go:\n\`\`\`\n**Food**: ${first}, ${second}\n- 3D & Robots (1): ${third}, ${first}, 99999\nThe rest: ${rest[0]},\n${rest.slice(1).join(", ")}\n\`\`\`\nEnjoy!`);
  const preview = await page.locator(".ytsubs-preview").textContent();
  assert.match(preview, new RegExp(`3 groups, ${channels.length - 1} channels`));
  assert.match(preview, /Food \(2\), 3D & Robots \(1\), The rest/);
  assert.match(preview, /1 channel missing from the answer/);
  await page.getByRole("button", { name: "Copy a reply asking for them" }).click();
  await page.getByText("Copied. Paste it into the same chat.").waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), new RegExp(`left out this channel: ${left}\\.`));
  await page.getByRole("button", { name: "Use these groups" }).evaluate((node) => {
    const box = node.getBoundingClientRect();
    if (box.bottom > node.closest(".ytsubs-dialog").getBoundingClientRect().bottom) throw new Error("the button is out of sight");
  });
  await shot("sort-with-ai");
  await page.getByRole("button", { name: "Use these groups" }).click();
  await page.locator(".ytsubs-dialog").waitFor({ state: "detached" });
  await shot("sorted");
  assert.deepEqual((await names()).slice(0, 4), ["All", "Food", "3D & Robots", "The rest"]);

  await open();
  await settled();
  assert.deepEqual((await names()).slice(0, 4), ["All", "Food", "3D & Robots", "The rest"]);
  await page.locator(".ytsubs-actions").getByRole("button", { name: "Sort with AI" }).click();
  await page.getByRole("button", { name: "Go back to the groups you had before" }).click();
  await page.locator(".ytsubs-dialog").waitFor({ state: "detached" });
  assert.deepEqual(await names(), before);
});

await check("shows which group is open, even at the end of the row", async () => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.locator(".ytsubs-row").last().getByRole("button", { name: "See all" }).click();
  const seen = await page.locator('.ytsubs-chips [aria-pressed="true"]').evaluate((chip) => {
    const [a, b] = [chip.getBoundingClientRect(), chip.closest(".ytsubs-rail").getBoundingClientRect()];
    return a.left >= b.left - 1 && a.right <= b.right + 1;
  });
  assert.ok(seen, "the open group is out of sight");
  await page.locator(".ytsubs-chips button", { hasText: "All" }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
});

await check("switches to YouTube's timeline and back", async () => {
  await page.getByRole("button", { name: "Timeline" }).click();
  assert.ok(await page.locator("ytd-browse[page-subtype=subscriptions]").isVisible());
  assert.equal(await page.locator(".ytsubs-chips").count(), 0);
  await shot("timeline");
  await page.getByRole("button", { name: "Groups" }).click();
  assert.equal(await page.locator("ytd-browse[page-subtype=subscriptions]").isVisible(), false);
});

await check("uses YouTube's colours, light and dark", async () => {
  const chip = () => page.locator(".ytsubs-chips button").nth(1).evaluate((node) => {
    const { color, backgroundColor } = getComputedStyle(node);
    return [color, backgroundColor];
  });
  const light = await chip();
  await page.evaluate(() => document.documentElement.setAttribute("dark", ""));
  const dark = await chip();
  assert.notEqual(light[1], "rgba(0, 0, 0, 0)", "chips have no background");
  assert.notEqual(light[0], dark[0], "text colour did not change");
  await page.locator(".ytsubs-chips button", { hasText: "All" }).click();
  await shot("dark");
  await page.evaluate(() => document.documentElement.removeAttribute("dark"));
});

await check("opens a video without reloading the page, and comes back", async () => {
  await page.evaluate(() => (window.sameDocument = true));
  await page.locator(".ytsubs-card h3 a").first().click();
  await page.waitForURL(/\/watch\?v=/);
  await page.waitForTimeout(2000); // A fallback reloads after 1.5 seconds if YouTube ignored the click.
  assert.ok(await page.evaluate(() => window.sameDocument), "the page was reloaded");
  await page.waitForFunction(() => !document.querySelector("ytd-page-manager > #ytsubs"));
  await page.locator(".yt-native-pip-button").waitFor({ state: "attached" });
  await page.goBack();
  await page.locator("#ytsubs .ytsubs-row").first().waitFor();
});

await check("makes a Home page for today that stays put and comes to an end", async () => {
  const picks = page.locator(".is-picks .ytsubs-card");
  const hrefs = () => picks.locator("h3 a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const start = Date.now();
  await open("/");
  await picks.first().waitFor({ timeout: 40_000 });
  console.log(`      picks after ${((Date.now() - start) / 1000).toFixed(1)} s`);
  assert.equal(await page.locator("ytd-browse[page-subtype=home]:visible").count(), 0, "YouTube's feed still visible");
  // Signed in, YouTube has a taller blur behind its search bar, which once covered the date.
  const covered = await page.evaluate(() => {
    const blur = document.querySelector("#frosted-glass");
    const had = blur.classList.contains("with-chipbar");
    blur.classList.add("with-chipbar");
    const bottom = blur.getBoundingClientRect().bottom;
    blur.classList.toggle("with-chipbar", had);
    return bottom - document.querySelector("#ytsubs h1, #ytsubs h2").getBoundingClientRect().top;
  });
  assert.ok(covered <= 0, `YouTube's blur covers ${covered}px of the heading`);
  const shown = await hrefs();
  if (full) assert.equal(shown.length, 12);
  const bylines = await page.locator(".is-picks .ytsubs-byline").allTextContents();
  assert.equal(new Set(bylines).size, bylines.length, "two picks from one channel");
  console.log("      " + (await picks.evaluateAll((cards) => cards.map((card) => [...card.querySelectorAll("p")].map((p) => p.textContent).join(" · ") + " · " + card.querySelector("h3").textContent.slice(0, 50)))).join("\n      "));
  const unfinished = page.locator(".ytsubs-home-section", { hasText: "Carry on watching" }).locator("h3 a");
  assert.deepEqual(await unfinished.evaluateAll((links) => links.map((link) => [link.textContent, link.getAttribute("href")])), [
    ["Half watched", "/watch?v=dQw4w9WgXcQ&t=106s"],
    ["Just started", "/watch?v=9bZkp7q19f0&t=20s"],
  ]);
  assert.equal(await page.locator(".ytsubs-home-section", { hasText: "Carry on watching" }).locator(".ytsubs-card p").first().textContent(), "252k views");
  const saved = page.locator(".ytsubs-row", { hasText: "Watch Later" }).locator(".ytsubs-card");
  await saved.first().waitFor();
  assert.deepEqual(await saved.locator("h3").allTextContents(), ["Saved for later"]);
  assert.equal(await saved.locator("p").textContent(), "5M views • 2 years ago");
  await page.getByText("That's everything for today.").waitFor();
  await shot("home-early");

  if (full) {
    const tryout = page.locator(".ytsubs-try");
    await tryout.nth(2).waitFor({ timeout: 40_000 });
    console.log(`      suggestions after ${((Date.now() - start) / 1000).toFixed(1)} s: ${(await tryout.locator("> div:first-child").evaluateAll((list) => list.map((card) => `${card.querySelector("h3").textContent} (${card.querySelector("p").textContent})`))).join(", ")}`);
    assert.equal(await tryout.count(), 3);
    await page.screenshot({ path: path.join(output, "home.png"), fullPage: true });
    await page.getByRole("button", { name: /^Not for me/ }).first().click();
    assert.equal(await tryout.count(), 2);
    await page.getByRole("button", { name: "Undo" }).click();
    assert.equal(await tryout.count(), 3);
  }

  // Opening one marks it, and the rest don't change that day.
  await picks.locator("h3 a").first().click();
  await page.waitForURL(/\/watch\?v=/);
  await page.goBack();
  await picks.first().waitFor();
  await page.locator(".is-picks .ytsubs-card.is-seen").waitFor();
  assert.deepEqual(await hrefs(), shown);
  assert.match(await picks.first().getAttribute("class"), /is-seen/);
  await open("/");
  await picks.first().waitFor();
  assert.deepEqual(await hrefs(), shown);
});

await check("goes from Home to a group, and to YouTube's own Home", async () => {
  await page.evaluate(() => (window.sameDocument = true));
  await page.locator(".ytsubs-chips button", { hasText: "Cars" }).click();
  await page.locator(".ytsubs-hero h2", { hasText: "Cars" }).waitFor();
  assert.match(page.url(), /\/feed\/subscriptions#cars$/);
  assert.ok(await page.evaluate(() => window.sameDocument), "the page was reloaded");
  await open("/");
  await page.getByRole("button", { name: "YouTube", exact: true }).click();
  assert.ok(await page.locator("ytd-browse[page-subtype=home]").isVisible());
  assert.equal(await page.locator(".is-picks").count(), 0);
  await open("/");
  await page.getByRole("button", { name: "Today", exact: true }).waitFor();
  assert.equal(await page.locator(".is-picks").count(), 0, "forgot the choice");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await page.locator(".is-picks").waitFor();
});

await check("shows videos from the same group next to a video", async () => {
  const side = page.locator("ytd-watch-flexy #related #ytsubs.is-side");
  const cards = side.locator(".ytsubs-card");
  const theirs = page.locator("ytd-watch-flexy #related ytd-watch-next-secondary-results-renderer");
  const titles = () => cards.locator("h3").allTextContents();
  const select = side.getByLabel("Show videos from");
  const f1 = channels.find((channel) => channel.title === "FORMULA 1");
  const carVideo = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=UULP${f1.id.slice(2)}`)
    .then((response) => response.text())
    .then((xml) => xml.match(/<yt:videoId>(.*?)</)[1]);
  const start = Date.now();
  await page.goto(`https://www.youtube.com/watch?v=${carVideo}`, { waitUntil: "domcontentloaded" });
  await select.waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => !/Finding videos/.test(document.querySelector("#ytsubs").textContent));
  console.log(`      ready after ${((Date.now() - start) / 1000).toFixed(1)} s, next to: ${(await page.title()).slice(0, 70)}`);
  assert.equal(await select.inputValue(), full ? "cars" : "all"); // Alone in its group in the sample.
  assert.equal(await theirs.isVisible(), false, "YouTube's suggestions still visible");
  if (full) {
    assert.equal(await cards.count(), 12);
    console.log("      " + (await titles()).slice(0, 8).join("\n      "));
  }
  assert.ok(!(await cards.locator("h3 a").evaluateAll((links) => links.map((link) => link.getAttribute("href")))).includes(`/watch?v=${carVideo}`));
  await page.waitForTimeout(1000);
  await shot("watch");

  // Under the video.
  const below = page.locator("ytd-watch-flexy #below > * #ytsubs-below, ytd-watch-flexy #below > #ytsubs-below");
  assert.ok(await below.locator(".ytsubs-row", { hasText: "More from FORMULA 1" }).locator(".ytsubs-card").count(), "nothing from this channel");
  const comments = page.locator("ytd-watch-flexy ytd-comments#comments");
  assert.equal(await comments.isVisible(), false, "comments not closed");
  await below.scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, 620));
  await page.waitForTimeout(1200);
  await shot("watch-below");
  await below.getByRole("button", { name: "Show comments" }).click();
  await comments.scrollIntoViewIfNeeded();
  await page.locator("ytd-comments ytd-comment-thread-renderer, ytd-comments ytd-message-renderer").first().waitFor({ timeout: 20_000 });
  await page.evaluate(() => scrollTo(0, 0));
  await select.selectOption("food");
  await cards.first().waitFor();
  assert.ok((await side.locator(".ytsubs-byline").allTextContents()).every((name) => name !== "FORMULA 1"));

  // On to the next video, without reloading the page.
  await page.evaluate(() => (window.sameDocument = true));
  const next = await cards.first().locator("h3 a").getAttribute("href");
  await cards.first().locator("h3 a").click();
  await page.waitForURL((url) => url.href.endsWith(next));
  // The old list stays up until YouTube has switched videos.
  await page.waitForFunction(([playing, group]) => {
    const panel = document.querySelector("#ytsubs");
    const links = [...panel.querySelectorAll(".ytsubs-card h3 a")].map((link) => link.getAttribute("href"));
    return links.length && !links.includes(playing) && panel.querySelector("select").value === group;
  }, [next, full ? "food" : "all"]); // In the sample, that channel is alone in its group.
  await page.waitForTimeout(1600);
  assert.ok(await page.evaluate(() => window.sameDocument), "the page was reloaded");

  // YouTube moves the sidebar under the video on a narrow window.
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.waitForTimeout(800);
  assert.ok(await cards.first().isVisible());
  await page.setViewportSize({ width: 1440, height: 1000 });

  await side.getByRole("button", { name: "Show YouTube's suggestions" }).click();
  await theirs.waitFor();
  assert.equal(await cards.count(), 0);
  await side.getByRole("button", { name: "Show videos from your groups" }).click();
  await cards.first().waitFor();

  // A channel you don't follow still gets something.
  await page.goto("https://www.youtube.com/watch?v=jNQXAC9IVRw", { waitUntil: "domcontentloaded" });
  await cards.first().waitFor({ timeout: 20_000 });
  assert.equal(await theirs.isVisible(), false);
  await page.goto("https://www.youtube.com/feed/subscriptions", { waitUntil: "domcontentloaded" });
  await page.locator("ytd-page-manager > #ytsubs:not(.is-side) .ytsubs-row").first().waitFor();
});

// Plays the last seconds of a 19-second video for real, after any adverts.
async function playToEnd(query = "", autoplay = true) {
  await page.goto(`https://www.youtube.com/watch?v=jNQXAC9IVRw${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const player = document.querySelector("#movie_player");
    player?.querySelector("video")?.play().catch(() => {});
    return player && !player.classList.contains("ad-showing") && player.getCurrentTime?.() > 0.5;
  }, null, { timeout: 90_000, polling: 500 });
  const toggle = page.locator(".ytp-autonav-toggle-button");
  // The switch can ignore a click while the player is still loading.
  for (let attempt = 0; !query && attempt < 10 && (await toggle.getAttribute("aria-checked")) !== String(autoplay); attempt++) {
    await toggle.evaluate((node) => node.closest("button").click());
    await page.waitForTimeout(500);
  }
  if (!query) assert.equal(await toggle.getAttribute("aria-checked"), String(autoplay), "autoplay didn't switch");
  // Just after a video starts, YouTube sometimes ignores this.
  await page.waitForFunction(() => {
    const player = document.querySelector("#movie_player");
    if (player.getCurrentTime() >= 16) return true;
    player.seekTo(17, true);
  }, null, { polling: 400 });
}
const endScreen = page.locator("#movie_player .ytsubs-end-screen");
const theirEnd = page.locator("#movie_player :is(.ytp-autonav-endscreen-countdown-overlay, .ytp-fullscreen-grid)");
const visibleCount = (locator) => locator.evaluateAll((nodes) => nodes.filter((node) => node.offsetHeight > 0).length);

await check("carries on with your groups' videos when one ends", async () => {
  await playToEnd();
  await endScreen.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(700);
  await shot("end-autoplay");
  assert.equal(await visibleCount(theirEnd), 0, "YouTube's end screen still visible");
  const title = await endScreen.locator("h2").textContent();
  assert.equal(title, await page.locator("#ytsubs .ytsubs-card h3").first().textContent(), "not the first in the list");
  assert.match(await endScreen.getByRole("status").textContent(), /Up next in [78]/);

  // Cancelling stops both countdowns, ours and YouTube's.
  await endScreen.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(11_000);
  assert.match(page.url(), /jNQXAC9IVRw/, "moved on after cancelling");
  assert.ok(await endScreen.isVisible());
  assert.equal(await page.locator(".ytp-autonav-toggle-button").getAttribute("aria-checked"), "true", "autoplay setting changed");

  // Replaying clears it, and this time it's left to carry on.
  await page.evaluate(() => (window.sameDocument = true));
  await page.evaluate(() => { const player = document.querySelector("#movie_player"); player.seekTo(17, true); player.playVideo(); });
  await endScreen.waitFor({ state: "detached" });
  await endScreen.waitFor({ timeout: 15_000 });
  const next = await page.locator("#ytsubs .ytsubs-card h3 a").first().getAttribute("href");
  await page.waitForURL((url) => url.href.endsWith(next), { timeout: 12_000 });
  await page.waitForTimeout(1800);
  assert.ok(await page.evaluate(() => window.sameDocument), "the page was reloaded");
  assert.equal(await endScreen.count(), 0);
});

await check("offers your groups' videos with autoplay off, and leaves playlists alone", async () => {
  await playToEnd("", false);
  await endScreen.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(700);
  await shot("end-off");
  assert.equal(await endScreen.locator("h2").count(), 0, "counting down with autoplay off");
  assert.equal(await visibleCount(theirEnd), 0);
  assert.ok(await endScreen.locator("a").count());
  const href = await endScreen.locator("a").first().getAttribute("href");
  await endScreen.locator("a").first().click();
  await page.waitForURL((url) => url.href.endsWith(href));
  // An address with a playlist in it.
  await page.goto("https://www.youtube.com/watch?v=jNQXAC9IVRw&list=UULP4QobU6STFB0P71PMvOGN5A", { waitUntil: "domcontentloaded" });
  await page.locator("#ytsubs .ytsubs-side-header").waitFor({ timeout: 20_000 });
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("ytsubs-ending")), false);
});

await check("lists a video's chapters and shows which one is playing", async () => {
  await page.goto("https://www.youtube.com/watch?v=yWfUg5ja90k", { waitUntil: "domcontentloaded" });
  const side = page.locator("#ytsubs.is-side");
  await side.getByRole("button", { name: "Chapters" }).click({ timeout: 30_000 });
  const chapters = side.locator(".ytsubs-chapters button");
  assert.ok((await chapters.count()) > 3);
  await page.waitForFunction(() => {
    const player = document.querySelector("#movie_player");
    player.querySelector("video")?.play().catch(() => {});
    return !player.classList.contains("ad-showing") && player.getCurrentTime?.() > 0.5;
  }, null, { timeout: 90_000, polling: 500 });
  await chapters.nth(2).click();
  await page.waitForFunction(() => document.querySelectorAll(".ytsubs-chapters button")[2].hasAttribute("aria-current"));
  const start = Number(await chapters.nth(2).getAttribute("data-start"));
  const time = await page.evaluate(() => document.querySelector("#movie_player").getCurrentTime());
  assert.ok(time >= start - 1 && time < start + 10, `at ${time}, not ${start}`);
  assert.equal(await page.locator("ytd-watch-flexy ytd-merch-shelf-renderer:visible").count(), 0, "shop still visible");
  assert.equal(await page.locator("#movie_player .yt-native-pip-button").count(), 1);
  assert.equal(await page.locator(".yt-native-pip-floating-button").count(), 0);
  const [pip, theirs] = await page.locator("#movie_player :is(.yt-native-pip-button, .ytp-settings-button)").evaluateAll((list) => list.map((node) => [node.offsetWidth, node.offsetHeight]));
  assert.deepEqual(pip, theirs, "the picture-in-picture button is a different size");
  await page.waitForTimeout(800);
  await shot("chapters");
});

await check("puts a channel into a group from its video, before or after subscribing", async () => {
  // Pretends to be YouTube, as these tests are signed out and must never really subscribe.
  await context.route("**/youtubei/v1/subscription/*", (route) => route.fulfill({ json: {} }));
  const press = (action) => page.evaluate((name) => fetch(`/youtubei/v1/subscription/${name}?prettyPrint=false`, { method: "POST", body: "{}" }).then((r) => r.text()), action);
  const picker = page.locator("#ytsubs-owner select");
  const label = () => picker.evaluate((select) => select.selectedOptions[0].text);
  const note = page.locator("#ytsubs-owner p");
  const saved = (key) => context.serviceWorkers()[0].evaluate((name) => chrome.storage.local.get(name).then((all) => all[name]), `subs.${key}`);
  const BROWN = "UCYO_jab_esuFRV4b17AJtAw";
  const followed = channels.some(({ id }) => id === BROWN);

  await page.goto("https://www.youtube.com/watch?v=aircAruvnKk", { waitUntil: "domcontentloaded" });
  await picker.waitFor({ timeout: 25_000 });
  if (!followed) assert.equal(await label(), "Add to group");
  await page.waitForTimeout(1500);
  await shot("group-picker");
  const [first] = await picker.locator("option").evaluateAll((options) => options.map(({ value }) => value).filter((value) => value && value !== "new-group"));
  await picker.selectOption(first);
  if (!followed) await note.getByText("once you subscribe").waitFor();
  assert.equal((await saved("overrides"))[BROWN], first);

  // A new group, typed without setting off YouTube's shortcuts, such as F for fullscreen.
  await picker.selectOption("new-group");
  await page.keyboard.type("Fractals and more", { delay: 20 });
  await shot("group-picker-new");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#ytsubs-owner select")?.selectedOptions[0].text === "Fractals and more");
  assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), false);

  if (!followed) {
    await press("subscribe");
    await note.getByText("once you subscribe").waitFor({ state: "detached" });
    assert.equal(await label(), "Fractals and more");
    await page.waitForFunction(() => !document.querySelector("#ytsubs-owner option[value='']"));
    for (let i = 0; i < 20 && !(await saved("videos"))[BROWN]; i++) await page.waitForTimeout(250);
    assert.ok((await saved("videos"))[BROWN].items.length, "its videos weren't read");
    const channel = (await saved("channels")).find(({ id }) => id === BROWN);
    assert.equal(channel.title, "3Blue1Brown");
    assert.match(channel.avatar, /^https/);

    await press("unsubscribe");
    await note.getByText("once you subscribe").waitFor();
    assert.ok(!(await saved("channels")).some(({ id }) => id === BROWN));
    await picker.selectOption({ label: "No group" });
    await page.waitForFunction(() => document.querySelector("#ytsubs-owner select")?.selectedOptions[0].text === "Add to group");
    assert.equal((await saved("overrides"))[BROWN], undefined);
  }
});

await check("tells whether a title fits a search", async () => {
  await import("../src/subs/topics.js");
  const { searcher } = globalThis.YTSubsTopics;
  assert.ok(searcher("how to make pasta")("I Make 29 Pastas"));
  assert.ok(searcher("pastas")("Creamy pea pasta"));
  assert.ok(!searcher("pasta sauce")("Creamy pea pasta"));
  assert.ok(!searcher("car")("Scary carpet"));
  assert.ok(searcher("東京 ラーメン")("【東京】最高のラーメン屋"));
  assert.ok(!searcher("")("Anything"));
});

await check("puts your channels first in search, and searches inside a group", async () => {
  const results = (name) => page.locator(`#ytsubs [data-results="${name}"] article`);
  const searchFor = async (words) => {
    await page.fill("input[name=search_query]", words);
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("search_query") === words);
  };
  const theirs = () => page.evaluate(() => getComputedStyle(document.querySelector("ytd-search")).display !== "none");
  const followed = new Set(channels.map(({ title }) => title));

  await open();
  await searchFor("pasta");
  await results("mine").first().waitFor({ timeout: 20_000 });
  await results("others").first().waitFor();
  assert.equal(await theirs(), false, "YouTube's results show too");
  for (const name of await results("mine").locator(".ytsubs-byline").allTextContents()) assert.ok(followed.has(name), `${name} isn't followed`);
  for (const name of await results("others").locator(".ytsubs-byline").allTextContents()) assert.ok(!followed.has(name), `${name} is in the wrong place`);
  assert.equal(await page.locator('#ytsubs a[href*="/shorts/"]').count(), 0);
  await shot("search");

  await page.locator("#ytsubs .ytsubs-empty[role=status]").waitFor({ state: "detached" });
  const before = await results("others").count();
  await page.locator('#ytsubs [data-results="others"]').getByRole("button", { name: "Show more" }).click();
  await page.waitForFunction((count) => document.querySelectorAll('#ytsubs [data-results="others"] article').length > count, before, { timeout: 15_000 });

  // Opened from a link, YouTube can finish loading while the results are still being read.
  // With no videos known yet, and too many channels to look through them all, only those
  // results tell which to choose.
  const storage = context.serviceWorkers()[0];
  const known = await storage.evaluate(async () => {
    const all = Object.entries(await chrome.storage.local.get(null)).filter(([key]) => /^subs\.(videos|popular|library\.)/.test(key));
    await chrome.storage.local.remove(all.map(([key]) => key));
    const { "subs.channels": following } = await chrome.storage.local.get("subs.channels");
    const more = Array.from({ length: 10 }, (_, index) => ({ ...following[0], id: `UCtest${index}`, title: `Channel number ${index}` }));
    await chrome.storage.local.set({ "subs.channels": [...more, ...following] });
    return { ...Object.fromEntries(all), "subs.channels": following };
  });
  const direct = await context.newPage();
  await direct.addInitScript(() => {
    const opened = Date.now();
    window.addEventListener("yt-subs-request-search", (event) => Date.now() - opened < 4000 && event.stopImmediatePropagation());
    const timer = setInterval(() => window.dispatchEvent(new CustomEvent("yt-navigate-finish")), 20);
    setTimeout(() => clearInterval(timer), 8000);
  });
  await direct.goto("https://www.youtube.com/results?search_query=why+i+season+my+cutting+board+not+my+steak");
  await direct.locator('#ytsubs [data-results="others"] article').first().waitFor({ timeout: 20_000 });
  await direct.locator('#ytsubs [data-results="mine"] article').first().waitFor({ timeout: 15_000 });
  await direct.close();
  await storage.evaluate((all) => chrome.storage.local.set(all), known);

  // A group, which stays chosen when the filter changes and after Back.
  await page.locator("#ytsubs .ytsubs-chips button").nth(1).click();
  const group = await page.locator('#ytsubs .ytsubs-chips [aria-pressed="true"]').textContent();
  await page.locator("#ytsubs").getByRole("heading", { name: `From ${group}` }).waitFor();
  assert.equal(await page.locator('#ytsubs [data-results="others"]').count(), 0);
  await page.locator("#ytsubs").getByLabel("Uploaded").selectOption({ label: "This year" });
  await page.waitForURL(/sp=/);
  await page.waitForFunction(() => document.querySelector("#ytsubs .ytsubs-actions select")?.selectedOptions[0].text === "This year" && !document.querySelector("#ytsubs.is-changing") && !document.querySelector("#ytsubs .ytsubs-empty[role=status]"));
  assert.equal(await page.locator('#ytsubs .ytsubs-chips [aria-pressed="true"]').textContent(), group);
  const ages = await results("mine").locator("p:last-child").allTextContents();
  assert.ok(!ages.some((age) => /\d+ (y|yr|years?) ago|last year/.test(age)), `too old: ${ages.join(" | ")}`);
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#ytsubs .ytsubs-actions select")?.selectedOptions[0].text === "Any time");
  assert.equal(await page.locator('#ytsubs .ytsubs-chips [aria-pressed="true"]').textContent(), group);

  // Helplines are YouTube's own page, not an empty one of ours.
  await searchFor("suicide");
  await page.waitForFunction(() => getComputedStyle(document.querySelector("ytd-search")).display !== "none", null, { timeout: 15_000 });
  assert.equal(await page.locator("#ytsubs h1").count(), 0);

  await searchFor("sourdough");
  await results("others").first().waitFor({ timeout: 20_000 });
  await page.locator("#ytsubs").getByRole("button", { name: "YouTube", exact: true }).click();
  assert.equal(await theirs(), true);
  await page.locator("#ytsubs").getByRole("button", { name: "Your channels first" }).click();
  await results("others").first().waitFor();
  assert.equal(await theirs(), false);
  await results("others").locator("h3 a[href*='/watch']").first().click();
  await page.waitForURL(/\/watch\?v=/);
});

await check("puts a channel's best videos first on its page", async () => {
  const mine = page.locator("#ytsubs.is-channel");
  const part = (name) => mine.locator(`[data-part="${name}"]`);
  const theirs = () => page.locator('ytd-browse[page-subtype="channels"] ytd-two-column-browse-results-renderer > #primary:visible').count();
  const tab = (name) => page.locator('ytd-browse[page-subtype="channels"] [role=tab]', { hasText: name }).first();
  await page.goto("https://www.youtube.com/@aragusea", { waitUntil: "domcontentloaded" });
  await part("latest").locator("article").first().waitFor({ timeout: 20_000 });
  assert.equal(await theirs(), 0, "YouTube's page shows too");
  await page.waitForTimeout(2500);
  assert.equal(await page.locator('ytd-browse[page-subtype="channels"] video').evaluateAll((all) => all.some((video) => !video.paused)), false, "the hidden trailer plays");
  assert.ok(await page.locator("yt-flexible-actions-view-model #ytsubs-owner select").count(), "no group menu");
  await shot("channel");
  assert.equal(await part("best").count(), wordsOnly ? 0 : 1);
  if (!wordsOnly) {
    const views = (await part("best").locator("p").allTextContents()).map((text) => text.match(/^([\d.]+)([km]?) views/i)).filter(Boolean).map(([, count, unit]) => count * { "": 1, k: 1e3, m: 1e6 }[unit.toLowerCase()]);
    assert.ok(views.length > 20 && views[0] > 5e6 && views[0] > views.at(-1), `not the most watched: ${views.slice(0, 5)}`);
  }

  // A topic, still there after watching something and coming back.
  const chip = mine.locator(".ytsubs-topics button").nth(1);
  const topic = await chip.textContent();
  await chip.click();
  await part("topic").getByRole("heading", { name: topic, exact: true }).waitFor();
  const about = await part("topic").locator("h3").allTextContents();
  assert.ok(about.length >= 5);
  for (const title of about) assert.ok(title.toLowerCase().includes(topic.toLowerCase().slice(0, 4)), `${title} isn't about ${topic}`);
  await part("topic").locator("h3 a").first().click();
  await page.locator("#ytsubs.is-side article").first().waitFor({ timeout: 20_000 });
  await page.goBack();
  await part("topic").getByRole("heading", { name: topic, exact: true }).waitFor({ timeout: 15_000 });

  // Going back soon after doesn't open the video again. (Even sooner, YouTube itself gets stuck.)
  await part("topic").locator("h3 a").first().click();
  await page.waitForURL(/\/watch\?v=/);
  await page.waitForTimeout(700);
  await page.goBack();
  await page.waitForTimeout(2500);
  assert.match(page.url(), /@aragusea/);
  await part("topic").waitFor();

  // The search, without setting off YouTube's shortcuts.
  const box = mine.getByRole("searchbox", { name: "Search this channel" });
  await box.click();
  await page.keyboard.type("stuffing", { delay: 20 });
  await page.keyboard.press("Enter");
  await part("found").locator("article").first().waitFor({ timeout: 15_000 });
  assert.ok((await part("found").locator("h3").allTextContents()).some((title) => /stuff/i.test(title)));
  assert.equal(await box.evaluate((input) => input === document.activeElement), true, "lost your place in the box");
  await shot("channel-search");
  await box.fill("");
  await part("latest").waitFor();
  assert.equal(new URL(page.url()).hash, "");

  // YouTube's other tabs are left alone.
  await tab("Videos").click();
  await page.waitForURL(/\/videos$/);
  await page.waitForFunction(() => !document.querySelector("#ytsubs.is-channel"));
  await page.locator('ytd-browse[page-subtype="channels"] ytd-rich-item-renderer').first().waitFor({ timeout: 15_000 });
  assert.ok(await page.locator("yt-flexible-actions-view-model #ytsubs-owner select").count(), "the group menu went away");
  await tab("Home").click();
  await part("latest").waitFor({ timeout: 15_000 });
  assert.equal(await theirs(), 0);

  await mine.getByRole("button", { name: "YouTube", exact: true }).click();
  assert.ok(await theirs(), "YouTube's page didn't come back");
  await shot("channel-theirs");
  await mine.getByRole("button", { name: "Best of" }).click();
  await part("latest").waitFor();
  assert.equal(await theirs(), 0);

  // From one channel's page to another's.
  await page.evaluate(() => document.querySelector("ytd-app").dispatchEvent(new CustomEvent("yt-navigate", { detail: { endpoint: { commandMetadata: { webCommandMetadata: { url: "/@3blue1brown", webPageType: "WEB_PAGE_TYPE_CHANNEL", rootVe: 3611 } }, browseEndpoint: { browseId: "UCYO_jab_esuFRV4b17AJtAw", canonicalBaseUrl: "/@3blue1brown" } } } })));
  await page.waitForURL(/3blue1brown/);
  await page.locator('#ytsubs-owner select[aria-label*="3Blue1Brown"]').waitFor({ timeout: 15_000 });
  await part("latest").waitFor();
  assert.equal(await part("latest").locator("h3").filter({ hasText: /gingerbread|potato/i }).count(), 0, "still the last channel's videos");
});

await check("leaves a channel to YouTube when there's nothing to show", async () => {
  const EMPTY = "UCMOqf8ab-42UUQIdVoKwjlQ"; // Practical Engineering, with its videos taken away
  const lists = (route) => (route.request().postData()?.includes(EMPTY.slice(2)) ? route.fulfill({ json: {} }) : route.fallback());
  const feed = (route) => route.fulfill({ status: 404 });
  await context.route("**/youtubei/v1/browse*", lists);
  await context.route(`**/feeds/videos.xml?*${EMPTY.slice(2)}`, feed);
  await page.goto(`https://www.youtube.com/channel/${EMPTY}`, { waitUntil: "domcontentloaded" });
  await page.locator('ytd-browse[page-subtype="channels"] ytd-two-column-browse-results-renderer > #primary:visible').waitFor({ timeout: 15_000 });
  await page.locator("#ytsubs-owner select").waitFor();
  assert.equal(await page.locator("#ytsubs article").count(), 0);
  const gap = await page.evaluate(() => {
    const ours = document.querySelector("#ytsubs.is-channel");
    ours.parentElement.style.minHeight = "3000px"; // spare height, as on a short page
    return ours.offsetHeight;
  });
  assert.ok(gap <= 60, `${gap}px of empty space above YouTube's page`);
  await context.unroute("**/youtubei/v1/browse*", lists);
  await context.unroute(`**/feeds/videos.xml?*${EMPTY.slice(2)}`, feed);
});

await check("finds a phrase in a transcript, even across two lines", async () => {
  await import("../src/subs/topics.js");
  const { findInLines } = globalThis.YTSubsTopics;
  const lines = ["So it’s a neural", "network. A Neural network", "is just maths"];
  const { ranges, count } = findInLines(lines, " neural  NETWORK ");
  assert.equal(count, 2);
  assert.deepEqual([...ranges], [[0, [[10, 16]]], [1, [[0, 7], [11, 25]]]]);
  assert.equal(findInLines(lines, "it's").count, 1);
  assert.equal(findInLines(lines, "  ").count, 0);
  assert.equal(findInLines(lines, "a.b*").count, 0);
  assert.equal(findInLines(["another one of the others"], "the").count, 1);
  assert.equal(findInLines(["ein Kraftwerk"], "werk").count, 1);
});

await check("searches what's said in a video and jumps to it", async () => {
  await page.goto("https://www.youtube.com/watch?v=aircAruvnKk", { waitUntil: "domcontentloaded" });
  const side = page.locator("#ytsubs.is-side");
  await side.getByRole("button", { name: "Transcript" }).click({ timeout: 30_000 });
  const search = side.getByLabel("Search the transcript");
  await search.waitFor({ timeout: 20_000 });
  const lines = side.locator(".ytsubs-lines button");
  const everything = await lines.count();
  assert.ok(everything > 50, `${everything} lines`);
  await page.waitForFunction(() => {
    const player = document.querySelector("#movie_player");
    player.querySelector("video")?.play().catch(() => {});
    return !player.classList.contains("ad-showing") && player.getCurrentTime?.() > 0.5;
  }, null, { timeout: 90_000, polling: 500 });
  await shot("transcript");
  await search.click();
  await page.keyboard.type("weighted sum", { delay: 30 });
  assert.equal(await search.inputValue(), "weighted sum", "a redraw or a shortcut interrupted typing");
  const matches = await lines.count();
  assert.ok(matches > 0 && matches < everything, `${matches} matches`);
  assert.match(await side.locator(".ytsubs-found").textContent(), /^Found (once|\d+ times)$/);
  await shot("transcript-search");
  const start = Number(await lines.first().getAttribute("data-start"));
  // Clicked during an ad, it waits for the video.
  const before = await page.evaluate(() => {
    document.querySelector("#movie_player").classList.add("ad-showing");
    return document.querySelector("#movie_player video").currentTime;
  });
  await lines.first().click();
  assert.ok((await page.evaluate(() => document.querySelector("#movie_player video").currentTime)) < before + 5, "moved the ad");
  await page.evaluate(() => {
    document.querySelector("#movie_player").classList.remove("ad-showing");
    document.querySelector("#movie_player video").dispatchEvent(new Event("timeupdate"));
  });
  await page.waitForTimeout(700);
  const time = await page.evaluate(() => document.querySelector("#movie_player").getCurrentTime());
  assert.ok(time >= start - 1 && time < start + 8, `at ${time}, not ${start}`);
  await search.fill("xylophone zebra");
  assert.equal(await side.locator(".ytsubs-found").textContent(), "Not found in this video.");
  await search.fill("");
  assert.equal(await lines.count(), everything);
  // Following along, the playing line stays in view and the page doesn't move.
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(400, 300);
  await page.waitForFunction(() => {
    const list = document.querySelector(".ytsubs-lines").getBoundingClientRect();
    const line = document.querySelector(".ytsubs-lines [aria-current]")?.getBoundingClientRect();
    return line && line.top >= list.top - 1 && line.bottom <= list.bottom + 1;
  });
  assert.equal(await page.evaluate(() => scrollY), 0);
});

await check("shows what's new in the toolbar popup, with switches that work at once", async () => {
  await page.locator("#ytsubs.is-side").getByRole("button", { name: "Chapters" }).click();
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const popup = await context.newPage();
  popup.on("pageerror", (error) => errors.push(error.stack));
  await popup.setViewportSize({ width: 360, height: 580 });
  await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
  await popup.locator("body[data-ready]").waitFor();
  await popup.waitForTimeout(800);
  await popup.screenshot({ path: path.join(output, "popup.png") });
  const rows = popup.locator(".group");
  assert.ok(await rows.count());
  assert.doesNotMatch(await popup.locator("body").innerText(), /\b(false|undefined|null|NaN)\b/);
  await popup.emulateMedia({ colorScheme: "dark" });
  await popup.screenshot({ path: path.join(output, "popup-dark.png") });
  await popup.emulateMedia({ colorScheme: "light" });
  const counts = (await popup.locator(".group b").allTextContents()).map(Number);
  const total = counts.reduce((sum, count) => sum + count, 0);
  assert.match(await popup.locator("h1").textContent(), total ? new RegExp(`^${total} new video`) : /Nothing new/);

  await popup.getByText("Settings").click();
  await popup.screenshot({ path: path.join(output, "popup-settings.png") });
  await popup.getByLabel("Hide shops").uncheck();
  await page.waitForFunction(() => !document.documentElement.hasAttribute("ytsubs-no-shops"));
  await popup.getByLabel("Hide shops").check();
  await popup.getByLabel("Keep comments closed").uncheck();
  await page.waitForFunction(() => !document.documentElement.hasAttribute("ytsubs-no-comments"));
  await popup.getByLabel("Keep comments closed").check();
  await popup.getByLabel("My groups on video pages").uncheck();
  await page.locator("ytd-watch-flexy #related ytd-watch-next-secondary-results-renderer").waitFor();
  assert.equal(await page.locator("#ytsubs-below .ytsubs-card").count(), 0);
  await popup.getByLabel("My groups on video pages").check();
  await page.locator("#ytsubs .ytsubs-chapters").waitFor({ timeout: 20_000 }); // The tab that was open.

  const href = await rows.first().getAttribute("href");
  const opened = context.waitForEvent("page");
  await rows.first().click();
  const tab = await opened;
  await tab.waitForURL(href);
  await tab.close();
});

await check("lists channels that went quiet or aren't watched, and leaves the choice to you", async () => {
  const worker = context.serviceWorkers()[0];
  const stored = (key) => worker.evaluate((name) => chrome.storage.local.get(name).then((all) => all[name]), `subs.${key}`);
  const byTitle = (title) => channels.find((channel) => channel.title === title).id;
  const [watched, unwatched, quiet, broken] = ["Adam Ragusea", "Bon Appétit", "Hannah Fry", "Mixmag"].map(byTitle);
  // Pretends to be signed in, where YouTube marks the videos you've watched.
  let marks = true;
  let failing = true;
  const list = (route) => {
    const id = `UC${new URL(route.request().url()).searchParams.get("list").slice(4)}`;
    if (id === broken && failing) return route.fulfill({ status: 500 });
    const seen = marks && id !== unwatched ? 2 : 0;
    const videos = Array.from({ length: 30 }, (_, i) => ({ lockupViewModel: { contentId: `v${i}`, contentImage: i < seen ? { thumbnailOverlayProgressBarViewModel: { startPercent: 100 } } : {} } }));
    route.fulfill({ contentType: "text/html", body: `<script>var ytInitialData = ${JSON.stringify({ contents: videos })};</script>` });
  };
  await context.route("**/playlist?list=UULF*", list);

  await page.goto("about:blank"); // so the page can't save over this
  const videos = await stored("videos");
  const before = structuredClone(videos[quiet]);
  const following = await stored("channels");
  videos[quiet] = { at: Date.now(), items: videos[quiet].items.map((video, i) => ({ ...video, published: Date.now() - (7400 + i) * 86400e3 })) };
  await worker.evaluate((value) => chrome.storage.local.set(value), { "subs.videos": videos, "subs.opened": {}, "subs.watching": {} });

  await open();
  await settled();
  await page.locator("#ytsubs").getByRole("button", { name: "Tidy up" }).click();
  await page.getByText("Couldn't check 1 channel.").waitFor({ timeout: 60_000 });
  const show = (name) => page.locator("#ytsubs").getByRole("button", { name }).click();
  const line = (id) => page.locator(`.ytsubs-tidy[data-channel="${id}"]`);
  assert.match(await line(quiet).innerText(), /Last video 20 years ago/);
  await show(/^Not watching/);
  assert.match(await line(unwatched).innerText(), /haven't watched any of its 30 videos/);
  assert.equal(await line(watched).count(), 0);
  assert.equal(await line(broken).count(), 0);
  assert.doesNotMatch(await page.locator("#ytsubs").innerText(), /\b(false|undefined|null|NaN)\b/);
  assert.deepEqual(Object.keys((await stored("watching"))[watched]).sort(), ["at", "total", "watched"], "more than numbers was saved");
  await page.waitForTimeout(1000);
  await show(/^Everything \d/);
  await page.waitForFunction(() => [...document.querySelectorAll(".ytsubs-tidy:first-child .ytsubs-tidy-videos img")].every((image) => image.naturalWidth > 0));
  await page.waitForTimeout(800);
  await shot("tidy");
  failing = false;
  await page.locator("#ytsubs").getByRole("button", { name: "Try again" }).click();
  await page.getByText("Couldn't check 1 channel.").waitFor({ state: "detached" });

  await page.locator("#ytsubs").getByRole("button", { name: /^Gone quiet/ }).click();
  assert.equal(await line(unwatched).count(), 0);
  await page.locator("#ytsubs").getByRole("button", { name: /^Everything \d/ }).click();

  // Kept, undone, kept again, and still kept after reloading.
  await line(quiet).getByRole("button", { name: "Keep" }).click();
  assert.equal(await line(quiet).count(), 0);
  await page.locator(".ytsubs-notice").getByRole("button", { name: "Undo" }).click();
  await line(quiet).waitFor();
  await line(quiet).getByRole("button", { name: "Keep" }).click();
  await open("/feed/subscriptions#tidy-up");
  await page.locator(".ytsubs-tidy").first().waitFor({ timeout: 30_000 });
  await page.locator("#ytsubs .ytsubs-status[role=status]", { hasText: " of " }).waitFor({ state: "detached", timeout: 40_000 });
  assert.equal(await line(quiet).count(), 0);
  await page.locator("#ytsubs").getByRole("button", { name: /^Kept 1/ }).click();
  await line(quiet).getByRole("button", { name: "Stop keeping" }).click();
  assert.equal((await stored("kept"))[quiet], undefined);
  await page.locator("#ytsubs").getByRole("button", { name: /^Everything \d/ }).click();

  await show(/^Not watching/);
  // Leaving a channel in the tab it opened in takes it off this list. The request is a pretend one.
  const [tab] = await Promise.all([context.waitForEvent("page"), line(unwatched).getByRole("link", { name: /in a new tab/ }).click()]);
  await tab.locator("#ytsubs-owner select").waitFor({ timeout: 25_000 });
  assert.ok(await line(unwatched).count());
  await tab.evaluate(() => fetch("/youtubei/v1/subscription/unsubscribe?prettyPrint=false", { method: "POST", body: "{}" }).then((r) => r.text()));
  await line(unwatched).waitFor({ state: "detached" });
  await tab.close();

  // With no marks at all, not having watched something means nothing.
  marks = false;
  await page.goto("about:blank");
  await worker.evaluate(() => chrome.storage.local.set({ "subs.watching": {} }));
  await open("/feed/subscriptions#tidy-up");
  await page.getByText("YouTube isn't marking any videos as watched").waitFor({ timeout: 60_000 });
  assert.equal(await line(unwatched).count(), 0);

  await page.goto("about:blank");
  const after = await stored("videos");
  await worker.evaluate((value) => chrome.storage.local.set(value), { "subs.videos": { ...after, [quiet]: before }, "subs.watching": {}, "subs.channels": following });
  await context.unroute("**/playlist?list=UULF*", list);
});

await check("only takes what it recognises from a backup file", async () => {
  await import("../src/subs/backup.js");
  const { make, read, count } = globalThis.YTSubsBackup;
  const A = "UC9_p50tH3WmMslWRWKnM7dQ";
  const stored = { "subs.overrides": { [A]: "food" }, "subs.customGroups": [{ id: "custom-1", name: "Test kitchen" }], "subs.home": "youtube", "subs.dismissed": { [A]: 5 }, "subs.kept": { [A]: 6 }, "subs.watching": { secret: 1 }, "subs.topics": { food: [{ name: "Bread", words: ["bread"] }] }, "subs.opened": { secret: 1 } };
  const backup = make(stored, [{ id: "food", name: "Food", channels: { [A]: "Adam Ragusea" } }]);
  assert.ok(!JSON.stringify(backup).includes("secret"), "opened videos are in the backup");
  const back = read(JSON.stringify(backup)).stored;
  assert.deepEqual(back["subs.overrides"], stored["subs.overrides"]);
  assert.deepEqual(back["subs.topics"], stored["subs.topics"]);
  assert.deepEqual(back["subs.sorted"], [{ id: "food", name: "Food", channels: [A] }]);
  assert.equal(back["subs.home"], "youtube");
  assert.equal(back["subs.comments"], "closed");
  assert.deepEqual(count(back), { groups: 2, channels: 1, topics: 1, dismissed: 1, kept: 1 });
  // A backup of a restored browser is the same again.
  assert.deepEqual({ ...make(back, null), saved: 0 }, { ...backup, saved: 0 });

  for (const wrong of ["", "{", "[]", "null", '{"groups":[]}', '{"format":"other","groups":{}}']) assert.ok(read(wrong).problem, wrong);
  assert.match(read(JSON.stringify({ ...backup, version: 99 })).problem, /newer/);
  const odd = read(JSON.stringify({ ...backup, groups: { sorted: "x", layout: [{ id: 5 }], custom: [null, { id: "a", name: "" }], moved: { nope: "food", [A]: {} } }, topics: [1], settings: { home: "<b>" } })).stored;
  assert.deepEqual([odd["subs.sorted"], odd["subs.layout"], odd["subs.customGroups"], odd["subs.overrides"], odd["subs.topics"], odd["subs.home"]], [null, [], [], {}, {}, "today"]);
});

await check("saves a backup, restores it with open tabs following, and undoes it", async () => {
  const worker = context.serviceWorkers()[0];
  const home = `chrome-extension://${new URL(worker.url()).host}`;
  await open();
  await settled();
  const chips = () => page.locator("#ytsubs .ytsubs-chips button").allTextContents();
  const before = await chips();

  const popup = await context.newPage();
  await popup.goto(`${home}/popup.html`);
  await popup.locator("body[data-ready]").waitFor();
  await popup.getByText("Settings").click();
  const opened = context.waitForEvent("page");
  await popup.getByRole("button", { name: "Back up or restore" }).click();
  const tab = await opened;
  tab.on("pageerror", (error) => errors.push(error.stack));
  await tab.locator("body[data-ready]").waitFor();
  const saving = tab.waitForEvent("download");
  await tab.getByRole("button", { name: "Save a backup" }).click();
  const download = await saving;
  assert.match(download.suggestedFilename(), /^front-row-backup-\d{4}-\d\d-\d\d\.json$/);
  const file = path.join(output, "backup.json");
  await download.saveAs(file);

  // Something else happens afterwards, which restoring takes back.
  const changed = JSON.parse(fs.readFileSync(file, "utf8"));
  changed.groups.moved[channels[1].id] = "custom-restored";
  changed.groups.custom.push({ id: "custom-restored", name: "From a backup" });
  changed.settings.mode = "timeline";
  // A browser with no my-groups.json takes the sorted list from the backup.
  if (wordsOnly) changed.groups.sorted = [{ id: "sorted-elsewhere", name: "Sorted elsewhere", channels: [channels[2].id] }];
  const other = path.join(output, "backup-changed.json");
  fs.writeFileSync(other, JSON.stringify(changed));

  await tab.getByLabel("Backup file").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await tab.getByText("That isn't a Front Row backup.").waitFor();
  await tab.getByLabel("Backup file").setInputFiles(other);
  await tab.getByText("Restoring replaces what's here now").waitFor();
  assert.deepEqual(await chips(), before, "changed before being asked to");
  await tab.screenshot({ path: path.join(output, "backup.png") });
  await tab.getByRole("button", { name: "Restore this backup" }).click();
  await tab.getByText("Restored.").waitFor();
  await page.waitForFunction(() => !document.documentElement.hasAttribute("ytsubs-groups"));
  await page.getByRole("button", { name: "Groups", exact: true }).click();
  await page.locator("#ytsubs .ytsubs-chips button", { hasText: "From a backup" }).waitFor();
  if (wordsOnly) await page.locator("#ytsubs .ytsubs-chips button", { hasText: "Sorted elsewhere" }).waitFor();

  await tab.getByRole("button", { name: "Undo" }).click();
  await tab.getByText("Put back as it was.").waitFor();
  await page.locator("#ytsubs .ytsubs-chips button", { hasText: "From a backup" }).waitFor({ state: "detached" });
  assert.deepEqual(await chips(), before);
  await tab.close();
});

await check("logs no errors of its own", async () => assert.deepEqual(errors, []));

await context.close();
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
