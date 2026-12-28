import type { Difference } from './compare.ts';
import type { Review } from './review.ts';
import type { Recorded } from './seed.ts';
import type { Untested } from './coverage.ts';

export type EnvName = 'staging' | 'prod';
export type Risk = 'low' | 'medium' | 'high' | 'irreversible';
export type Status =
  'queued' | 'checking' | 'ready' | 'failed' | 'sent_back' | 'fixing' | 'rolling' | 'live' | 'undone';
export type Step = { name: string; state: 'waiting' | 'running' | 'passed' | 'failed'; note: string };

export type Decision = {
  verdict: 'expected' | 'wrong';
  why?: string;
  /** Exactly what was on screen when this was decided. */
  saw: string;
};
/** A request that crashed a rollout. It is replayed against every later version. */
export type Lesson = Recorded & { from: string; title: string; at: number };

export type Report = {
  baseSha: string;
  sha: string;
  digest: string;
  replayed: number;
  same: number;
  differences: Difference[];
  measured: boolean;
  changedLines: number;
  lessons: number;
  /** Requests Claude wrote for this change, and how many had to be left out because the live version answers them differently each time. */
  aimed?: number;
  unsteady?: number;
  untested: Untested[];
  settings: string[];
  undo: { safe: boolean; note: string };
  files: string[];
  simpleOnly: boolean;
  careful: string[];
  testsEdited: string[];
};

export type Change = {
  id: string;
  title: string;
  says: string;
  author: string;
  head: string;
  status: Status;
  steps: Step[];
  risk: Risk | null;
  report: Report | null;
  decisions: Record<string, Decision>;
  note: string | null;
  problem: string | null;
  detail?: string | null;
  progress: string | null;
  attempts: number;
  updated: number;
  /** What Claude says it did, when it wrote this version. */
  wrote?: string | null;
  /** The pull request it came from. */
  pull?: {
    number: number;
    url: string;
    branch: string;
    closed?: true;
    /** The commit it became on the main branch. */
    merged?: string | null;
  };
  /** What reading the code turned up. */
  review?: Review;
  /** Claude is writing extra requests for it. */
  aiming?: boolean;
  /** Why the last attempt to write them failed. */
  aimFailed?: string;
};
export type Answer = { question: string; answer: string | null; failed?: boolean; at: number; head: string };
/** Two private copies running side by side on fresh data: what customers have now, and this change. */
export type Trial = { before: number; after: number; until: number };

/** Something standing between a change and an environment. */
export type Blocker = {
  gate: EnvName;
  kind:
    | 'failed'
    | 'decide'
    | 'wrong'
    | 'setting'
    | 'undo'
    | 'staging'
    | 'undone'
    | 'sent_back'
    | 'review'
    | 'edges'
    | 'finding';
  text: string;
  settings?: string[];
};

export type Release = { sha: string; digest: string; changeId: string | null; title: string };
export type EnvState = { live: Release; history: Release[]; rollout: null | (Release & { percent: number }) };
export type Event = {
  at: number;
  env: EnvName | null;
  change: string | null;
  tone: 'good' | 'bad' | 'plain';
  text: string;
};
