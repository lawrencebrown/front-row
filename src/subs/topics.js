// Finds what the channels in a group have in common, and matches videos to topics
// by the words in their titles. Pure functions: no DOM, no storage.
(() => {
  // Words that turn up in titles on any subject.
  const FILLER = new Set(
    (
      "the and for with you your this that from how what why when who which are was were will can could should would has have had not but all any its it's " +
      "our out off over into than then them they their there here his her him she one two three first last next new old best worst better good bad great big small " +
      "get got make making made makes use using used does did doesn't don't didn't can't won't isn't i'm i've you're we're let's just more most less very really " +
      "ever never always every still only also too about after before without part episode official video videos live full short shorts trailer ft feat vs day days " +
      "week month year years time times hour hours minute minutes way ways thing things people world life go going gone come back up down like love want need know " +
      "think see look watch try tried trying find found show tell says said take took put give work works working actually everything nothing something someone " +
      "everyone nobody easy hard simple perfect ultimate amazing crazy insane secret real true truth finally again against between while where whole own same " +
      "different other another few many much little lot lots right left top guide tips tricks review explained introduction intro update question questions answer " +
      "ep pt vol season series channel subscribe youtube free start started stop stopped end ending build built inside behind story biggest cheap cheapest expensive " +
      "million thousand hundred ago now today tomorrow yesterday tonight morning night christmas holiday special mistake mistakes reason reasons happened happens " +
      "home man men woman women guy guys kids family friend friends years-old bought buy buying worth money cost costs under test tested testing hand hands black white faster speed session explain explains chapter problem problems ask asked asks expert experts impressions moments dramatic eat eating app apps recipe recipes cook cooks cooking building skills tool tools broken pro plus gets meets"
    ).split(" ")
  );

  const SMALL = new Set("the and for with you your this that from how what why when who which are was were will can not but all any its our out off over into than then".split(" "));

  const words = (title) => title.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || [];
  const useful = (word) => word.length > 2 && !FILLER.has(word) && !FILLER.has(word.replace(/'s$/, "")) && !/^\d/.test(word);
  const singular = (word) =>
    /^(?:movie|cookie|selfie|zombie)s$/.test(word)
      ? word.slice(0, -1)
      : word.length > 4 && word.endsWith("ies")
      ? `${word.slice(0, -3)}y`
      : word.length > 3 && /[^suei']s$/.test(word)
        ? word.slice(0, -1)
        : word;

  // Every useful word in a title, and every pair of neighbouring ones: term -> as written.
  function terms(title) {
    const list = words(title);
    const written = title.match(/[\p{L}\p{N}][\p{L}\p{N}'’‘-]*/gu) || [];
    const found = new Map();
    list.forEach((word, index) => {
      if (useful(word)) found.set(singular(word), written[index]);
      const next = list[index + 1];
      // "black" says little alone, but "black hole" is a subject.
      if (next && useful(next) && word.length > 2 && !/^\d/.test(word) && !SMALL.has(word)) {
        found.set(`${singular(word)} ${singular(next)}`, `${written[index]} ${written[index + 1]}`);
      }
    });
    return found;
  }

  function countTerms(channels) {
    const counts = new Map(); // term -> { channels, videos, written: Map(form -> times) }
    for (const channel of channels) {
      const own = new Set(words(channel.title).flatMap((word) => [singular(word), `${word}'s`]));
      const seen = new Set();
      for (const title of channel.videos) {
        for (const [term, form] of terms(title)) {
          if (term.split(" ").some((word) => own.has(word))) continue;
          if (!counts.has(term)) counts.set(term, { channels: 0, videos: 0, written: new Map() });
          const count = counts.get(term);
          count.videos++;
          count.written.set(form, (count.written.get(form) || 0) + 1);
          if (!seen.has(term)) count.channels++;
          seen.add(term);
        }
      }
    }
    return counts;
  }

  // The usual spelling, but not the shouting: "BMW" stays, "PIZZA" becomes "Pizza".
  function displayName({ written }) {
    const [form] = [...written].sort((a, b) => b[1] - a[1])[0];
    const calm = form.replace(/\p{Lu}{4,}/gu, (word) => word.toLowerCase());
    return /^\p{Ll}\p{Lu}/u.test(calm) ? calm : calm[0].toUpperCase() + calm.slice(1); // iPhone
  }

  // channels: [{ title, videos: [title] }] in the group; elsewhere: the same for the rest.
  // Returns [{ name, words }], the terms most particular to this group.
  function suggest({ channels, elsewhere, groupName }, limit = 12) {
    const inside = countTerms(channels);
    const outside = countTerms(elsewhere);
    const groupWords = new Set(words(groupName).map(singular));
    const minimum = channels.length === 1 ? 1 : Math.max(2, Math.ceil(channels.length * 0.15));

    const ranked = [...inside]
      .filter(([term, count]) => count.channels >= minimum && count.videos >= 5 && !groupWords.has(term))
      .map(([term, count]) => {
        const here = count.channels / channels.length;
        const there = ((outside.get(term)?.channels || 0) + 0.5) / (elsewhere.length + 1);
        const phrase = term.includes(" ") ? 1.4 : 1;
        return { term, count, score: here * Math.log(here / there) * Math.log(1 + count.videos) * phrase };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);

    const chosen = [];
    const overlaps = (one, two) =>
      one.split(" ").some((a) => two.split(" ").some((b) => a.startsWith(b) || b.startsWith(a)));
    for (let { term, count } of ranked) {
      if (chosen.length === limit) break;
      // If a word is mostly used in one phrase, the phrase is the topic.
      const phrase = ranked.find(
        (other) => other.term.includes(" ") && other.term.split(" ").includes(term) && other.count.videos >= count.videos / 2
      );
      if (phrase) ({ term, count } = phrase);
      // "sourdough" and "sourdough bread" would show nearly the same videos.
      if (!chosen.some((other) => overlaps(other.term, term))) chosen.push({ term, count });
    }
    return chosen.map(({ term, count }) => ({ name: displayName(count), words: [term] }));
  }

  // Returns a function scoring how much a list of titles sounds like this group, from 0
  // to 1. Used to tell similar channels from merely popular ones.
  function likeness({ channels, elsewhere }) {
    const inside = countTerms(channels);
    const outside = countTerms(elsewhere);
    const minimum = channels.length < 3 ? 1 : Math.max(2, Math.ceil(channels.length * 0.1));
    // A word used once says little, unless there are only a few titles to go by.
    const uses = channels.flatMap(({ videos }) => videos).length > 30 ? 2 : 1;

    // Words count by how many of the group's channels use them and how rare they are
    // elsewhere: "agent" says a lot about AI, "song" from two stray titles hardly anything.
    const weights = new Map();
    for (const [term, count] of inside) {
      const here = count.channels / channels.length;
      const there = ((outside.get(term)?.channels || 0) + 0.5) / (elsewhere.length + 1);
      if (count.channels >= minimum && count.videos >= uses && here / there >= 3) {
        weights.set(term, here * Math.log(here / there / 2));
      }
    }
    // A title is fully on subject when it has a word as telling as the group's tenth best.
    const strongest = [...weights.values()].sort((a, b) => b - a);
    const full = strongest[Math.min(10, strongest.length - 1)] || 1;

    return (titles) => {
      const used = new Map(); // term -> titles counted
      // A word in every title is often a slogan, so it only counts for a third of them.
      const limit = Math.max(1, titles.length * 0.34);
      let total = 0;
      for (const title of titles) {
        let sum = 0;
        for (const term of terms(title).keys()) {
          if (!weights.has(term)) continue;
          used.set(term, (used.get(term) || 0) + 1);
          if (used.get(term) <= limit) sum += weights.get(term);
        }
        total += Math.min(1, sum / full);
      }
      const variety = Math.min(1, used.size / Math.min(4, titles.length || 1));
      return (total / (titles.length || 1)) * variety;
    };
  }

  // Returns a function that guesses which group a channel belongs to from its titles, or
  // null when it's a close call. groups: [{ id, channels: [{ title, videos }] }]
  function guesser(groups) {
    const uses = new Map(); // term -> Map(groupId -> channels using it)
    for (const { id, channels } of groups) {
      for (const { title, videos } of channels) {
        for (const term of new Set([title, ...videos].flatMap((text) => [...terms(text).keys()]))) {
          if (!uses.has(term)) uses.set(term, new Map());
          uses.get(term).set(id, (uses.get(term).get(id) || 0) + 1);
        }
      }
    }
    const everyone = groups.reduce((total, { channels }) => total + channels.length, 0);
    const size = new Map(groups.map(({ id, channels }) => [id, channels.length]));
    return (titles) => {
      const scores = new Map();
      for (const term of new Set(titles.flatMap((title) => [...terms(title).keys()]))) {
        const counts = uses.get(term);
        if (!counts) continue;
        const all = [...counts.values()].reduce((total, count) => total + count, 0) / everyone;
        for (const [id, count] of counts) {
          const here = count / size.get(id);
          if (here > all) scores.set(id, (scores.get(id) || 0) + Math.log(here / all) * Math.sqrt(here));
        }
      }
      const [first, second] = [...scores].sort((a, b) => b[1] - a[1]);
      // A lead of 2 was right about four times in five on 366 hand-sorted channels.
      return first && first[1] - (second?.[1] || 0) >= 2 ? first[0] : null;
    };
  }

  // Returns a function scoring how alike a title is to a video. A title alone is easily
  // misread ("pit lane" isn't a "money pit"), so the video's tags and its channel's usual
  // subjects count too. commonness: term -> how many of everyone's channels use it.
  function comparer({ title, tags, channel }, commonness, everyone) {
    const name = new Set(words(channel.title).map(singular));
    const inTitle = new Set(terms(title).keys());
    const inTags = new Set(tags.flatMap((tag) => [...terms(tag).keys()]));
    const uses = new Map(); // term -> how often it appears in all of that
    for (const text of [title, ...tags, ...channel.videos]) {
      for (const term of terms(text).keys()) uses.set(term, (uses.get(term) || 0) + 1);
    }
    // "Grand" only ever comes with "Prix" here, so on its own it means nothing.
    const halves = new Set();
    for (const [phrase, count] of uses) {
      if (count < 2 || !phrase.includes(" ")) continue;
      for (const word of phrase.split(" ")) if (uses.get(word) <= count * 1.3) halves.add(word);
    }
    const usual = new Map(); // term -> the channel's videos that use it
    for (const video of channel.videos) {
      for (const term of terms(video).keys()) usual.set(term, (usual.get(term) || 0) + 1);
    }

    const weights = new Map();
    for (const term of new Set([...inTitle, ...inTags, ...usual.keys()])) {
      if (term.split(" ").some((word) => name.has(word))) continue;
      const often = usual.get(term) || 0;
      const weight =
        (halves.has(term) ? 0.2 : 1) *
        ((inTitle.has(term) ? 0.4 + (inTags.has(term) ? 0.6 : 0) + (often > 1 ? 0.3 : 0) : inTags.has(term) ? 0.3 : 0) +
        (often > 2 ? Math.min(1, (2 * often) / channel.videos.length) : 0));
      const rarity = Math.log((everyone + 1) / ((commonness.get(term) || 0) + 1));
      if (weight) weights.set(term, weight * rarity);
    }
    return (other) => {
      const found = [...terms(other).keys()];
      // Long titles match more by chance.
      return found.reduce((total, term) => total + (weights.get(term) || 0), 0) / Math.sqrt(4 + found.length);
    };
  }

  const commonness = (channels) => new Map([...countTerms(channels)].map(([term, count]) => [term, count.channels]));

  // Whole words, any case, allowing a plural ending. "mini" doesn't match "minimal".
  function matcher(list) {
    const escaped = list
      .map((word) => word.trim().toLowerCase())
      .filter(Boolean)
      .map((word) => {
        const base = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]").replace(/[\s-]+/g, "[\\s-]+");
        return /[a-z]y$/.test(word) ? `${base.slice(0, -1)}(?:y|ies)` : `${base}(?:['’]?s|es)?`;
      });
    if (!escaped.length) return () => false;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join("|")})(?![\\p{L}\\p{N}])`, "iu");
    return (title) => pattern.test(title);
  }

  const SMALL_WORDS = new Set("a an and are at be by do does for from how i in is it my of on or the to vs what when where which who why with you your".split(" "));

  // Tells whether a text has every word of a YouTube search, in any order.
  function searcher(query) {
    const all = query
      .toLowerCase()
      .replace(/["“”]/g, " ")
      .split(/\s+/)
      .filter((word) => /[\p{L}\p{N}]/u.test(word) && !/^(-|before:|after:)/.test(word));
    const main = all.filter((word) => !SMALL_WORDS.has(word));
    const words = main.length ? main : all;
    const tests = words.map((word) => {
      // These languages don't put spaces between words.
      if (/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u.test(word)) return (text) => text.toLowerCase().includes(word);
      const single = word.replace(/(?<=\p{L}{3})s$/u, "");
      return matcher([word, single]);
    });
    return (text) => tests.length > 0 && tests.every((test) => test(text));
  }

  // Finds a phrase in a transcript, even when it runs from one line into the next.
  // Returns Map(line index -> [[from, to]]) and how many times it was found.
  function findInLines(lines, phrase) {
    // Same length as the original, so positions still fit.
    const plain = (text) =>
      Array.from(text, (letter) => {
        const lower = letter.replace(/[’‘]/, "'").toLowerCase();
        return lower.length === letter.length ? lower : letter;
      }).join("");
    const wanted = plain(phrase.trim().replace(/\s+/g, " "));
    const ranges = new Map();
    if (!wanted) return { ranges, count: 0 };
    const starts = [];
    let all = "";
    for (const line of lines) {
      starts.push(all.length);
      all += `${plain(line)} `;
    }
    const found = [];
    for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + wanted.length)) found.push(at);
    // "the" shouldn't find "another". The middle of a word only counts when nothing else does,
    // for languages that join words together or don't put spaces between them.
    const starting = found.filter((at) => !/[\p{L}\p{N}]/u.test(all[at - 1] || ""));
    const matches = starting.length ? starting : found;
    let index = 0;
    for (const at of matches) {
      while (index + 1 < starts.length && starts[index + 1] <= at) index++;
      for (let line = index; line < lines.length && starts[line] < at + wanted.length; line++) {
        const from = Math.max(0, at - starts[line]);
        const to = Math.min(lines[line].length, at + wanted.length - starts[line]);
        if (to <= from) continue;
        if (!ranges.has(line)) ranges.set(line, []);
        ranges.get(line).push([from, to]);
      }
    }
    return { ranges, count: matches.length };
  }

  // "Bread: bread, sourdough" on each line -> [{ name, words }]. If the text has a code
  // block, only that is read, so the chat around it is ignored.
  function parse(text) {
    const topics = new Map();
    const block = text.match(/```[^\n]*\n([\s\S]*?)(?:```|$)/)?.[1] ?? text;
    for (const raw of block.split("\n")) {
      const line = raw.replace(/[*_`]/g, "").replace(/^\s*(?:[-•]|\d+[.)])\s+/, "").trim();
      const [, name, list] = line.match(/^([^:]{1,40}):\s*(.+)$/) || [];
      if (!name) continue;
      const found = list.split(",").map((word) => word.replace(/["“”]/g, "").trim()).filter((word) => word && word.length <= 40);
      const known = topics.get(name.toLowerCase());
      if (known) known.words.push(...found);
      else if (found.length) topics.set(name.toLowerCase(), { name: name.trim(), words: found });
    }
    return [...topics.values()];
  }

  const format = (topics) => topics.map(({ name, words: list }) => `${name}: ${list.join(", ")}`).join("\n");

  globalThis.YTSubsTopics = { suggest, likeness, guesser, comparer, commonness, matcher, searcher, findInLines, parse, format };
})();
