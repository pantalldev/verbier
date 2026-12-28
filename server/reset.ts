import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { home } from './projects.ts';

// Starts the demo shop again. Your own projects are left alone.
const busy = await fetch('http://127.0.0.1:4100/').then(
  () => true,
  () => false,
);
if (busy) {
  console.error('Stop Verbier first, then reset.');
  process.exit(1);
}
const shop = join(home, 'corner-shop');
if (existsSync(shop)) rmSync(shop, { recursive: true, force: true });
console.log('Reset. The demo shop starts fresh next time.');
