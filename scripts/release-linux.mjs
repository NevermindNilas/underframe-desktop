// Add the Linux build to a release made by release.mjs (docs/releasing.md): builds the AppImage on Linux and uploads it
// with latest-linux.yml (what installed AppImages update from) to the draft v<version>, and adds its checksum to
// SHA256SUMS.txt and the notes. The draft must exist and have been made from this commit; nothing is published.
//
//   npm run release:linux [-- --dry-run]

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const { owner, repo } = pkg.build.publish.find(p => p.provider === 'github');
const dryRun = process.argv.includes('--dry-run');
const version = pkg.version;
const tag = `v${version}`;
const appImage = `Underframe-Desktop-${version}-x86_64.AppImage`;
const gh = ['--repo', `${owner}/${repo}`];

function run(cmd, args, { inherit = false } = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? r.error?.message ?? '').trim() };
}

function stop(text) {
  console.error(text);
  process.exit(1);
}

const problems = [];
if (process.platform !== 'linux') problems.push('The AppImage is built on Linux.');
if (run('git', ['status', '--porcelain']).out) problems.push('The working tree has uncommitted changes.');
const head = run('git', ['rev-parse', 'HEAD']).out;
const release = run('gh', ['release', 'view', tag, ...gh, '--json', 'isDraft,targetCommitish,body']);
let body = '';
if (!release.ok) problems.push(`No release ${tag}: make the draft first with npm run release (${release.err}).`);
else {
  const r = JSON.parse(release.out);
  body = r.body;
  if (!r.isDraft) problems.push(`${tag} is already published.`);
  if (r.targetCommitish !== head) problems.push(`The draft was made from ${r.targetCommitish}, not from HEAD (${head}).`);
}

console.log(`Linux build for ${tag} of ${owner}/${repo}${dryRun ? ' (dry run)' : ''}: ${appImage}, latest-linux.yml, SHA256SUMS.txt`);
for (const p of problems) console.log(`${dryRun ? 'Would stop' : 'Stopped'}: ${p}`);
if (dryRun || problems.length) process.exit(problems.length ? 1 : 0);

if (!run('npm', ['run', 'dist:linux', '--', '--publish', 'never'], { inherit: true }).ok) stop('The build failed.');
const latest = path.join(dist, 'latest-linux.yml');
if (!existsSync(path.join(dist, appImage)) || !existsSync(latest)) stop(`Missing dist/${appImage} or dist/latest-linux.yml after the build.`);
const yml = readFileSync(latest, 'utf8');
if (!yml.includes(`version: ${version}`) || !yml.includes(`path: ${appImage}`)) stop(`dist/latest-linux.yml does not describe ${appImage}.`);

// The draft's checksums, with the AppImage's added (or replaced, on a second run).
const sumsFile = path.join(dist, 'SHA256SUMS.txt');
if (!run('gh', ['release', 'download', tag, ...gh, '--pattern', 'SHA256SUMS.txt', '--dir', dist, '--clobber']).ok) stop("Couldn't download the draft's SHA256SUMS.txt.");
const before = readFileSync(sumsFile, 'utf8');
const line = `${createHash('sha256').update(readFileSync(path.join(dist, appImage))).digest('hex')}  ${appImage}`;
const sums = [...before.split('\n').filter(l => l.trim() && !l.endsWith(appImage)), line].join('\n') + '\n';
writeFileSync(sumsFile, sums, 'utf8');
if (!run('gh', ['release', 'upload', tag, ...gh, '--clobber', path.join(dist, appImage), latest, sumsFile], { inherit: true }).ok) stop('The upload failed.');
const text = body.replaceAll('\r\n', '\n');
if (text.includes(before.trim())) {
  const notes = path.join(dist, 'release-notes.md');
  writeFileSync(notes, text.replace(before.trim(), sums.trim()), 'utf8');
  if (!run('gh', ['release', 'edit', tag, ...gh, '--notes-file', notes]).ok) console.warn("Couldn't update the checksums in the notes: edit them on GitHub.");
} else console.warn('The notes do not list the checksums as released: add the AppImage by hand if you want it there.');
console.log(`Added ${appImage} to the draft ${tag}. Review and publish it on GitHub.`);
