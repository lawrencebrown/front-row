# Front Row

A browser extension that rearranges YouTube around the channels you follow. It works in Chrome, Brave and other browsers based on Chromium.

**[Download Front Row](https://github.com/lawrencebrown/front-row/releases/latest/download/front-row.zip)**, then follow [the install steps](#install-it).

- **Home that ends**: 12 picks a day from your subscriptions instead of an endless feed.
- **Groups**: your subscriptions sorted by subject, each with its latest videos and its best of all time.
- **Why not try?**: channels you don't follow, similar to the ones you do, including small ones.
- **A calmer video page**: what's next comes from your channels, with chapters and a searchable transcript beside the video.
- **Search and channel pages** that start with what you're most likely to want.

Every part has a switch that brings YouTube's own version back.

![A channel page in Front Row: the latest videos, then the most watched, with topics to choose from](docs/channel-page.jpg)

## Install it

It isn't in the Chrome Web Store, so you load it yourself:

1. [Download front-row.zip](https://github.com/lawrencebrown/front-row/releases/latest/download/front-row.zip) and unzip it somewhere you'll keep it. If you delete or move that folder, the extension stops working and loses your groups.
2. Open `chrome://extensions` (`brave://extensions` in Brave) and turn on **Developer mode**.
3. Press **Load unpacked** and choose the folder that contains `manifest.json`.
4. Open [your subscriptions on YouTube](https://www.youtube.com/feed/subscriptions), signed in.

The first visit reads each of your channels once, which takes about half a minute for 370 channels. Groups are guessed from what each channel is about. To sort them your way, press **Sort with AI**: copy the prompt, paste it into an AI assistant such as Claude, ChatGPT or Gemini, tell it what you'd change or just say "do it", then paste its final answer back. Or move channels yourself with **Edit channels**.

To update, download it again, replace what's in the same folder, and press the reload arrow on the extensions page.

## Privacy

- There's no account, no analytics and no server. The extension only contacts YouTube and its picture servers.
- Your groups, choices and a record of the videos you've opened are stored in your browser and nowhere else.
- Your watch history and Watch Later list are read from YouTube when needed, and never saved.
- Lists only leave your browser if you copy them yourself, such as the **Sort with AI** prompt, which contains your channels' names, the start of their descriptions and a recent video title from each.

## Good to know

This is a personal project, and isn't made or endorsed by YouTube or Google. It relies on parts of YouTube that aren't documented, so a change there can break something here until it's fixed. It's written for YouTube in English.

# How each part works

## Home

`youtube.com` shows a short page for today instead of an endless feed:

- **Today's picks**: 12 videos from as many different groups as possible, alternating something from the last two days with an older standout. Never two from one channel, and nothing you've already watched. They're chosen once a day and stay put; ones you've opened fade.
- **Carry on watching**: videos you stopped partway through, read from your YouTube history each time and never saved by the extension.
- **Watch Later**: the start of your list, without videos you've finished or that are already under Carry on watching. Also read fresh each time and never saved.
- **Why not try?**: a small, a medium and a large channel you don't follow, from different groups. A channel isn't suggested here again for 30 days.
- The **YouTube** switch brings back YouTube's own Home. Without subscriptions, or signed out, you always get YouTube's own.

## The video page

YouTube's suggestions are replaced by videos from channels you follow, and then the list ends:

- **Up next**, beside the video, has up to 12 videos. It compares the video's title, tags and channel with videos from the same group, at most two per channel to start with. The large one at the top is what plays next. The menu switches group.
- **Chapters** replaces that list when the video has them: pictures you can jump to, with the one playing marked.
- **Transcript** is there when the video has captions. Search for a word or phrase and click a line to jump to it; press Enter for the first match. While you're not searching, it follows the video. It's only loaded when you open the tab, and it's as accurate as the video's captions.
- **The menu next to Subscribe** shows which group the channel is in and moves it to another, or a new one. For a channel you don't follow, you can choose before subscribing; it appears in that group once you subscribe.
- **Below the video** are two rows: more from this channel, and the group's new uploads.
- Shops are hidden, and comments stay closed until you press **Show comments**. A link to a particular comment still opens them. Both can be changed in the toolbar popup.
- For a channel you don't follow, the group is guessed from its titles. When that's not clear, all your subscriptions are used.
- Videos you open anywhere on YouTube are remembered in this browser, so they aren't suggested again.
- **Show YouTube's suggestions** brings the originals back. This also applies to autoplay and the end screen.

When a video ends, the Up next list takes the place of YouTube's end screen. If YouTube's autoplay switch is on, the first video you haven't opened plays after 8 seconds unless you cancel; if it's off, nothing plays by itself. Playlists carry on in their own order, and creators' own end cards stay.

## Channel pages

YouTube's heading, Subscribe button and tabs stay. The first tab shows the channel's best instead of its shelves:

- **Latest** is one row of recent videos. **See all** opens YouTube's own Videos tab.
- **Best of** has up to 100 of its most-watched long videos from any year. Ones you've already seen move to the end.
- **Topics** are found in the titles of its most-watched and newest videos, up to 200 in all.
- **Search this channel** covers everything it ever uploaded. Videos with your words come first, then others YouTube thinks might fit. It's sent without your cookies, so it doesn't go in your search history.
- **The menu next to Subscribe** puts the channel in a group, on every tab.
- The channel's trailer doesn't play by itself. A channel with nothing but Shorts gets YouTube's own page, and so do you with the **YouTube** switch.

A topic or search is kept in the address, so it's still there when you come back from a video.

## Search

Your channels come first, then everything else YouTube found, without Shorts, ads or rows such as "People also watched":

- **From your channels** looks through up to 10 of your channels that seem to fit, using the search on each channel's own page, so older videos are found too.
- **Pick a group** to search only that group's channels, all of them.
- **Uploaded** limits results to today, this week, this month or this year.
- Playlists, channels and spelling corrections are kept. For other filters, switch to **YouTube**.
- When YouTube shows a helpline, first aid or an information panel for a search, or finds nothing, you get its own page.

These searches of your channels are sent without your cookies, so they don't fill up your search history.

## Grouped subscriptions

- `youtube.com/feed/subscriptions` shows a row of recent videos per group (Food, Cars, AI and so on). Open a group to see everything in it, or filter it to one channel.
- The banner at the top features up to five new videos that are doing well for their channel: one per group on the main page, one per channel inside a group. Pick one from its thumbnails; nothing changes or plays by itself. Inside a group, a red ring marks channels that posted in the last day.
- Groups open on **Best of**: each channel's most-watched videos from any year, scored against what that channel usually gets. Every channel gets a turn before any gets a second, the mix changes daily, and videos you've opened move to the end. **Latest** shows recent uploads.
- **Topics** narrow a group to one subject, such as Bread or Coffee, across each channel's 100 most-watched videos as well as recent ones. They're found automatically from video titles. **Edit topics** lets you write your own, or gives you a prompt so an AI assistant can suggest them.
- **Why not try?** suggests channels you don't follow, from small to huge. It looks at what YouTube shows next to videos from the group's channels, keeps channels whose titles use the same words, and alternates between sizes. Each one is then checked against what YouTube shows next to its own videos, and left out if that is about something else or clearly fits another of your groups. Small ones rarely appear there, so it also searches YouTube for the group's topics and looks at videos with few views. A few are found in the background for the group you have open and, slowly, for up to six groups a day, so they're usually there straight away. Otherwise the first ones appear after a few seconds. The rest are added below. If YouTube refuses the searches, which it does for a while when a network sends many, they stop for an hour and small channels are looked for again the next day. Otherwise results are kept for 30 days; **Look for more** adds to them, and **Not for me** hides a channel for good. The related-video and search requests are sent without your cookies, so they don't affect your YouTube history.
- **Edit channels** moves a channel to another group or a new one. Your choices are kept and always win over the automatic grouping.
- **Sort with AI** gives you a prompt listing your channels. Paste it into any AI assistant, agree on the groups together, then paste its answer back. You see a preview first and can undo it. If the answer leaves channels out, you get a reply to send back. The prompt is kept short enough for free assistants, so with a few hundred channels each one gets less detail. The extension itself never contacts an AI service.
- **Tidy up** lists channels that haven't posted for a year, and ones where YouTube marks none of the newest 100 videos as watched. The first time, it reads one page per channel, about 35 seconds for 370 channels, and after that once a week while you use it. Only the numbers are saved, not which videos. Shorts and live streams don't count. **Keep** takes a channel off the list for good. It never unsubscribes: open the channel and use YouTube's own button, and the list follows.
- **Timeline** switches back to YouTube's own view.
- `my-groups.json` (optional, in the extension's folder) is a hand-sorted list of channels and can add groups of its own. It looks like `test/fixtures/my-groups.sample.json`. Git ignores it. Reload the page after editing it.
- Channels that aren't in it are grouped by a word list in `src/subs/classifier.js`, matched against each channel's name, keywords, description and recent video titles.
- Data comes only from youtube.com and is stored only in this browser. The first visit reads every channel once, which takes about half a minute for 370 channels.

## Toolbar popup

The extension's button in Chrome's toolbar lists your groups with what's new in each today, from what was last read. Click one to open it. **Settings** turns each part on or off, and open YouTube tabs follow straight away.

## Backup

**Settings → Back up or restore…** in the toolbar popup opens a page that saves your groups, moved channels, topics, "not for me" and "keep" choices and settings to one file, and restores them in any browser. You see what's in a file before restoring it, and can undo it until you close the page. The groups in `my-groups.json` are included, but where that file exists, it wins over the backup's copy.

Your subscriptions and anything you've watched or opened aren't in the file.

## Picture-in-picture

A button in the player's controls, or `Alt+P` (`⌥P`), floats the video above other apps in Chrome's own picture-in-picture window.

# Working on it

## Test it

`npm install`, then:

- `npm test` runs the extension in a hidden Chromium on the real YouTube site, signed out, with 8 sample channels.
- `npm run test:words` does the same without a `my-groups.json`.
- `npm run test:full` uses your own channels from `test/fixtures/local/channels.json` (not committed) and your `my-groups.json`.
- `npm run browser` opens a visible Chromium with the extension loaded.

Screenshots go to `test/output/`.

## Icon

Edit `icons/icon.svg`, then `npm run icons` draws the sizes Chrome needs.

## Package it

`npm run package` builds a zip for the Chrome Web Store in `dist/`. It contains only the files listed in `scripts/shipped.js`, so your `my-groups.json` and the tests stay out.

## Notes

Chrome requires Picture-in-Picture to be triggered from a user action. The player button is the most reliable way; the keyboard shortcut may depend on having clicked the page first.

## Licence

[MIT](LICENSE). You can use, change and share it, as long as you keep the copyright notice.
