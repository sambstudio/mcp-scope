/** The words of the question a person answers before a call runs. */

type Args = Record<string, unknown>;

/** Characters that start a new line or turn text around, written out so a value can't pass for another line. */
const visible = (s: string) =>
  s.replace(/[\u2028\u2029\p{Bidi_Control}]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const MOST = 4; // arguments in the short part

/** One value on one line. A long one keeps its start and its end, since the end of a path is the part that matters. */
function short(value: unknown, START: number, END: number): { text: string; cut: boolean } {
  const isText = typeof value === "string";
  const chars = Array.from(isText ? value : (JSON.stringify(value) ?? "null"));
  // Count characters as they're shown: a new line takes two, "\\n", and some take six.
  const shown = chars.map((c) => (c === "`" ? "\\u0060" : visible(isText ? JSON.stringify(c).slice(1, -1) : c)));
  const quote = isText ? '"' : "";
  const take = (list: string[], room: number) => {
    let n = 0;
    while (n < list.length && (room -= list[n].length) >= 0) n++;
    return n;
  };
  const start = take(shown, START);
  const end = take(shown.slice(start).reverse(), END);
  if (start + end === shown.length) return { text: quote + shown.join("") + quote, cut: false };
  const ends = [shown.slice(0, start), shown.slice(shown.length - end)].map((part) => quote + part.join("") + quote);
  return { text: `${ends.join(" ... ")} (cut here, ${chars.length} characters)`, cut: true };
}

/**
 * What the person reads. Every app cuts a long question somewhere else, and not all of them let you scroll:
 * - Claude Code shows about three lines and folds the rest. So the first lines are the tool and its first arguments,
 *   the ones it requires, and a call that fits there is shown once.
 * - Codex's editor extension opens at the end and loses the top. So a long question ends with those lines again.
 * - Codex in the terminal loses the end. So the top of a long one says what the end has.
 * The short part has a fixed size, or a call with enough in it could push its own path off the screen. That's also why
 * arguments the tool doesn't list are only counted. Values are in code marks, because some apps format the message:
 * VS Code shows a link's label and hides its address.
 */
export function approvalQuestion(tool: string, args: Args, schema: { required?: string[]; properties?: object } = {}): string {
  const sent = Object.keys(args);
  const known = [...new Set([...(schema.required ?? []), ...Object.keys(schema.properties ?? {})])].filter((n) => Object.hasOwn(args, n));
  const picked = (known.length ? known : sent).slice(0, MOST);
  let whole = picked.length === sent.length;
  const lines = picked.map((n) => {
    const [name, value] = [short(n, 12, 12), short(args[n], 40, 60)];
    if (name.cut || value.cut) whole = false;
    return `${name.text}: ${value.text}`;
  });
  if (!sent.length) lines.push("no arguments");
  const top = [`Approve ${tool}?`, ...lines.map((l) => `\`${l}\``)];
  if (whole) return top.join("\n");

  if (sent.length > picked.length) top.push(`and ${sent.length - picked.length} more, below`);
  const all = visible(JSON.stringify(args, null, 2));
  const long = all.length > 300 || all.split("\n").length > 10;
  if (long) top.push(`It's long: ${all.length} characters. The end has these lines again. If you can't see that, pick No.`);
  const full = `${top.join("\n")}\n\nAll of it:\n\`\`\`json\n${all}\n\`\`\``;
  if (!long) return full;
  if (sent.length > picked.length) lines.push(`and ${sent.length - picked.length} more, above`);
  return `${full}\n\nThe same call in short:\n\`\`\`\nTool: ${tool}\n${lines.join("\n")}\n\`\`\`\nIf you can't see all of it above, pick No.`;
}

/** 300000 -> "5 minutes" */
export function howLong(ms: number): string {
  const [n, unit] = ms >= 60_000 ? [Math.round(ms / 6000) / 10, "minute"] : [Math.round(ms / 100) / 10, "second"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}
