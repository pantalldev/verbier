import { random } from './seed.ts';

/** Pretend shoppers for the demo. Unlike the recording, some UK shoppers leave the postcode blank. */
export class Traffic {
  on = false;
  #timer: NodeJS.Timeout | undefined;
  #r = random(Date.now());
  #port: () => number;
  #pages: string[] | undefined;
  constructor(port: () => number, pages?: string[]) {
    this.#port = port;
    this.#pages = pages;
  }

  set(on: boolean) {
    this.on = on;
    clearInterval(this.#timer);
    if (on) this.#timer = setInterval(() => void this.visit(), this.#pages ? 100 : 25);
  }

  async visit(): Promise<{ status: number; version: string | null }> {
    const r = this.#r;
    const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    const headers = { cookie: `visitor=v${Math.floor(r() * 5000)}` };
    const url = `http://127.0.0.1:${this.#port()}`;
    try {
      let res: Response;
      if (this.#pages) res = await fetch(url + pick(this.#pages), { headers });
      else if (r() < 0.3) res = await fetch(url + pick(['/', '/products']), { headers });
      else {
        const country = pick(['US', 'US', 'GB', 'GB', 'DE']);
        const body: Record<string, unknown> = {
          items: [{ sku: pick(['mug', 'lamp', 'chair', 'desk']), qty: 1 + Math.floor(r() * 2) }],
          country,
        };
        if (country === 'GB' && r() > 0.4) body.postcode = pick(['SW1A 1AA', 'IV2 3BW', 'EH1 1YZ']);
        res = await fetch(url + (r() < 0.2 ? '/orders' : '/quote'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
      }
      await res.arrayBuffer();
      return { status: res.status, version: res.headers.get('x-verbier-version') };
    } catch {
      return { status: 0, version: null };
    }
  }
}
