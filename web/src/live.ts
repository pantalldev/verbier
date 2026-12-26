import { useEffect, useState } from 'react';
import type { Answer, Blocker, Change, EnvName, EnvState, Event, Trial } from '../../server/types.ts';

export type Item = Change & { blockers: Blocker[] };
export type Env = EnvState & {
  port: number; running: boolean; settings: string[];
  tally: Record<'live' | 'next', { requests: number; errors: number }>;
  seconds: { at: number; live: number; next: number; errors: number }[];
};
export type State = {
  /** Set when this is a recorded run: what can be asked for, and what was replied. */
  demo?: { requests: string[]; replies: Record<string, string> };
  answers: Record<string, Answer[]>; trials: Record<string, Trial>; now: number; changes: Item[]; envs: Record<EnvName, Env>; events: Event[]; traffic: boolean; project: string; projects: { id: string; name: string }[]; isolation: string; lessons: { from: string; title: string; at: number; method: string; path: string }[] };
/** False when it was refused, and the new change's id when it made one. */
export type Act = (path: string, body?: unknown) => Promise<string | boolean>;

/** Where the page gets its data: the local server, or a recorded run on the public site. */
export type Backend = {
  watch(project: string, show: (s: State) => void, lost: () => void): () => void;
  post(path: string, body?: unknown): Promise<string | undefined>;
  get(path: string): Promise<any>;
  /** The page of a recorded trial. The local server runs real ones instead. */
  trial?(id: string, side: 'before' | 'after'): string;
};

const server: Backend = {
  watch(project, show, lost) {
    const source = new EventSource(`/api/${encodeURIComponent(project)}/live`);
    source.onmessage = (e) => show(JSON.parse(e.data));
    source.onerror = lost;
    return () => source.close();
  },
  async post(path, body = {}) {
    const res = await fetch(`/api/${path}`, { method: 'POST', headers: { 'x-verbier': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const reply = await res.json();
    if (!res.ok) throw new Error(reply.error);
    return reply.id;
  },
  get: (path) => fetch(`/api/${path}`).then((r) => r.json()),
};
export let backend = server;
export const connect = (to: Backend) => { backend = to; };

export function useLive(project: string) {
  const [state, setState] = useState<State | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => backend.watch(project, (s) => { setState(s); setConnected(true); }, () => setConnected(false)), [project]);
  return { state, connected };
}
