// The game on somebody else's page: small, quiet, and with nothing in it that looks around or phones home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { after } from "node:test";
import { build } from "../../academy/web/build.mjs";
import { frameCode, letterCode, listenCode, LOOKS, SANDBOX, SITE, SIZES } from "../../academy/web/embed-code.mjs";
import { headersFor, RULES } from "../../academy/web/embed-headers.mjs";
import { frameFiles, MOVING, needed, POLICY } from "../../academy/web/embed-pages.mjs";
import { loadMissions } from "../../academy/validate.mjs";

const { course, missions } = loadMissions();
const out = mkdtempSync(join(tmpdir(), "omdb-embed-test-"));
after(() => rmSync(out, { recursive: true, force: true }));
build(out, { counts: true });
const read = (f) => readFileSync(join(out, f), "utf8");
const names = [...MOVING.map((m) => m.id), ...course.worlds.map((w) => w.id), ...missions.map((m) => m.id)];
const scripts = readdirSync(join(out, "embed"), { recursive: true }).filter((f) => f.endsWith(".mjs") && !/embed-(publish|code)/.test(f)).map((f) => `embed/${f}`);

test("a frame for every job, and for the ones that change by themselves", () => {
  assert.equal(missions.length, 31);
  for (const id of names) {
    const html = read(`embed/${id}/index.html`);
    assert.match(html, /<meta name="robots" content="noindex">/);
    const real = html.match(/<link rel="canonical" href="https:\/\/overmydeadbot\.com(\/[^"]+)"/)[1];
    assert.ok(existsSync(join(out, real, "index.html")), `${id}: ${real}`);
    assert.ok(html.includes(`content="${POLICY}"`) && html.includes(`data-embed="${id}"`));
    assert.match(html, /<footer class="by"><a href="\/play\/" target="_blank" rel="noopener noreferrer">Can You Trust Your AI Agent\?/);
    // Counting, fonts and pictures from other sites have no way in
    for (const [, src] of html.matchAll(/<(?:script|link)[^>]*(?:src|href)="([^"]+)"/g)) assert.ok(/^\/embed\//.test(src) || src === `${SITE}${real}`, `${id} loads ${src}`);
  }
});

