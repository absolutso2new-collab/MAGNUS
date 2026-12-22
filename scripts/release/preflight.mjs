// R1: run before `npm run dist` for a build that goes to another person. Reads git only; changes nothing.
// Exit code 1 and the reasons if the tree is not clean. The commit it prints is the commit of the build.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPreflightProblems } from './rules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd: root }).trim();

const info = { porcelain: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8', cwd: root }), branch: git('rev-parse', '--abbrev-ref', 'HEAD'), head: git('rev-parse', '--short', 'HEAD') };
const problems = findPreflightProblems(info);
console.log(JSON.stringify({ branch: info.branch, commit: info.head, problems }, null, 2));
process.exit(problems.length === 0 ? 0 : 1);
