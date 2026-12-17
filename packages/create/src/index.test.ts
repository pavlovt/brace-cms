import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('makes the first git commit, with its whole message', () => {
	const dir = mkdtempSync(join(tmpdir(), 'create-brace-cms-'));
	const env = {
		...process.env,
		GIT_AUTHOR_NAME: 'Test',
		GIT_AUTHOR_EMAIL: 'test@example.com',
		GIT_COMMITTER_NAME: 'Test',
		GIT_COMMITTER_EMAIL: 'test@example.com',
	};
	try {
		const cli = fileURLToPath(new URL('./index.ts', import.meta.url));
		const result = spawnSync(process.execPath, [cli, join(dir, 'site'), '--yes', '--no-install'], {
			env,
			encoding: 'utf8',
		});
		expect(result.status, result.stderr).toBe(0);
		const log = spawnSync('git', ['log', '--format=%s'], { cwd: join(dir, 'site'), encoding: 'utf8' });
		expect(log.stdout.trim(), result.stderr).toBe('Start a brace-cms project');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
