#!/usr/bin/env node
/**
 * n8n's own toolchain for this package, run in a directory outside the repository:
 *
 *   npm run lint         n8n-node lint (the linter n8n's review runs)
 *   npm run lint:fix     the same with --fix, the fixed sources copied back
 *   npm run build        n8n-node build: tsc and the icons, into dist/
 *   npm run release      on a machine: release-it bumps, tags and pushes (lint and build first);
 *                        in GitHub Actions: lint, build, npm publish with provenance
 *   prepublishOnly       refuses a bare `npm publish`, as n8n-node prerelease does
 *
 * Why outside: n8n-workflow, which the nodes compile against and which @n8n/node-cli brings,
 * pins zod 3.25.76 exactly, and zod 3 has a known vulnerability (GHSA-mrhx-c7xc-m3w5, fixed only
 * in zod 4). No lockfile in this repository may carry a known vulnerability, and n8n's linter
 * forbids an `overrides` field here, so the toolchain is installed at the versions below into
 * <tmpdir>/n8n-nodes-perly-pay-toolchain and never enters package-lock.json. The published
 * package is unchanged: it carries no dependency, and n8n supplies n8n-workflow at runtime.
 *
 * Move it back (devDependencies "@n8n/node-cli", n8n's scripts, no .npmrc) once n8n-workflow
 * allows zod 4: check with `npm view n8n-workflow peerDependencies`.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_CLI = '0.58.9';
const N8N_WORKFLOW = '2.49.7';
// What tsconfig's types: ['node'] reads; @n8n/node-cli brought it when it was a devDependency here.
const TYPES_NODE = '18.19.130';

const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = join(tmpdir(), 'n8n-nodes-perly-pay-toolchain');
const SKIP = new Set(['node_modules', 'dist', '.git', '.npmrc', 'package-lock.json']);

const [command, ...rest] = process.argv.slice(2);

function run(cmd, args, options = {}) {
	const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
	if (result.status !== 0) process.exit(result.status ?? 1);
}

function why() {
	console.log(
		`n8n toolchain (@n8n/node-cli ${NODE_CLI}, n8n-workflow ${N8N_WORKFLOW}) runs in ${WORK}, outside the repository:\n` +
			'  n8n-workflow pins zod 3.25.76 (GHSA-mrhx-c7xc-m3w5, fixed only in zod 4), so it stays out of package-lock.json.\n' +
			'  It moves back once n8n-workflow allows zod 4 (npm view n8n-workflow peerDependencies).',
	);
}

/** A copy of the package's sources in WORK, with the toolchain installed beside them. */
function prepare() {
	why();
	mkdirSync(WORK, { recursive: true });
	for (const entry of readdirSync(WORK)) {
		if (entry !== 'node_modules') rmSync(join(WORK, entry), { recursive: true, force: true });
	}
	for (const entry of readdirSync(PKG)) {
		if (!SKIP.has(entry)) cpSync(join(PKG, entry), join(WORK, entry), { recursive: true });
	}
	const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'));
	pkg.devDependencies = {
		...pkg.devDependencies,
		'@n8n/node-cli': NODE_CLI,
		'n8n-workflow': N8N_WORKFLOW,
		'@types/node': TYPES_NODE,
	};
	writeFileSync(join(WORK, 'package.json'), JSON.stringify(pkg, null, '\t') + '\n');
	run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: WORK });
	// The copy's package.json names the toolchain; lint reads the package's own, as n8n's review does.
	cpSync(join(PKG, 'package.json'), join(WORK, 'package.json'));
}

function n8nNode(args) {
	run(join(WORK, 'node_modules', '.bin', 'n8n-node'), args, {
		cwd: WORK,
		env: { ...process.env, PATH: `${join(WORK, 'node_modules', '.bin')}:${process.env.PATH}` },
	});
}

function lint(fix) {
	prepare();
	n8nNode(fix ? ['lint', '--fix'] : ['lint']);
	if (fix) {
		for (const dir of ['nodes', 'credentials']) {
			cpSync(join(WORK, dir), join(PKG, dir), { recursive: true });
		}
	}
}

function build() {
	prepare();
	n8nNode(['build']);
	rmSync(join(PKG, 'dist'), { recursive: true, force: true });
	cpSync(join(WORK, 'dist'), join(PKG, 'dist'), { recursive: true });
	console.log(`dist/ copied back to ${join(PKG, 'dist')}`);
}

switch (command) {
	case 'lint':
		lint(rest.includes('--fix'));
		break;
	case 'build':
		build();
		break;
	case 'release': {
		// n8n-node release, step for step, with lint and build from this script.
		if (process.env.GITHUB_ACTIONS) {
			lint(false);
			build();
			run('npm', ['publish'], {
				cwd: PKG,
				env: { ...process.env, RELEASE_MODE: 'true', NPM_CONFIG_PROVENANCE: 'true' },
			});
			break;
		}
		if (!existsSync(join(PKG, 'node_modules', '.bin', 'release-it'))) {
			console.error('release-it is not installed here. Run: npm ci');
			process.exit(1);
		}
		run(
			join(PKG, 'node_modules', '.bin', 'release-it'),
			[
				'--git.requireBranch=main',
				'--git.requireCleanWorkingDir',
				'--git.requireUpstream',
				'--git.requireCommits',
				'--git.commit',
				'--git.tag',
				'--git.push',
				'--git.changelog=npx auto-changelog --stdout --unreleased --commit-limit false -u --hide-credit',
				'--github.release',
				'--hooks.before:init=npm run lint && npm run build',
				'--hooks.after:bump=npx auto-changelog -p',
				'--npm.publish=false',
				...rest,
			],
			{ cwd: PKG, env: { ...process.env, RELEASE_MODE: 'true' } },
		);
		break;
	}
	case 'prerelease':
		if (!process.env.RELEASE_MODE) {
			console.error('Run `npm run release` to publish the package');
			process.exit(1);
		}
		break;
	default:
		console.error('usage: node scripts/n8n.mjs lint [--fix] | build | release | prerelease');
		process.exit(1);
}
