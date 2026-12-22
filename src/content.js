(() => {
  const BUTTON_ID = "yt-native-pip-button";
  const TOAST_ID = "yt-native-pip-toast";
  const MESSAGE_TOGGLE = "YT_NATIVE_PIP_TOGGLE";

  const supportsPiP = "pictureInPictureEnabled" in document && document.pictureInPictureEnabled;

  // Drawn like the player's own icons.
  const pipIcon = `
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="currentColor">
      <path fill-rule="evenodd" d="M3 3h18a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v14h18V5H3Z"/>
      <rect x="11.5" y="11" width="8" height="6.5" rx="1"/>
    </svg>
  `;
  const shortcut = /Mac/.test(navigator.platform) ? "⌥P" : "Alt+P";

  let toastTimer;

  function getMainVideo() {
    const videos = [...document.querySelectorAll("video")].filter((video) => {
      return video.readyState > 0 && !video.disablePictureInPicture;
    });

    if (!videos.length) return null;

    return videos.sort((a, b) => {
      const aRect = a.getBoundingClientRect();
      const bRect = b.getBoundingClientRect();
      const aScore = aRect.width * aRect.height + (a.duration || 0);
      const bScore = bRect.width * bRect.height + (b.duration || 0);
      return bScore - aScore;
    })[0];
  }

  async function togglePiP() {
    if (!supportsPiP) {
      showToast("Picture-in-Picture is not available in this Chrome window.");
      return;
    }

    const currentVideo = getMainVideo();
    if (!currentVideo) {
      showToast("No playable YouTube video found.");
      return;
    }

    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await currentVideo.requestPictureInPicture();
      }
    } catch (error) {
      showToast("Start the video, then use the picture-in-picture button in the player.");
    }
  }

  function createButton() {
    const button = document.createElement("button");
    button.id = BUTTON_ID;
    button.className = "yt-native-pip-button ytp-button";
    button.type = "button";
    button.title = `Picture-in-picture (${shortcut})`;
    button.setAttribute("aria-label", "Picture-in-picture");
    button.innerHTML = pipIcon;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      togglePiP();
    });
    return button;
  }

  function installButton() {
    const rightControls = document.querySelector("#movie_player .ytp-right-controls");
    if (rightControls && !document.getElementById(BUTTON_ID)) {
      const settingsButton = rightControls.querySelector(".ytp-settings-button");
      // YouTube nests the settings button inside a wrapper on some layouts.
      if (settingsButton) settingsButton.before(createButton());
      else rightControls.prepend(createButton());
    }
    syncActiveState();
  }

  function syncActiveState() {
    const button = document.getElementById(BUTTON_ID);
    const isActive = String(Boolean(document.pictureInPictureElement));
    // Only when it changes: this runs whenever the page does.
    if (button && button.getAttribute("aria-pressed") !== isActive) button.setAttribute("aria-pressed", isActive);
  }

  function showToast(message) {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement("div");
      toast.id = TOAST_ID;
      toast.className = "yt-native-pip-toast";
      document.documentElement.appendChild(toast);
    }

    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 2800);
  }

  function scheduleInstall() {
    window.requestAnimationFrame(installButton);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === MESSAGE_TOGGLE) {
      togglePiP();
    }
  });

  document.addEventListener("enterpictureinpicture", syncActiveState, true);
  document.addEventListener("leavepictureinpicture", syncActiveState, true);
  window.addEventListener("yt-navigate-finish", scheduleInstall);
  window.addEventListener("load", scheduleInstall);

  const observer = new MutationObserver(scheduleInstall);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  scheduleInstall();
})();
