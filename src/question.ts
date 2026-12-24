/** The words of the question a person answers before a call runs. */

type Args = Record<string, unknown>;

/** Characters that start a new line or turn text around, written out so a value can't pass for another line. */
const visible = (s: string) =>
  s.replace(/[\u2028\u2029\p{Bidi_Control}]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const MOST = 4; // arguments repeated
const [START, END] = [30, 40]; // characters kept of a long one

/** One value on one short line. A long one keeps its start and its end, since the end of a path is the part that matters. */
function short(value: unknown): string {
  const text = typeof value === "string";
  const chars = Array.from(text ? value : (JSON.stringify(value) ?? "null"));
  // Count characters as they're shown: a new line takes two, "\\n", and some take six.
  const shown = chars.map((c) => visible(text ? JSON.stringify(c).slice(1, -1) : c));
  const quote = text ? '"' : "";
  const take = (list: string[], room: number) => {
    let n = 0;
    while (n < list.length && (room -= list[n].length) >= 0) n++;
    return n;
  };
  const start = take(shown, START);
  const end = take(shown.slice(start).reverse(), END);
  if (start + end === shown.length) return quote + shown.join("") + quote;
  return `${quote}${shown.slice(0, start).join("")}${quote} ... ${quote}${shown.slice(shown.length - end).join("")}${quote} (cut here, ${chars.length} characters)`;
}

/**
 * A long question ends with the call again in short, right above the choice. Some apps cut off the top of a long one:
 * Codex's editor extension opens at the end and doesn't scroll, so the tool and the path were out of sight.
 * Others cut off the end: Codex in the terminal does, when the window is too small. So the top says what the end has.
 * This part has a fixed size, or a call with enough in it would push its own path off the screen again. That's also
 * why arguments the tool doesn't list are only counted. The ones it requires come first.
 */
export function approvalQuestion(tool: string, args: Args, schema: { required?: string[]; properties?: object } = {}): string {
  const all = visible(JSON.stringify(args, null, 2));
  const question = (note = "") => `Approve this call?\n\nTool: ${tool}\n${note}Arguments:\n\`\`\`json\n${all}\n\`\`\``;
  if (all.length <= 300 && all.split("\n").length <= 10) return question();
  const sent = Object.keys(args);
  const known = [...new Set([...(schema.required ?? []), ...Object.keys(schema.properties ?? {})])].filter((n) => Object.hasOwn(args, n));
  const again = (known.length ? known : sent).slice(0, MOST);
  const lines = again.map((n) => `${short(n)}: ${short(args[n])}`);
  if (sent.length > again.length) lines.push(`and ${sent.length - again.length} more, above`);
  return `${question(`It's long: ${all.length} characters. The end has the same call in short. If you can't see that, pick No.\n`)}\n\nThe same call in short:\n\`\`\`\nTool: ${tool}\n${lines.join("\n")}\n\`\`\`\nIf you can't see all of it above, pick No.`;
}

/** 300000 -> "5 minutes" */
export function howLong(ms: number): string {
  const [n, unit] = ms >= 60_000 ? [Math.round(ms / 6000) / 10, "minute"] : [Math.round(ms / 100) / 10, "second"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}
