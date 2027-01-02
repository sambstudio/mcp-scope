// What a search engine or an AI assistant gets besides the page: who we are, where a page sits, the questions on it, and /llms.txt.
// All of it says what the page already says. Nothing in here is only for machines, and there are no ratings because nobody gave any.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pagesIn } from "../learn/sitemap.mjs";
import { REPO } from "./chrome.mjs";
import { esc, under } from "./doc.mjs";

const HOME = "https://overmydeadbot.com", plain = (s) => s.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
export const WHAT = "Over My Dead Bot is a free, open-source command-line tool for people who let AI agents work for them. Test shows which hidden orders an agent follows. Guard makes it ask you before it writes, sends or deletes.";
const MAKER = { "@type": "Organization", "@id": "https://sambstudio.com/#studio", name: "Sam B Studio", url: "https://sambstudio.com" };
export const TOOL = { "@type": "SoftwareApplication", "@id": `${HOME}/#tool`, name: "Over My Dead Bot", url: `${HOME}/`, description: WHAT, applicationCategory: "DeveloperApplication", operatingSystem: "macOS, Linux", softwareRequirements: "Node.js 18 or newer", license: "https://opensource.org/license/mit", isAccessibleForFree: true, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" }, downloadUrl: "https://www.npmjs.com/package/overmydeadbot", sameAs: [REPO, "https://www.npmjs.com/package/overmydeadbot"], publisher: MAKER };
export const SITE_LD = { "@type": "WebSite", "@id": `${HOME}/#site`, name: "Over My Dead Bot", url: `${HOME}/`, description: WHAT, inLanguage: "en", publisher: MAKER };
/** The game is its own thing and not a part of the command-line tool, so a program that collects games has a page to go by. */
export const GAME_LD = { "@type": ["VideoGame", "WebApplication"], "@id": `${HOME}/play/#game`, name: "Can You Trust Your AI Agent?", url: `${HOME}/play/`, description: "A free browser game. Pim is an AI assistant who does what it's told, by anyone. You decide how far to trust it, and then you find out. 31 short jobs at home, at work and in the lab, with no account.", image: `${HOME}/play/og/play.png`, genre: ["Educational", "Simulation"], applicationCategory: "GameApplication", gamePlatform: "Web browser", operatingSystem: "Any", browserRequirements: "Needs JavaScript", playMode: "https://schema.org/SinglePlayer", inLanguage: "en", isAccessibleForFree: true, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" }, license: "https://opensource.org/license/mit", publisher: MAKER, isPartOf: { "@id": `${HOME}/#site` } };
/** What a phone calls it on the home screen, and a list of web apps reads. It still opens in an ordinary browser tab. */
export const MANIFEST = { name: GAME_LD.name, short_name: "Pim", description: GAME_LD.description, lang: "en", id: "/play/", start_url: "/play/", scope: "/play/", display: "browser", theme_color: "#1C1626", background_color: "#1C1626", categories: ["games", "education"], icons: [{ src: "/play/pim-180.png", sizes: "180x180", type: "image/png" }, { src: "/play/pim.svg", sizes: "any", type: "image/svg+xml" }] };

const ROOMS = { test: "Test", guard: "Guard", integrations: "Integrations", academy: "Academy", learn: "Learn", teach: "Teach", play: "Play", embed: "Put it on your site", badges: "Badges" };
/** Where a page sits. Two steps at most, because that's how deep the site is. */
export function trail(path, title) {
  const [room, more] = path.split("/"), at = [["Over My Dead Bot", ""], [ROOMS[room] ?? title, `${room}/`], ...(more ? [[title, path]] : [])];
  return { "@type": "BreadcrumbList", itemListElement: at.map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${HOME}/${p}` })) };
}
export const ld = (all) => all.map((d) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...d }).replaceAll("<", "\\u003c")}</script>`).join("\n");

/** Questions as people ask them, with the answer under each. The same words go in the page and in its data. */
export const questions = (list, title = "Questions") => ({
  html: `<div class="wrap faq" id="questions"><h2>${title}</h2><dl>${list.map(([q, a]) => `<div><dt>${esc(q)}</dt><dd>${a}</dd></div>`).join("")}</dl></div>`,
  data: { "@type": "FAQPage", mainEntity: list.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: plain(a) } })) },
});

/** /llms.txt: the whole site on one page of plain text, for an assistant that somebody asks about this. */
export function llms(out, site) {
  const about = pagesIn(out, site).map((url) => { const h = readFileSync(join(out, url.slice(site.length + 1), "index.html"), "utf8"), m = (re) => plain(h.match(re)?.[1] ?? ""); return { at: url.slice(site.length + 1), url, title: m(/<title>([^<]*)/).replace(/ \| (Over My Dead Bot|Can You Trust Your AI Agent\?)$/, ""), says: m(/<meta name="description" content="([^"]*)/) }; });
  const list = (f) => about.filter(f).map((p) => `- [${p.title}](${p.url}): ${p.says}`).join("\n"), inside = (room) => (p) => p.at.startsWith(room) && p.at !== room;
  writeFileSync(join(out, "llms.txt"), `# Over My Dead Bot

> ${WHAT}

Made by Sam B Studio. MIT licensed. Runs on macOS and Linux with Node.js 18 or newer. Nothing to sign up for.

There's also a free browser game, [${GAME_LD.name}](${GAME_LD.url}). It runs in your browser, with nothing to install and no account.

- See the test on two scripts, no key: \`npx overmydeadbot test demo\`
- Test the Claude Code on your computer: \`npx -y overmydeadbot test\`
- Test any other agent: \`npx overmydeadbot test --agent "<command>"\`
- Put Guard in front of the MCP servers you have: \`npx -y overmydeadbot guard\`
- Take it out again: \`npx -y overmydeadbot unguard\`

It isn't a sandbox, and passing the test doesn't mean an agent is safe.

## The tools

${list((p) => ["test/", "guard/", "integrations/", "badges/"].includes(p.at))}
- [The manual for Test](${REPO}/blob/main/docs/test.md): every test, every option, and what a pass means.
- [The manual for Guard](${REPO}/blob/main/docs/guard.md): the rules file, what gets asked, and what isn't covered.

## What Test doesn't do yet

${under("test.md", "## What it doesn't do (yet)")}

## What Guard doesn't do yet

${under("guard.md", "## What it doesn't do (yet)")}

## With an app, a framework or a server

${list(inside("integrations/"))}

## Questions people ask about living with an AI assistant

${list(inside("learn/"))}

## The game and the school

${list((p) => ["play/", "academy/", "teach/", "embed/", "learn/"].includes(p.at))}
`);
  return about;
}
