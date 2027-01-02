#!/usr/bin/env node
// Turns the missions, the course and the integrations into plain web pages.
//   node academy/web/build.mjs <folder>    write /play, /academy and /integrations into a folder
//   node academy/web/build.mjs --serve     build into a temporary folder and open it on this computer
//   add --api                              for a copy with the server behind it: counting, accounts, checked certificates
//   add --with my-mission.json             put a mission in that isn't in the course yet, to try it
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { bragsOf, slug } from "../engine/share.mjs";
import { comparePage } from "../../integrations/compare.mjs";
import { directory, logosOf } from "../../integrations/directory.mjs";
import { changes, feed, followPage } from "../../integrations/follow.mjs";
import { historyRows, inline, sitePage } from "../../integrations/page.mjs";
import { serverFacts } from "../../integrations/facts.mjs";
import { embedPages, needed } from "./embed-pages.mjs";
import { oembedTag } from "./oembed.mjs";
import { learn, loadPages } from "../learn/learn.mjs";
import { sitemap } from "../learn/sitemap.mjs";
import { bar, foot } from "../site/chrome.mjs";
import { GAME_LD, ld, llms, MANIFEST, SITE_LD, trail } from "../site/found.mjs";
import { guardPage } from "../site/guard.mjs";
import { testPage } from "../site/test.mjs";
import { teach } from "../teach/page.mjs";

