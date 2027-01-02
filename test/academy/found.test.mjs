// A program that collects browser games, or a search engine, should see a game at /play/ and not a security tool.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../../academy/web/build.mjs";
import { GAME_LD, TOOL } from "../../academy/site/found.mjs";
import { loadMissions } from "../../academy/validate.mjs";

const { course, missions } = loadMissions(), SITE = "https://overmydeadbot.com";
const out = mkdtempSync(join(tmpdir(), "omdb-found-test-"));
after(() => rmSync(out, { recursive: true, force: true }));
build(out);
const read = (f) => readFileSync(join(out, f), "utf8"), one = (html, re) => html.match(re)?.[1];
const data = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(([, x]) => JSON.parse(x));
const pages = readdirSync(join(out, "play"), { recursive: true }).filter((f) => f.endsWith("index.html")).map((f) => `play/${f}`);

test("/play/ says it's a game in the words, the data and the picture's own text", () => {
  const html = read("play/index.html"), about = one(html, /<meta name="description" content="([^"]+)"/);
  assert.match(about, /^A free browser game/);
  assert.equal(one(html, /property="og:description" content="([^"]+)"/), about);
  assert.match(one(html, /property="og:image:alt" content="([^"]+)"/), /game/i);
  assert.equal(one(html, /rel="canonical" href="([^"]+)"/), `${SITE}/play/`);
  for (const word of [/prompt injection/i, /\bMCP\b/, /command.line/i, /test demo/]) assert.doesNotMatch(html, word);
});

test("the data describes the game, names nobody's rating, and agrees with the game itself", () => {
  const all = data(read("play/index.html")), game = all.find((d) => [d["@type"]].flat().includes("VideoGame"));
  assert.ok(game, "a VideoGame"); assert.equal(all.filter((d) => [d["@type"]].flat().includes("SoftwareApplication")).length, 0, "the tool isn't described on the game's page");
  assert.equal(game.name, course.title); assert.equal(game.url, `${SITE}/play/`); assert.equal(game.applicationCategory, "GameApplication");
  assert.equal(game.isAccessibleForFree, true); assert.equal(game.offers.price, "0");
  assert.equal(Number(one(game.description, /(\d+) short jobs/)), missions.length, "raise the number in found.mjs when a job comes in");
  assert.ok(!("aggregateRating" in game) && !("review" in game), "nobody gave any");
  assert.notEqual(GAME_LD["@id"], TOOL["@id"]);
  assert.ok(existsSync(join(out, game.image.slice(SITE.length + 1))));
});

test("the manifest is there, opens the game in a normal tab, and its pictures exist", () => {
  const m = JSON.parse(read("play/manifest.webmanifest"));
  assert.ok(m.categories.includes("games")); assert.equal(m.name, course.title); assert.equal(m.display, "browser");
  assert.ok(existsSync(join(out, m.start_url, "index.html")) && m.start_url.startsWith(m.scope));
  for (const i of m.icons) assert.ok(existsSync(join(out, i.src)), i.src);
  for (const p of pages) assert.equal(read(p).split('rel="manifest" href="/play/manifest.webmanifest"').length, 2, p);
  for (const p of ["guard/index.html", "test/index.html", "academy/index.html", "embed/weekly/index.html"]) assert.doesNotMatch(read(p), /rel="manifest"/, `${p} isn't the game`);
});

test("it's in the sitemap and in llms.txt as a game of its own", () => {
  assert.ok(read("sitemap.xml").includes(`<loc>${SITE}/play/</loc>`));
  const list = read("llms.txt");
  assert.ok(list.includes(`There's also a free browser game, [${course.title}](${SITE}/play/)`));
  assert.ok(list.includes(`- [${course.title}](${SITE}/play/): A free browser game`));
});

test("every page of the game that search may show has its own title, a description, an address and a picture that's there", () => {
  const titles = new Map();
  for (const p of pages) {
    const html = read(p); if (html.includes('content="noindex"') || p.endsWith("done/index.html")) continue;
    const title = one(html, /<title>([^<]+)</), about = one(html, /<meta name="description" content="([^"]+)"/);
    assert.ok(!titles.has(title), `${p} has the title of ${titles.get(title)}`); titles.set(title, p);
    assert.ok(about.length >= 40 && about.length <= 175, `${p}: the description is ${about.length}`);
    assert.equal(one(html, /rel="canonical" href="([^"]+)"/), `${SITE}/${p.replace("index.html", "")}`, p);
    assert.ok(existsSync(join(out, one(html, /og:image" content="https:\/\/overmydeadbot\.com\/([^"]+)/))), `${p}: its picture`);
    assert.ok(data(html).length, `${p}: no data`);
  }
  assert.ok(titles.size >= missions.length + course.worlds.length, `${titles.size}`);
});