test("the job of the week changes inside the frame, so the code on somebody's page never has to", () => {
  const html = read("embed/weekly/index.html");
  for (const m of missions) assert.ok(!html.includes(m.title) && !html.includes(`/${m.id}`), `the page names ${m.id}, and next week that's wrong`);
  for (const m of missions) assert.ok(!frameCode({ what: MOVING[0] }).includes(m.id), m.id);
  assert.match(read("embed/web/embed-pick.mjs"), /weekly\(list/);
});

test("every file it loads is there, and has everything that's asked of it", () => {
  for (const f of scripts) for (const [, what, from] of read(f).matchAll(/^import ([^"]*?)(?: from )?"([^"]+)"/gm)) {
    const at = posix.join(posix.dirname(f), from);
    assert.ok(existsSync(join(out, at)), `${f} needs ${at}`);
    const text = read(at), gives = new Set([...text.matchAll(/^export (?:async )?(?:const|let|function\*?|class) (\w+)/gm)].map((m) => m[1]));
    for (const [, line] of text.matchAll(/^export (?:const|let) (.+)$/gm)) for (const [, n] of line.matchAll(/(?:^|, )(\w+) = /g)) gives.add(n);
    for (const [, list] of text.matchAll(/export \{([^}]*)\}/g)) for (const x of list.split(",")) gives.add(x.trim().split(/ as /).at(-1));
    for (const x of what.match(/\{([^}]*)\}/)?.[1].split(",") ?? []) { const n = x.trim().split(/ as /)[0]; assert.ok(!n || gives.has(n), `${f} wants ${n} from ${at}. If the frame doesn't need it, embed-quiet.mjs can stand in for it`); }
  }
});

test("nothing in it looks at the page around it, listens to it, or sends anything", () => {
  let told = 0;
  for (const f of scripts) {
    const code = read(f).replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    assert.doesNotMatch(code, /document\.referrer|ancestorOrigins|parent\.(?!postMessage)|\btop\.location|frameElement|["']message["']|onmessage/, f);
    assert.doesNotMatch(code, /\bfetch\(|sendBeacon|XMLHttpRequest|WebSocket|EventSource|document\.cookie/, f);
    told += [...code.matchAll(/postMessage\(/g)].length;
    for (const [, u] of code.matchAll(/["'`](https?:\/\/[^"'`]+)/g)) assert.match(u, /^https:\/\/(overmydeadbot\.com|github\.com\/overmydeadbot)/, `${f}: ${u}`);
  }
  assert.equal(told, 1, "one message to the page, and that's all");
  const line = read("embed/web/embed.mjs").match(/const size = .*/)[0];
  assert.match(line, /postMessage\(\{ type: "overmydeadbot:height", height: \(last = height\) \}, "\*"\)/);
  assert.match(line, /const height = innerWidth > 760 \? \d+ : innerWidth < 420 \? \d+ : \d+;/, "the height only depends on the width, so it says nothing about the player");
});

test("the policy in its head leaves no way out", () => {
  for (const rule of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "script-src 'self'"]) assert.ok(POLICY.includes(rule));
  assert.doesNotMatch(POLICY, /https?:|\*|unsafe-eval/);
});

test("it's less than half of the full game", () => {
  const size = (files) => files.reduce((n, f) => n + read(f).length, 0), all = readdirSync(join(out, "play"), { recursive: true }).filter((f) => /\.(mjs|css)$/.test(f) && !/site\.css|academy\.mjs|public\.mjs/.test(f)).map((f) => `play/${f}`);
  const frame = [...[...frameFiles({ "web/missions.mjs": "", "web/list.mjs": "" }).keys()].map((f) => `embed/${f}`), "embed/web/game.css", "embed/web/embed.css", "embed/web/jobs/one-garden-hose.mjs"];
  assert.ok(size(frame) < size(all) / 2, `${size(frame)} of ${size(all)}`);
  for (const f of frame) assert.doesNotMatch(f, /share-|posters|web\/(account|api|book|crew|deeds|share|medals|inspector|you)\.mjs/);
});

test("the code people copy", () => {
  assert.equal(SANDBOX, "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  for (const id of names) for (const size of Object.keys(SIZES)) for (const look of Object.keys(LOOKS)) {
    const code = frameCode({ what: { id, title: 'A "title" & more', play: `/play/${id}/` }, size, look });
    assert.match(code, new RegExp(`^<iframe src="https://overmydeadbot\\.com/embed/${id}/(\\?look=light)?" title="A &quot;title&quot; &amp; more \\| [^"]+" width="100%" height="\\d{3}" [^>]*referrerpolicy="no-referrer" sandbox="${SANDBOX}" allow=""><a href="https://overmydeadbot\\.com/play/${id}/">[^<]+</a></iframe>$`));
    assert.doesNotMatch(code, /<script/, "the frame works on its own");
  }
  const listen = listenCode();
  assert.ok(listen.includes('e.origin !== "https://overmydeadbot.com"') && listen.includes("f.contentWindow === e.source"));
});

test("a listener only takes a number, from the game, for the right frame", () => {
  const src = listenCode().replace(/<\/?script>/gi, ""), game = {}, other = {};
  const a = { contentWindow: game, style: {} }, b = { contentWindow: other, style: {} };
  let hear;
  new Function("addEventListener", "document", src)((_, f) => (hear = f), { querySelectorAll: () => [a, b] });
  const good = { type: "overmydeadbot:height", height: 760 };
  hear({ origin: "https://evil.example", source: game, data: good }); hear({ origin: SITE, source: game, data: null }); hear({ origin: SITE, source: game, data: { type: "x", height: 3 } });
  assert.deepEqual([a.style, b.style], [{}, {}]);
  hear({ origin: SITE, source: game, data: good }); assert.deepEqual([a.style.height, b.style.height], ["760px", undefined]);
  for (const [height, px] of [[1e9, "900px"], [1, "400px"], ["100vh;color:red", "720px"]]) { hear({ origin: SITE, source: game, data: { ...good, height } }); assert.equal(a.style.height, px); }
});

test("a newsletter gets a picture that's there, a link that's there, and plain words", () => {
  for (const m of missions) {
    const { html, text } = letterCode({ title: m.title, about: m.about, play: `/play/${m.id}/`, picture: `/play/og/${m.id}.png` });
    assert.doesNotMatch(html, /<iframe|<script|class=/);
    for (const [, u] of html.matchAll(/(?:href|src)="https:\/\/overmydeadbot\.com([^"]+)"/g)) assert.ok(existsSync(join(out, u)), u);
    assert.match(html, /alt="[^"]{20,}"/);
    assert.ok(text.endsWith(`${SITE}/play/${m.id}/`) && !/[<>]/.test(text));
  }
});

test("only /embed/ can be put in a frame by other sites", () => {
  const policy = (p, rules = RULES) => headersFor(rules, p)["content-security-policy"];
  for (const p of ["/", "/play/", "/play/weekly/", "/play/one-garden-hose/dare/perfect/", "/academy/", "/embed", "/embedded/", "/integrations/"]) assert.equal(policy(p), "frame-ancestors 'self'", p);
  for (const p of ["/embed/", "/embed/weekly/", "/embed/web/embed.mjs"]) assert.equal(policy(p), undefined, p);
  assert.equal(headersFor(RULES, "/embed/web/embed.mjs")["access-control-allow-origin"], "*");
  assert.equal(headersFor(RULES, "/play/web/app.mjs")["access-control-allow-origin"], undefined);
  // The order in the file doesn't matter to Cloudflare, the letters do. Without taking the first one off, both would count
  assert.equal(policy("/embed/weekly/", RULES.split(/(?=\/embed)/).reverse().join("")), undefined);
  assert.equal(headersFor("/*\n  X-A: 1\n/embed/*\n  X-A: 2\n", "/embed/x")["x-a"], "1, 2");
});

test("the page builder says what the _headers file is missing, and doesn't write it", () => {
  assert.match(needed(out), /frame-ancestors 'self'/);
  assert.ok(!existsSync(join(out, "_headers")));
  writeFileSync(join(out, "_headers"), `/me/\n  Cache-Control: no-store\n${RULES}`);
  assert.equal(needed(out), undefined);
  assert.ok(readFileSync(new URL("../../docs/embed.md", import.meta.url), "utf8").includes(RULES.trim()), "docs/embed.md has the same rules");
});

test("the page where you get the code works before its script does", () => {
  const html = read("embed/index.html");
  assert.ok(html.includes(frameCode({ what: MOVING[0] }).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")));
  assert.doesNotMatch(html, /name="robots" content="noindex"/);
  for (const id of names) assert.ok(html.includes(`<option value="${id}">`), id);
});
