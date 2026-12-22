// Turns your choices into a file and back. Nothing here is what you've watched: that and
// everything read from YouTube is left out, and is read again when it's needed.
(() => {
  const FORMAT = "front-row-backup";
  const VERSION = 1;

  // name -> [when never changed, the other choice]
  const SETTINGS = {
    home: ["today", "youtube"],
    mode: ["groups", "timeline"],
    watch: ["groups", "youtube"],
    search: ["groups", "youtube"],
    page: ["best", "youtube"],
    view: ["best", "latest"],
    shops: ["hide", "show"],
    comments: ["closed", "open"],
  };
  const CHOICES = ["overrides", "customGroups", "layout", "sorted", "topics", "dismissed", "kept"];
  const KEYS = [...CHOICES, ...Object.keys(SETTINGS)].map((key) => `subs.${key}`);

  // stored: from chrome.storage. myGroups: from my-groups.json, or null.
  function make(stored, myGroups, now = new Date()) {
    const get = (key) => stored[`subs.${key}`];
    const sorted = myGroups?.map(({ id, name, channels }) => ({ id, name, channels: Object.keys(channels) }));
    return {
      format: FORMAT,
      version: VERSION,
      saved: now.toISOString(),
      groups: { sorted: sorted || get("sorted") || null, layout: get("layout") || null, custom: get("customGroups") || [], moved: get("overrides") || {} },
      topics: get("topics") || {},
      dismissed: get("dismissed") || {},
      kept: get("kept") || {},
      settings: Object.fromEntries(Object.entries(SETTINGS).map(([name, [usual]]) => [name, get(name) || usual])),
    };
  }

  const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const isText = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 200;
  const isChannel = (id) => /^UC[\w-]{22}$/.test(id);
  const entries = (value, keep) => Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter(keep));
  const list = (value) => (Array.isArray(value) ? value : []);

  // Returns { stored } to put in chrome.storage, or { problem } to show. Only takes what it
  // recognises, as the file could have been changed or be something else entirely.
  function read(text) {
    let file;
    try {
      file = JSON.parse(text);
    } catch {}
    if (!isObject(file) || file.format !== FORMAT || !isObject(file.groups)) return { problem: "That isn't a Front Row backup." };
    if (!(file.version <= VERSION)) return { problem: "That backup is from a newer version. Update Front Row first." };

    const named = (value) => list(value).filter((group) => isObject(group) && isText(group.id) && isText(group.name));
    const withChannels = (value) =>
      Array.isArray(value) ? named(value).map(({ id, name, channels }) => ({ id, name, channels: list(channels).filter(isChannel) })) : null;
    const choices = {
      sorted: withChannels(file.groups.sorted),
      layout: withChannels(file.groups.layout),
      customGroups: named(file.groups.custom).map(({ id, name }) => ({ id, name })),
      overrides: entries(file.groups.moved, ([id, group]) => isChannel(id) && isText(group)),
      topics: Object.fromEntries(
        Object.entries(isObject(file.topics) ? file.topics : {})
          .filter(([, topics]) => Array.isArray(topics))
          .map(([group, topics]) => [
            group,
            topics.filter((topic) => isObject(topic) && isText(topic.name)).map(({ name, words }) => ({ name, words: list(words).filter(isText) })),
          ])
      ),
      dismissed: entries(file.dismissed, ([id, at]) => isChannel(id) && Number.isFinite(at)),
      kept: entries(file.kept, ([id, at]) => isChannel(id) && Number.isFinite(at)),
    };
    const settings = Object.entries(SETTINGS).map(([name, options]) => [name, options.includes(file.settings?.[name]) ? file.settings[name] : options[0]]);
    return {
      saved: Date.parse(file.saved) || null,
      stored: Object.fromEntries([...Object.entries(choices), ...settings].map(([key, value]) => [`subs.${key}`, value])),
    };
  }

  // What's in a backup, or in this browser now, in a few numbers.
  function count(stored) {
    const get = (key) => stored[`subs.${key}`];
    const base = get("layout") || get("sorted") || [];
    return {
      groups: new Set([...base, ...(get("customGroups") || [])].map(({ id }) => id)).size,
      channels: new Set([...base.flatMap(({ channels }) => channels), ...Object.keys(get("overrides") || {})]).size,
      topics: Object.keys(get("topics") || {}).length,
      dismissed: Object.keys(get("dismissed") || {}).length,
      kept: Object.keys(get("kept") || {}).length,
    };
  }

  globalThis.YTSubsBackup = { KEYS, CHOICES, make, read, count };
})();
