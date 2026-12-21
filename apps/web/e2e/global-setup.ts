import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** Migrates and empties the kit tables in earnkit_test (the script refuses any other DB). */
export default function globalSetup() {
  if (process.env.KIT_E2E_BASE_URL) return;
  execFileSync('npx', ['tsx', join(__dirname, 'reset-db.mts')], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5432/earnkit_test' },
  });
}
