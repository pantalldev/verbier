import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type Job = {
  folder: string;
  brief: string;
  rules: string;
  tools: string[];
  minutes: number;
  model?: string;
  effort?: 'high';
  stop?: AbortSignal;
  progress?: (line: string) => void;
};

/** Runs Claude in one folder with only the tools named: no shell, no web, no plugins. Returns the last thing it says. */
export const runClaude = ({
  folder,
  brief,
  rules,
  tools,
  minutes,
  model,
  effort,
  stop,
  progress,
}: Job): Promise<string> =>
  new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_)/.test(k)));
    const child = spawn(
      'claude',
      [
        '-p',
        '--tools',
        tools.join(),
        ...(tools.includes('Edit') ? ['--permission-mode', 'acceptEdits'] : []),
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--output-format',
        'stream-json',
        '--verbose',
        '--append-system-prompt',
        rules,
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--effort', effort] : []),
      ],
      {
        cwd: folder,
        env: env as NodeJS.ProcessEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        signal: stop,
        timeout: minutes * 60_000,
      },
    );
    let errors = '',
      outcome: { is_error?: boolean; result?: string } | undefined;
    child.stderr.on('data', (d) => (errors = (errors + d).slice(-1000)));
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event.type === 'result') outcome = event;
      for (const part of event.type === 'assistant' ? event.message.content : []) {
        const file = String(part.input?.file_path ?? '')
          .split('/')
          .pop();
        if (part.type === 'tool_use')
          progress?.(
            part.name === 'Read'
              ? `Reading ${file}`
              : part.name === 'Edit' || part.name === 'Write'
                ? `Editing ${file}`
                : 'Searching the code',
          );
      }
    });
    child.once('error', (err) =>
      reject(
        new Error(
          (err as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'The claude command isn’t installed on this computer.'
            : err.message,
        ),
      ),
    );
    child.once('close', (code) => {
      if (code === 0 && outcome && !outcome.is_error) resolve(outcome.result ?? '');
      else
        reject(new Error(outcome?.result || errors.trim().split('\n').at(-1) || 'Claude stopped before it finished.'));
    });
    child.stdin.on('error', () => {
      /* it exited early, which is reported above */
    });
    child.stdin.end(brief);
  });
