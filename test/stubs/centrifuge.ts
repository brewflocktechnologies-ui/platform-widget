// Stands in for `centrifuge` in the tests: no test opens a real connection (the live module is given a fake client,
// see test/live.test.ts). It records how the panel's default factory builds the real client, and lets a test push
// an event through `emit` (a publication, say) as the server would.
export class Centrifuge {
  static readonly created: { endpoint: string; options: unknown; client: Centrifuge }[] = [];
  connected = false;
  listeners = new Map<string, ((context: unknown) => void)[]>();
  constructor(endpoint: string, options: unknown) {
    Centrifuge.created.push({ endpoint, options, client: this });
  }
  on(event: string, listener: (context: unknown) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  emit(event: string, context?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(context);
  }
  connect(): void {
    this.connected = true;
  }
  disconnect(): void {
    this.connected = false;
  }
  setToken(): void {}
}
