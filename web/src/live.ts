import { useEffect, useState } from 'react';
import type { Answer, Blocker, Change, EnvName, EnvState, Event, Trial } from '../../server/types.ts';

export type Item = Change & { blockers: Blocker[] };
export type Env = EnvState & {
  port: number; running: boolean; settings: string[];
  tally: Record<'live' | 'next', { requests: number; errors: number }>;
  seconds: { at: number; live: number; next: number; errors: number }[];
};
export type State = { answers: Record<string, Answer[]>; trials: Record<string, Trial>; now: number; changes: Item[]; envs: Record<EnvName, Env>; events: Event[]; traffic: boolean; project: string; projects: { id: string; name: string }[]; isolation: string; lessons: { from: string; title: string; at: number; method: string; path: string }[] };
/** False when it was refused, and the new change's id when it made one. */
export type Act = (path: string, body?: unknown) => Promise<string | boolean>;

export function useLive(project: string) {
  const [state, setState] = useState<State | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const source = new EventSource(`/api/${encodeURIComponent(project)}/live`);
    source.onmessage = (e) => { setState(JSON.parse(e.data)); setConnected(true); };
    source.onerror = () => setConnected(false);
    return () => source.close();
  }, [project]);
  return { state, connected };
}

export async function post(path: string, body: unknown = {}): Promise<string | undefined> {
  const res = await fetch(`/api/${path}`, { method: 'POST', headers: { 'x-verbier': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const reply = await res.json();
  if (!res.ok) throw new Error(reply.error);
  return reply.id;
}
