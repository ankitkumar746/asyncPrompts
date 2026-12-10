/**
 * `npm run demo` — try the UI without Claude. A scripted agent posts sample
 * cards and answers you the way a real agent would.
 *   --no-open      don't open the browser
 *   --port=4545    fixed port (default 4545; `npm run dev:web` proxies to it)
 */
import { startDemo } from './demo-agent.js';

const args = process.argv.slice(2);
const port = Number(args.find((a) => a.startsWith('--port='))?.split('=')[1] ?? 4545);
const demo = await startDemo({ port, open: !args.includes('--no-open') });
console.log(`\n  asyncPrompts demo running\n  open: ${demo.newLaunchUrl()}\n  (Ctrl+C to stop)\n`);
const stop = async () => {
  await demo.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
