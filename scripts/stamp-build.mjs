// Stamps dist/build.json with when this build was made. A Claude Code session
// started from a later build makes an older running hub hand over to it.
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
writeFileSync('dist/build.json', `${JSON.stringify({ build: Date.now() })}\n`);
