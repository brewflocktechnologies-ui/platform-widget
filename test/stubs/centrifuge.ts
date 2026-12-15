// Stands in for `centrifuge` in the tests: no test opens a real connection (the live module is given a fake client,
// see test/live.test.ts). It only records how the panel's default factory builds the real client.
export class Centrifuge {
  static readonly created: { endpoint: string; options: unknown; client: Centrifuge }[] = [];
  connected = false;
  constructor(endpoint: string, options: unknown) {
    Centrifuge.created.push({ endpoint, options, client: this });
  }
  on(): this {
    return this;
  }
  connect(): void {
    this.connected = true;
  }
  disconnect(): void {
    this.connected = false;
  }
  setToken(): void {}
}