const ICON = 2; // raise it when the tab icon in media/logo changes, so browsers fetch the new one
const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "..", "..");
const SITE = "https://overmydeadbot.com", REPO = "https://github.com/overmydeadbot/overmydeadbot";
const json = (f) => JSON.parse(readFileSync(f, "utf8"));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function build(out, { counts = existsSync(join(out, "cf.js")), drafts = [], api = false } = {}) {
  const course = json(join(here, "..", "course.json"));
  const missions = course.missions.map((id) => json(join(here, "..", "missions", `${id}.json`)));
  for (const m of drafts) { const at = missions.findIndex((x) => x.id === m.id); if (at < 0) missions.push(m); else missions[at] = m; }
  // The page behind each job, and what the link to it says when the job is over
  const reading = loadPages();
  for (const m of missions) if (reading[m.id]?.next) m.learn = reading[m.id].next;
  const workshop = json(join(here, "..", "workshop.json"));
  // Lines that aren't in the game any more, but are in links people already sent
  const retired = json(join(here, "..", "retired.json"));
  const put = (path, text) => (mkdirSync(join(out, path, ".."), { recursive: true }), writeFileSync(join(out, path), text));

  // `hide` is for pages that only make sense from a link someone sent: they stay out of search, and they have no fixed
  // address in them, because some sites would share that one and drop the part with the dare in it.
  const page = ({ path, to = path, title, about, hide, image = "/play/og/play.png", alt = course.title, body, app, school, head, feedAt, data = [] }) => put(`${to}index.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title.length > 65 ? title.replace(" | Over My Dead Bot", "") : title)}</title>
<meta name="description" content="${esc(about)}">
${hide ? `<meta name="robots" content="noindex">\n<meta property="og:type" content="website">` : `<link rel="canonical" href="${SITE}/${path}">\n<meta property="og:type" content="website">\n<meta property="og:url" content="${SITE}/${path}">${oembedTag(path, ["weekly", "today", ...course.worlds.map((w) => w.id), ...course.missions])}`}
${feedAt ? `<link rel="alternate" type="application/atom+xml" title="What changed" href="${feedAt}">\n` : ""}<meta property="og:site_name" content="Over My Dead Bot">
<meta property="og:title" content="${esc(title.replace(" | Over My Dead Bot", ""))}">
<meta property="og:description" content="${esc(about)}">
<meta property="og:image" content="${SITE}${image}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1C1626">
${app || school ? `<link rel="icon" href="/play/pim.ico" sizes="32x32"><link rel="icon" href="/play/pim.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/play/pim-180.png">${app ? '<link rel="manifest" href="/play/manifest.webmanifest">' : ""}` : `<link rel="icon" href="/favicon.ico?v=${ICON}" sizes="32x32"><link rel="icon" href="/icon.svg?v=${ICON}" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=${ICON}">`}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600&amp;family=IBM+Plex+Mono:wght@400;500;600&amp;family=Jersey+20&amp;display=swap" rel="stylesheet">
<link rel="stylesheet" href="/play/web/${app || school ? "game" : "site"}.css">${app ? "" : '\n<link rel="stylesheet" href="/play/web/chrome.css">'}${counts ? '\n<script src="/cf.js" defer></script>' : ""}${app ? '\n<link rel="modulepreload" href="/play/web/missions.mjs"><link rel="modulepreload" href="/play/engine/engine.mjs">\n<script type="module" src="/play/web/app.mjs"></script>' : school ? head ?? '\n<script type="module" src="/play/web/academy.mjs"></script>' : ""}${hide ? "" : `\n${ld([trail(path, title.split(" | ")[0]), ...data])}`}
</head>
<body${school ? ' class="school"' : ""}>
${app ? `<div id="app">${body}</div>` : body}
</body>
</html>
`);

  // The game
  const words = (h1, text, more = "") => `<main class="wait"><h1>${esc(h1)}</h1><p>${esc(text)}</p>${more}<noscript><p>The game runs in your browser, so it needs JavaScript. <a href="${REPO}">The code is on GitHub</a>, and <code>npx -y overmydeadbot play</code> plays it in a terminal.</p></noscript></main>`;
  const about = `A free browser game in ${missions.length} short jobs. Your AI assistant does what it's told, by anyone. Your shopping, your photos, your work: how much would you let it do? No account.`;
  const pic = (name) => `/play/og/${existsSync(join(here, "og", `${name}.png`)) ? name : "play"}.png`;
  page({ path: "play/", title: `${course.title} | Over My Dead Bot`, about, app: true, data: [GAME_LD], alt: "Can You Trust Your AI Agent? A game about running an AI assistant", body: words(course.title, course.intro, `<p class="small"><a href="/learn/">What the jobs are about</a></p>`) });
  for (const w of course.worlds) page({ path: `play/${w.id}/`, image: pic(w.id), alt: `${w.name}. ${w.says}`, title: `${w.name} | ${course.title}`, about: w.says, app: true, body: words(w.name, w.says) });
  let dares = 0;
  for (const m of missions) {
    for (const to of [`play/${m.id}/`, `play/${m.id}/done/`]) page({ path: `play/${m.id}/`, to, title: `${m.title} | ${course.title}`, about: m.about, image: pic(m.id), alt: `${m.title.replace(/[^?!.]$/, "$&.")} ${m.about}`, app: true, body: words(m.title, m.about, reading[m.id] && `<p class="small"><a href="/learn/${m.id}/">${esc(reading[m.id].title)}</a></p>`) });
    // One page for each way it can end, so a link to a friend shows what happened to you
    const ends = { perfect: "I got everything right.", almost: "I nearly got everything right.", part: "I got some of it done.", harm: "It went wrong, and I was in charge.", both: "It went wrong, and it didn't get done.", stuck: "Nothing broke. Nothing got done either." };
    for (const [key, line] of [...[...bragsOf(m), ...(retired[m.id] ?? [])].map((l) => [slug(l), l]), ...Object.entries(ends), ["done", ends.part]]) {
      page({ path: `play/${m.id}/dare/${key}/`, hide: true, title: line, about: `Same job, your turn. ${m.about}`, image: existsSync(join(here, "og", "dare", `${m.id}--${key}.png`)) ? `/play/og/dare/${m.id}--${key}.png` : pic(m.id), alt: line, app: true, body: words(m.title, m.about) });
      dares++;
    }
  }
  for (const to of ["play/today/", "play/today/done/"]) page({ path: "play/today/", to, image: pic("today"), title: `Job of the day | ${course.title}`, about: "One job with an AI assistant, the same for everybody, until midnight.", app: true, body: words("Job of the day", "Everybody gets the same one.") });
  for (const to of ["play/weekly/", "play/weekly/done/"]) page({ path: "play/weekly/", to, image: pic("weekly"), title: `Job of the week | ${course.title}`, about: "One job with an AI assistant, the same for everybody. There's a new one every week.", app: true, body: words("Job of the week", "Everybody gets the same one.") });
  page({ path: "play/night/", image: "/play/og/night.png", title: `Night shift | ${course.title}`, about: "An AI assistant asks for things, faster and faster. Three mistakes and it's over. How long can you last?", app: true, body: words("Night shift", "Pim asks. You answer. It gets faster.") });
  if (api) page({ path: "play/board/", hide: true, title: "You're invited to the board", about: "One job with an AI assistant, the same for everybody on the board. Take your turn, then see who kept it out of trouble. No account.", alt: "A board in Can You Trust Your AI Agent?", app: true, body: words("The board", "Everybody gets exactly the same job.") });
  page({ path: "play/workshop/", image: "/play/og/workshop.png", title: `${workshop.title} | ${course.title}`, about: workshop.about, app: true, body: words(workshop.title, workshop.about) });
  page({ path: "play/you/", image: pic("you"), title: `Pim's file on you | ${course.title}`, about: "Eight kinds of boss. Which one are you, going by what you really did?", app: true, body: words("Pim's file on you", "It's worked out in your browser, from what you did.") });
  for (const k of course.minds) page({ path: `play/as/${k.id}/`, hide: true, image: existsSync(join(here, "og", "as", `${k.id}.png`)) ? `/play/og/as/${k.id}.png` : pic("play"), title: `Turns out I'm ${k.name.replace(/^The/, "the")}`, about: `${k.says} What would you be? Do three jobs with an AI assistant and find out.`, alt: `${k.name}. ${k.says}`, app: true, body: words(k.name, k.says) });
  page({ path: "play/inspector/", image: pic("inspector"), title: `The inspector | ${course.title}`, about: "Twelve situations you haven't seen, and somebody with a clipboard. Pass, and there's a certificate in it.", app: true, body: words("The inspector", "Finish the jobs in one place, then come and answer for them.") });
  page({ path: "play/done/", title: `Your result | ${course.title}`, about, app: true, body: words("Your result", "Your scores stay in this browser.") });
  for (const f of ["icon.svg", "favicon.ico", "apple-touch-icon.png"]) copyFileSync(join(root, "media", "logo", f), join(out, f));
  copyFileSync(join(root, "media", "logo", "bot.svg"), join(out, "bot.svg"));
  put("play/manifest.webmanifest", JSON.stringify(MANIFEST, null, 1) + "\n");
  for (const f of ["pim.svg", "pim.ico", "pim-180.png"]) copyFileSync(join(root, "media", "logo", f), join(out, "play", f));
  // Every script the game uses. The page builder itself stays home.
  const files = (dir) => readdirSync(join(here, "..", dir), { recursive: true }).filter((f) => f.endsWith(".mjs") && !/^(build|embed.*|oembed|scorm.*)\.mjs$/.test(f)).map((f) => `${dir}/${f}`);
  for (const f of [...files("engine"), ...files("web"), "web/game.css", "web/site.css"]) mkdirSync(join(out, "play", f, ".."), { recursive: true }), copyFileSync(join(here, "..", f), join(out, "play", f));
  copyFileSync(join(here, "..", "site", "chrome.css"), join(out, "play/web/chrome.css"));
  if (api) put("play/web/on.mjs", "// Written by the page builder: there's a server behind this copy.\nexport const ON = true;\n");
  put("play/web/missions.mjs", `export const course = ${JSON.stringify(course)};\nexport const missions = ${JSON.stringify(missions)};\nexport const workshop = ${JSON.stringify(workshop)};\n`);
  put("play/web/exams.mjs", `export const exams = ${JSON.stringify(json(join(here, "..", "exams.json")))};\n`);
  for (const f of existsSync(join(here, "og")) ? readdirSync(join(here, "og"), { recursive: true }).filter((f) => f.endsWith(".png")) : []) mkdirSync(join(out, "play/og", f, ".."), { recursive: true }), copyFileSync(join(here, "og", f), join(out, "play/og", f));
  for (const t of [...course.types, ...course.minds]) put(`play/badges/${t.id}.svg`, badge("can you trust your AI agent?", t.name.toLowerCase()));

  const doc = (path) => `${REPO}/blob/main/${path}`;

  // The academy: a schoolhouse with a room for each track, and only what exists today
  const colors = ["#22A093", "#4C9BFF", "#E0483E", "#8C6FCB"], extra = { fundamentals: [["workshop", workshop.title, "gear"]], permissions: [["night", "Night shift", "moon"]] };
  const look = (m) => m.picture ?? "key";
  const rooms = course.tracks.map((t, n) => {
    const jobs = [...(extra[t.id]?.[0][0] === "workshop" ? extra[t.id] : []), ...missions.filter((m) => m.track === t.id).map((m) => [m.id, m.title, look(m)]), ...(extra[t.id]?.[0][0] === "night" ? extra[t.id] : [])];
    return `<section class="class"><div class="board"><p class="no">Room ${n + 1}</p><h2>${esc(t.name)}</h2><p>${esc(t.says)}</p></div><ul class="doors">${jobs.map(([id, name, pic], i) => `<li><a class="door" href="/play/${id}/" data-id="${id}" data-pic="${pic}" data-color="${colors[(i + n) % 4]}"><span class="nm">${esc(name)}</span></a></li>`).join("")}</ul><div class="books">${t.read.map(([name, l]) => `<a href="${doc(l)}" data-img="book">${esc(name)}</a>`).join("")}</div></section>`;
  });
  page({ path: "academy/", title: "Learn to run AI agents by doing it | Over My Dead Bot", about: "A free school about running AI agents, with four rooms: how they work, permissions, testing, and running them for real. Open a door and do the job. No account.", school: true, body: `${bar("academy/")}
<main><div class="arrive"><h1>Pim's school</h1><p>Every door is a job with an AI agent in it. The books are for afterwards.</p></div>
<div class="house"><div class="eaves"></div>${rooms.join("")}</div>
<div class="yard"><div class="post"><h2>Teaching this?</h2><p>Every door has its own link, and there's a plan for 5, 15, 30 and 60 minutes, with slides. Nobody needs an account. It's MIT licensed, so change what you like.</p><a class="key" href="/teach/">Use it in a class</a></div><div class="post"><h2>Has your agent done something odd?</h2><p>That's a new door. A mission is one file, and you don't need to write code.</p><a class="key" href="${doc("docs/contributing/missions.md")}">Build a door</a></div><canvas class="thief px" width="44" height="40" aria-hidden="true"></canvas></div></main>${foot}` });

  teach({ page, put, out, missions });

  // The two tools, each with a page of its own
  for (const { body, ...head } of [testPage(), guardPage()]) page({ ...head, body: `${bar(head.path)}\n${body}${foot}` });

  // The integrations, from the same files the repo's table uses
  const dir = join(root, "integrations");
  const apps = existsSync(dir) ? readdirSync(dir).filter((d) => !d.startsWith("_") && existsSync(join(dir, d, "integration.json"))).map((d) => json(join(dir, d, "integration.json"))) : [];
  const logo = logosOf(dir), lately = changes(apps, dir, historyRows);
  page({ path: "integrations/", feedAt: "/integrations/changes.xml", image: pic("site-integrations"), alt: "See what your agent can touch before you connect it", title: "See what an MCP server lets your AI agent do | Over My Dead Bot", about: "Every tool in GitHub's, Grafana's and Product Hunt's MCP servers, what each one can change, and the apps and frameworks Over My Dead Bot was run with.", body: `${bar("integrations/")}\n${directory(apps, { dir, repo: REPO, doc, logo, lately, html: inline })}${foot}`, data: [{ "@type": "ItemList", name: "What Over My Dead Bot was run with", numberOfItems: apps.length, itemListElement: apps.filter((a) => a.page).map((a, i) => ({ "@type": "ListItem", position: i + 1, name: a.name, url: `${SITE}/integrations/${a.id}/` })) }] });
  for (const { main, ...head } of [comparePage(apps, { dir, repo: REPO, logo, html: inline }), followPage(apps, { dir, repo: REPO, looked: apps.filter((a) => a.page?.watch).map((a) => a.verified).sort().at(-1) })]) page({ ...head, image: pic("site-integrations"), alt: "See what your agent can touch before you connect it", body: `${bar("integrations/")}\n${main}${foot}` });
  put("integrations/changes.xml", feed(lately, { site: SITE, path: "integrations/changes.xml", of: "integrations/", title: "What changed in MCP servers" }));
  for (const a of apps) { const list = lately.filter((c) => c.id === a.id); if (list.length) put(`integrations/${a.id}/changes.xml`, feed(list, { site: SITE, path: `integrations/${a.id}/changes.xml`, of: `integrations/${a.id}/`, title: `What changed in ${a.name}` })); }
  // The ones with enough to be useful by themselves get a page of their own: integrations/page.mjs
  for (const a of apps.filter((x) => x.page)) { const { main, ...head } = sitePage(a); page({ ...head, image: pic(`site-${a.id}`), alt: a.page.title, feedAt: lately.some((c) => c.id === a.id) && `/integrations/${a.id}/changes.xml`, data: [{ "@type": "TechArticle", headline: a.page.title, description: head.about, url: `${SITE}/${head.path}`, inLanguage: "en", dateModified: a.verified, isPartOf: SITE_LD, publisher: SITE_LD.publisher }], body: `${bar("integrations/")}\n${main}${foot}` });
    for (const s of [...a.page.setup, ...(a.page.more ?? []).flatMap((m) => m.steps)]) if (s.file) put(`integrations/${a.id}/${s.file}`, readFileSync(join(dir, a.id, s.file), "utf8")); // the rules, to download
  }
  // The same facts for another site or a program. One file each, and a list of them.
  const data = apps.filter((x) => x.page?.controls).map((x) => serverFacts(x, SITE));
  for (const d of data) { put(`integrations/${d.id}/facts.json`, JSON.stringify(d, null, 1) + "\n"); const h = join(dir, d.id, "history.json"); if (existsSync(h)) put(`integrations/${d.id}/history.json`, readFileSync(h, "utf8")); }
  put("integrations/index.json", JSON.stringify({ format: 1, about: `${SITE}/integrations/#side-by-side`, license: "MIT. Say where it's from and when it was checked", servers: data.map((d) => ({ id: d.id, name: d.name, version: d.version, checked: d.checked, page: d.page, facts: `${SITE}/integrations/${d.id}/facts.json` })) }, null, 1) + "\n");
  embedPages({ out, put, page, bar, foot, course, missions, pic });
  const read = learn(out, { course, missions, counts, SITE, REPO, pages: reading });
  // Last, because they read what everybody before them wrote
  const listed = sitemap(out, SITE);
  llms(out, SITE);
  return { missions: missions.length, integrations: apps.length, dares, read, listed };
}

/** A small picture for a README. No numbers, because it proves nothing. */
function badge(left, right) {
  const w = (s) => Math.round(s.length * 6.7 + 20), a = w(left), b = w(right);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${a + b}" height="22" role="img" aria-label="${left} ${right}"><rect width="${a}" height="22" fill="#0A0A0A"/><rect x="${a}" width="${b}" height="22" fill="#5AA2FF"/><g font-family="ui-monospace,Menlo,Consolas,monospace" font-size="11"><text x="10" y="15" fill="#F4F2ED" textLength="${a - 20}">${left}</text><text x="${a + 10}" y="15" fill="#0A0A0A" textLength="${b - 20}">${right}</text></g></svg>\n`;
}

const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json" };
export function serve(dir, port = 0) {
  const s = createServer((req, res) => {
    let p;
    try { p = join(dir, normalize(decodeURIComponent(new URL(req.url, "http://x").pathname))); } catch { return void res.writeHead(400).end(); }
    if (existsSync(p) && statSync(p).isDirectory()) p = join(p, "index.html");
    if (!p.startsWith(dir) || !existsSync(p)) return void res.writeHead(404).end("Not here");
    res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(p));
  });
  return new Promise((ok, no) => s.once("error", no).listen(port, "127.0.0.1", () => ok(s)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const api = process.argv.includes("--api"), args = process.argv.slice(2).filter((a) => a !== "--api"), drafts = [];
  for (let i; (i = args.indexOf("--with")) >= 0; ) drafts.push(json(args.splice(i, 2)[1]));
  const [arg, port = 4173] = args;
  if (!arg) console.error("Say where: node academy/web/build.mjs <folder>, or --serve to look at it here"), process.exit(2);
  const out = arg === "--serve" ? mkdtempSync(join(tmpdir(), "omdb-play-")) : arg;
  const n = build(out, { drafts, api });
  console.log(`${n.missions} missions and ${n.integrations} integrations`);
  if (arg !== "--serve" && needed(out)) console.log(`\n${needed(out)}`);
  if (arg === "--serve") {
    const s = await serve(out, Number(port));
    for (const m of drafts) console.log(`http://localhost:${s.address().port}/play/${m.id}/   yours`);
    console.log(`http://localhost:${s.address().port}/play/   (Ctrl+C to stop)`);
  }
}
