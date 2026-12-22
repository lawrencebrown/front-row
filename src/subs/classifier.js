// Sorts a channel into a group by scoring its name, keywords, description and
// recent video titles against a word list. Pure functions: no DOM, no storage.
(() => {
  // Words match whole words, case-insensitively. A trailing * matches any ending.
  const GROUPS = [
    { id: "food", name: "Food", words: "food* cook* recipe* chef* kitchen* restaurant* bake* baking bread pizza pasta sauce* cuisine eat eats eating eater dinner lunch breakfast coffee espresso steak burger* noodle* ramen sushi cheese bbq grill* dumpling* flavour* flavor* delicious" },
    { id: "cars", name: "Cars", words: "car cars automotive auto motoring supercar* ferrari porsche bmw audi mercedes lamborghini mclaren f1 formula grand\\sprix racing race\\scar drift* engine* turbo detailing garage motorsport* v8 v12 4x4 land\\srover tyre* tire* dyno classic\\scar* driver*" },
    { id: "ai", name: "AI", words: "ai a\\.i\\. artificial\\sintelligence llm* gpt* chatgpt openai claude anthropic agent agents agentic machine\\slearning neural deep\\slearning prompt* stable\\sdiffusion comfyui gemini codex n8n mcp" },
    { id: "code", name: "Code & Design", words: "coding code programming programmer* developer* software javascript typescript react python css html web\\sdev* webdev rust linux github api frontend backend figma ui ux user\\sinterface web\\sdesign computer\\sscience cybersecurity web\\sscraping" },
    { id: "home", name: "Home & Building", words: "diy carpent* plumber* plumbing plaster* handyman builder* building renovation* renovating extension home\\simprovement* drain* pressure\\swashing roofing concrete insulation decorating bathroom loft property electrician construction" },
    { id: "workshop", name: "Workshop & Restoration", words: "woodwork* woodworking wood joinery workshop restoration* restore* restoring blacksmith* forge* forging metalwork* machining machinist welding weld tool tools furniture handmade craft* lathe knife sharpen* rust rusty antique* lock\\spicking lockpick*" },
    { id: "inventors", name: "Inventors", words: "maker makers build builds invent* invention* gadgets prototype* 3d\\sprint* arduino raspberry\\spi electronics lego robot robots contraption* homemade diy\\selectronics motorized" },
    { id: "tech", name: "Tech", words: "tech gadget* smartphone* iphone android apple macbook mac laptop* headphone* camera* audio\\sgear hifi hi-fi review reviews unboxing setup pc keyboard* wearable* ipad samsung dongle* speakers" },
    { id: "science", name: "Science", words: "science scientist* scientific physics chemistry chemical biology math maths mathematics engineering engineer experiment* space nasa astronomy quantum robot robots robotics slow\\smotion laser* evolution planet education educational" },
    { id: "music", name: "Music", words: "music musician* dj djs techno house\\smusic ambient dub electronic\\smusic mix mixes mixtape boiler\\sroom synth* ableton producer* production\\stutorial* beats song songs album* guitar* piano drum* vinyl record\\slabel live\\sset rave radio modular remix mixing sampler sampling" },
    { id: "film", name: "Film & Video", words: "film films filmmaking filmmaker* cinema* movie movies screenplay screenwriting video\\sessay* director* editing cinematography hollywood documentary\\sfilm* premiere vfx visual\\seffects prop\\smaking film\\sreview* lens" },
    { id: "spaces", name: "Homes & Architecture", words: "architect* architecture interior* apartment* small\\sspace* tiny\\shome* home\\stour* house\\stour* houses design\\sstudio real\\sestate garden* landscape\\sdesign furniture\\sdesign residential" },
    { id: "art", name: "Art & Culture", words: "art arts artist* artwork* painting* painter* museum* gallery drawing draw manga illustration* sculpture auction* exhibition fashion photograph* watch\\scollect* watches watchmak* wristwatch* rolex horology" },
    { id: "news", name: "News & Politics", words: "news politics political journalism journalist* election* government parliament minister* war geopolit* investigat* democracy trump economy current\\saffairs brexit policy" },
    { id: "fitness", name: "Running & Health", words: "running runner* run runs marathon* ultramarathon* ultra trail\\srun* fitness workout* gym strength mobility knee* health healthy nutrition training exercise* crossfit climbing climber bouldering chiropract* spine hyrox shoe\\sreview* cycling bike*" },
    { id: "travel", name: "Travel & Outdoors", words: "travel* trip adventure* explore exploring hiking hike camping wilderness bushcraft survival outdoors nature backpack* expedition van\\slife vanlife off\\sgrid cabin island country countries destination* walking london train trains railway* tube underground flight* aviation village" },
    { id: "business", name: "Business & Money", words: "business* startup* founder* entrepreneur* marketing invest* finance* financial money stock\\smarket wealth mba saas revenue economics ceo sales leadership branding" },
    { id: "comedy", name: "Comedy & Podcasts", words: "comedy comedian* funny sketch* satire parody humour humor prank* jokes stand-up podcast podcasts celebrity interviews late\\snight taskmaster partridge" },
  ];

  const OTHER = { id: "other", name: "Everything else" };

  // How much one matching word counts, by where it was found, and the most that place can add.
  const WEIGHTS = { title: [5, 8], keywords: [2, 8], description: [2, 7], videos: [0.7, 7] };
  const MIN_SCORE = 2;

  const toPattern = (words) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${words
        .split(" ")
        .map((word) => word.replace(/\*$/, "[\\p{L}]*"))
        .join("|")})(?![\\p{L}\\p{N}])`,
      "giu"
    );

  const compiled = GROUPS.map((group) => ({ ...group, pattern: toPattern(group.words) }));

  function score(profile) {
    const fields = {
      title: profile.title || "",
      keywords: profile.keywords || "",
      // Links and hashtags are mostly sponsors and socials, not subject matter.
      description: (profile.description || "").replace(/https?:\/\/\S+|\S+@\S+/g, " "),
      videos: (profile.videos || []).join("\n"),
    };

    return compiled
      .map((group) => {
        let total = 0;
        for (const [field, [each, cap]] of Object.entries(WEIGHTS)) {
          const hits = fields[field].match(group.pattern);
          if (!hits) continue;
          // For prose, repeating one word says little; for video titles, repetition is the signal.
          const count = field === "videos" ? hits.length : new Set(hits.map((hit) => hit.toLowerCase())).size;
          total += Math.min(cap, count * each);
        }
        return { id: group.id, score: total };
      })
      .sort((a, b) => b.score - a.score);
  }

  function classify(profile) {
    const [best, second] = score(profile);
    if (best.score < MIN_SCORE) return { group: OTHER.id, confident: false };
    return { group: best.id, confident: best.score >= 5 && best.score - second.score >= 1.5 };
  }

  globalThis.YTSubsClassifier = {
    GROUPS: [...GROUPS.map(({ id, name }) => ({ id, name })), OTHER],
    OTHER: OTHER.id,
    classify,
    score,
  };
})();
