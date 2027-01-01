// The menu and the footer of every page outside the game. One place, so a new page can't end up with its own.
// The styles are in chrome.css, and every name in there starts with omdb- so it fits next to any other stylesheet.
export const REPO = "https://github.com/overmydeadbot/overmydeadbot";
const MENU = [["Test", "/test/"], ["Guard", "/guard/"], ["Integrations", "/integrations/"], ["Academy", "/academy/"]];
const MAP = [
  ["Tools", ["Test", "/test/"], ["Guard", "/guard/"], ["Integrations", "/integrations/"], ["Badge for your README", "/badges/"]],
  ["Learn", ["The game", "/play/"], ["Academy", "/academy/"], ["Questions people ask", "/learn/"]],
  ["Use it with people", ["For teachers", "/teach/"], ["Put it on your site", "/embed/"]],
  ["Who makes it", ["Sam B Studio", "https://sambstudio.com"], ["npm", "https://www.npmjs.com/package/overmydeadbot"], ["Tell me what got in the way", `${REPO}/issues/new?template=feedback.yml`]],
];
// Where to find us. The mark is from simple-icons (CC0) and belongs to GitHub.
const MARKS = {
  GitHub: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
};
const where = `<nav class="omdb-where" aria-label="Find us">${[["GitHub", REPO]].map(([n, h]) => `<a href="${h}"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="${MARKS[n]}"/></svg>${n}</a>`).join("")}</nav>`;
/** `at` is the page's own address, so the menu can show where you are. */
export const bar = (at = "") => `<header class="omdb-bar"><div><a class="omdb-home" href="/"><img src="/bot.svg" alt="" width="39" height="33"><span>over my dead bot</span></a><nav aria-label="Site">${MENU.map(([n, h]) => `<a href="${h}"${at.startsWith(h.slice(1)) ? ' aria-current="page"' : ""}>${n}</a>`).join("")}<a class="omdb-play" href="/play/">Play</a></nav></div></header>`;
export const map = `<nav class="omdb-map" aria-label="Everything">${MAP.map(([h, ...links]) => `<div><h3>${h}</h3>${links.map(([n, l]) => `<a href="${l}">${n}</a>`).join("")}</div>`).join("")}</nav>`;
export const foot = `<footer class="omdb-foot"><div><div class="omdb-sign"><img src="/bot.svg" alt="" width="78" height="66"><strong>Your bot. Your say.</strong>${where}</div>${map}<p class="omdb-free">Free and open source, MIT licensed.</p></div></footer>`;
