interface InstallPrompt extends Event {
  prompt(): Promise<void>;
}

function instructions(): string {
  const agent = navigator.userAgent;
  const apple = /iPad|iPhone|iPod/.test(agent) || (agent.includes("Macintosh") && navigator.maxTouchPoints > 1);
  if (apple) return "Tap the Share button, then Add to Home Screen.";
  const safari = agent.includes("Safari") && !/Chrome|Chromium|Edg|Firefox/.test(agent);
  if (safari) return "In the menu bar, choose File, then Add to Dock.";
  return "Open your browser menu and choose Install or Add to Home screen.";
}

export function setUpInstall(button: HTMLElement, note: HTMLElement) {
  const installed = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  if (installed) return;
  button.hidden = false;
  let saved: InstallPrompt | null = null;
  addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    saved = event as InstallPrompt;
  });
  addEventListener("appinstalled", () => {
    button.hidden = true;
    note.hidden = true;
  });
  button.onclick = () => {
    if (saved) {
      saved.prompt().catch(() => {});
      saved = null;
      return;
    }
    note.textContent = instructions();
    note.hidden = false;
  };
}
