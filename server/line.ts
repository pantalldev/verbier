export type Stage = 'dev' | 'staging' | 'production';
export type Hop = Exclude<Stage, 'dev'>;
export type Version = { digest: string; commit: string; title: string; at: number };
export type Waiting = { commit: string; title: string };
/** A release that GitHub is checking. */
export type Moving = {
  number: number;
  url: string;
  to: Hop;
  title: string;
  state: 'checking' | 'passed' | 'failed';
  checks: { name: string; state: 'running' | 'passed' | 'failed' }[];
  wanted: boolean;
  back: boolean;
};
/** Where every version is, read from the repository that decides it. */
export type Release = {
  app: string;
  deploy: string;
  envs: Record<Stage, Version & { history: Version[]; settings: string[] }>;
  /** Merged, but not in dev yet. */
  building: null | { commit: string; title: string; state: 'building' | 'arriving' | 'failed' };
  /** How far each merged pull request has come, by the commit it became. */
  reached: Record<string, Stage>;
  moving: Moving[];
  waiting: Record<Hop, Waiting[]>;
  error?: string;
};
