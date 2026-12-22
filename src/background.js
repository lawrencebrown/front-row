chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-pip") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("https://www.youtube.com/")) return;

  chrome.tabs.sendMessage(tab.id, { type: "YT_NATIVE_PIP_TOGGLE" }).catch(() => {
    // The content script may not be available on non-watch YouTube surfaces yet.
  });
});

// my-groups.json is an optional, hand-sorted list of channels. Content scripts
// can't read the extension's own files, so they ask for it here.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "YT_SUBS_GET_MY_GROUPS") return;
  fetch(chrome.runtime.getURL("my-groups.json"))
    .then((response) => response.json())
    .then(({ groups }) => sendResponse(groups))
    .catch(() => sendResponse(null));
  return true; // The answer comes later.
});
