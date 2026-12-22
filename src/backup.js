// The page for saving a backup and restoring one.
(async () => {
  const Backup = globalThis.YTSubsBackup;
  const byId = (id) => document.getElementById(id);
  const [status, found, file] = ["status", "found", "file"].map(byId);
  const labels = { groups: "Groups", channels: "Channels you've sorted", topics: "Groups with your own topics", dismissed: "Channels marked not for me", kept: "Channels kept when tidying up" };

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  const myGroups = await fetch(chrome.runtime.getURL("my-groups.json"))
    .then((response) => response.json())
    .then(({ groups }) => groups)
    .catch(() => null);
  const current = async () => Backup.make(await chrome.storage.local.get(Backup.KEYS), myGroups);
  const countOf = (backup) => Backup.count(Backup.read(JSON.stringify(backup)).stored);
  const rows = (...counts) => Object.entries(labels).map(([key, label]) => el("li", {}, el("span", {}, label), ...counts.map((count) => el("span", {}, count[key].toLocaleString()))));

  async function showNow() {
    byId("now").replaceChildren(...rows(countOf(await current())));
  }

  // Open YouTube tabs keep their own copy, and read it again when they see "restored".
  async function put(stored) {
    await chrome.storage.local.set({ ...stored, "subs.restored": Date.now() });
    await showNow();
  }

  function clear() {
    found.hidden = true;
    file.value = "";
  }

  byId("save").addEventListener("click", async () => {
    const backup = await current();
    const day = new Date().toLocaleDateString("sv"); // 2026-12-22, in local time
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
    el("a", { href: url, download: `front-row-backup-${day}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  file.addEventListener("change", async () => {
    status.textContent = "";
    found.hidden = true;
    const [chosen] = file.files;
    if (!chosen) return;
    const { problem, stored, saved } = Backup.read(await chosen.text().catch(() => ""));
    if (problem) {
      file.value = "";
      status.textContent = problem;
      return;
    }
    const restore = el("button", { type: "button", className: "main" }, "Restore this backup");
    const cancel = el("button", { type: "button" }, "Cancel");
    cancel.addEventListener("click", clear);
    restore.addEventListener("click", async () => {
      restore.disabled = true;
      const { stored: before } = Backup.read(JSON.stringify(await current()));
      await put(stored);
      clear();
      const undo = el("button", { type: "button" }, "Undo");
      undo.addEventListener("click", async () => {
        await put(before);
        status.textContent = "Put back as it was.";
      });
      status.replaceChildren("Restored. Open YouTube tabs have been updated. ", undo);
    });
    const when = saved ? new Date(saved).toLocaleDateString(undefined, { dateStyle: "long" }) : "an unknown date";
    found.replaceChildren(
      el("p", {}, `Backup from ${when}. Restoring replaces what's here now.`),
      el("ul", {}, el("li", { className: "head" }, el("span", {}, ""), el("span", {}, "Now"), el("span", {}, "Backup")), ...rows(countOf(await current()), Backup.count(stored))),
      restore,
      cancel
    );
    found.hidden = false;
  });

  await showNow();
  document.body.dataset.ready = "true";
})();
