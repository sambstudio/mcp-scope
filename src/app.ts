import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { ClientCapabilities, JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

/**
 * The app's side of the connection. The app's first message says whether it can ask a person,
 * and the server has to hear the same. So this reads that message before the server starts,
 * and hands over everything it held once both sides are ready.
 */
export class AppTransport implements Transport {
  onmessage?: Transport["onmessage"];
  onclose?: () => void;
  onerror?: (error: Error) => void;
  #stdio = new StdioServerTransport();
  #held: JSONRPCMessage[] | undefined = [];

  /** What the app says it can do. Nothing, if there's no app: a person at a terminal, or closed input. */
  async capabilities(): Promise<ClientCapabilities> {
    const said = new Promise<ClientCapabilities>((ok) => {
      this.#stdio.onmessage = (m) => {
        if (this.#held) this.#held.push(m);
        else this.onmessage?.(m);
        if ("method" in m && m.method === "initialize") ok((m.params?.capabilities as ClientCapabilities) ?? {});
      };
      process.stdin.once("end", () => ok({}));
      if (process.stdin.isTTY) ok({});
    });
    this.#stdio.onclose = () => this.onclose?.();
    this.#stdio.onerror = (err) => this.onerror?.(err);
    await this.#stdio.start();
    return said;
  }

  async start() {
    const held = this.#held ?? [];
    this.#held = undefined;
    for (const m of held) this.onmessage?.(m);
  }

  send(message: JSONRPCMessage) {
    return this.#stdio.send(message);
  }

  close() {
    return this.#stdio.close();
  }
}
