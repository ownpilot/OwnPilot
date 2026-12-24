import { spawnSync } from 'node:child_process';

// Verify Turbo's resolved inputs, rather than trusting globs in turbo.json.
// A UI config or asset change must invalidate the production build cache.
const args = ['exec', 'turbo', 'run', 'build', '--filter=@ownpilot/ui', '--dry=json'];
const result =
  process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `pnpm ${args.join(' ')}`], {
        encoding: 'utf8',
        windowsHide: true,
      })
    : spawnSync('pnpm', args, { encoding: 'utf8' });
if (result.error || result.status !== 0) {
  throw result.error || new Error(`Turbo input inspection failed: ${result.stderr}`);
}
const report = JSON.parse(result.stdout);
const task = report.tasks.find((entry) => entry.taskId === '@ownpilot/ui#build');
if (!task?.inputs?.['src/App.tsx']) throw new Error('Invalid control: UI source input missing');
const required = [
  'vite.config.ts',
  'index.html',
  'tsconfig.node.json',
  'public/logo.svg',
  'public/ownpilot-logo.jpeg',
];
const missing = required.filter((file) => !(file in task.inputs));
if (!('packages/core/package.json' in report.globalCacheInputs.files)) {
  missing.push('shared version manifest: packages/core/package.json');
}
if (missing.length > 0) {
  console.error(`EXPECTED build inputs: ${required.join(', ')}`);
  console.error(`ACTUAL missing inputs: ${missing.join(', ')}`);
  process.exitCode = 1;
} else {
  console.log(
    `Build cache inputs verified: source control and ${required.length} configuration/assets`
  );
}
