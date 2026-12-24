import { execFileSync } from 'node:child_process';

export default function setup({ config }) {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: config.env.DATABASE_URL }, stdio: 'pipe' });
}
