import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Place = { read: string[]; write: string };
export type Command = { file: string; args: string[] };

const node = realpathSync(process.execPath);
// The Mac sandbox can't tell "this computer" from "the whole Wi-Fi" when an app starts listening, so this does.
const loopback = fileURLToPath(new URL('./loopback.cjs', import.meta.url));
/** Serves finished pages for projects that build some and have no server of their own. */
export const pages = fileURLToPath(new URL('./static.cjs', import.meta.url));
const quote = (path: string) => `"${realpathSync(path).replace(/(["\\])/g, '\\$1')}"`;

/** An app may read its own code and write to its own data folder. Nothing else: no internet, no home folder, no other ports. */
function macSandbox({ read, write }: Place): string {
  return `(version 1)
(deny default)
(allow process-fork) (allow process-exec) (allow sysctl-read) (allow mach-lookup) (allow ipc-posix-shm)
(allow signal (target same-sandbox))
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "/usr") (subpath "/bin") (subpath "/System") (subpath "/Library/Apple") (subpath "/private/etc") (subpath "/dev") (subpath "/private/var/db")
  (subpath ${quote(dirname(dirname(node)))}) (literal ${quote(loopback)}) (literal ${quote(pages)}) ${[...read, write].map((p) => `(subpath ${quote(p)})`).join(' ')})
(allow file-write* (subpath ${quote(write)}) (literal "/dev/null") (literal "/dev/dtracehelper"))
(allow network-bind (local ip "localhost:*")) (allow network-inbound (local ip "localhost:*"))`;
}

export const isolation = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? 'mac-sandbox' : 'none';

/** The one place that knows how apps are contained. A Docker version would slot in here. */
export function contain(args: string[], place: Place): Command {
  args = ['--require', loopback, ...args];
  mkdirSync(join(place.write, 'tmp'), { recursive: true });
  if (isolation === 'mac-sandbox')
    return { file: '/usr/bin/sandbox-exec', args: ['-p', macSandbox(place), node, ...args] };
  if (process.env.VERBIER_UNSAFE === 'yes') return { file: node, args };
  throw new Error(
    'There is no isolation on this system yet. Set VERBIER_UNSAFE=yes to run code you fully trust without it.',
  );
}
