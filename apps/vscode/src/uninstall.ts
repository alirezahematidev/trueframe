import { join } from 'node:path';
import { findClaude } from '@trueframe/platform/claude';
import { forget } from './claude.ts';

// The editor runs this after the extension was removed for good.
forget(join(__dirname, '..'), findClaude(), process.env).catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
