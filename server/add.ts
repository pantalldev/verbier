import { mkdirSync } from 'node:fs';
import { add, home } from './projects.ts';

const [from, guide] = process.argv.slice(2);
if (!from) {
  console.error('Usage: npm run add -- <folder or git address> [folder with verbier.json and recording.json]');
  process.exit(1);
}
mkdirSync(home, { recursive: true });
console.log(`Added ${await add(from, guide)}. Restart Verbier to see it.`);
