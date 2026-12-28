const pairs = (header: string) =>
  header
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p): [string, string] => {
      const at = p.indexOf('=');
      return at < 0 ? ['', p] : [p.slice(0, at), p.slice(at + 1)];
    });

/** One Set-Cookie header, taken apart. */
export function parse(line: string): { name: string; value: string; gone: boolean; rules: string } {
  const [[name, value], ...rest] = pairs(line).length ? pairs(line) : [['', ''] as [string, string]];
  const rules = rest.map(([k, v]): [string, string] => (k ? [k.toLowerCase(), v] : [v.toLowerCase(), '']));
  const get = (k: string) => rules.find(([n]) => n === k)?.[1];
  const age = get('max-age'),
    expires = get('expires');
  return {
    name,
    value,
    gone: age !== undefined ? Number(age) <= 0 : expires !== undefined && Date.parse(expires) <= Date.now(),
    // The date moves with the clock, so only that there is one matters.
    rules:
      rules
        .map(([k, v]) => (k === 'expires' ? 'expires' : v ? `${k}=${v}` : k))
        .sort()
        .join('; ') || 'no limits',
  };
}

/**
 * Lets recorded visitors come back. A recorded cookie belongs to a session that ended long ago, so the first time one
 * is seen it is matched to the newest cookie of that name this server has given out and nobody has used, and stays with it.
 */
export function visitors() {
  const unused = new Map<string, string[]>(),
    now = new Map<string, string | null>();
  const id = (name: string, recorded: string) => `${name}=${recorded}`;
  const header = (headers: Record<string, string> = {}) =>
    Object.keys(headers).find((k) => k.toLowerCase() === 'cookie');
  return {
    send(headers?: Record<string, string>): Record<string, string> | undefined {
      const key = header(headers);
      if (!headers || !key) return headers;
      const cookies = pairs(headers[key]).flatMap(([name, value]) => {
        if (!now.has(id(name, value))) {
          const given = unused.get(name)?.pop();
          if (given !== undefined) now.set(id(name, value), given);
        }
        const mine = now.has(id(name, value)) ? now.get(id(name, value)) : value;
        return mine === null ? [] : [name ? `${name}=${mine}` : String(mine)];
      });
      const { [key]: _, ...rest } = headers;
      return cookies.length ? { ...rest, [key]: cookies.join('; ') } : rest;
    },
    receive(headers: Record<string, string> | undefined, set: string[]) {
      const key = header(headers),
        sent = new Map(key ? pairs(headers![key]) : []);
      for (const { name, value, gone } of set.map(parse)) {
        const recorded = sent.get(name),
          before = recorded === undefined ? undefined : now.get(id(name, recorded));
        if (recorded !== undefined) now.set(id(name, recorded), gone ? null : value);
        if (!gone && value !== before) unused.set(name, [...(unused.get(name) ?? []), value]);
      }
    },
  };
}
