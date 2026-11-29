import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const REPO = 'Plasmaa/Shaolin-Wudang';
const WORKFLOW = 'android.yml';
const ARTIFACT = 'shaolin-wudang-admin-apk';
const BUCKET = 'shaolin-wudang-photos';
const APK_OBJECT = `${BUCKET}/app/shaolin-wudang-admin.apk`;
const LATEST_OBJECT = `${BUCKET}/app/latest.json`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const wranglerBin = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function parseArgs(argv) {
  let yes = false;
  let local = false;
  let runId = null;

  for (const arg of argv) {
    if (arg === '--yes' || arg === '-y') {
      yes = true;
    } else if (arg === '--local') {
      local = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/publish-apk.mjs [runId] [--yes] [--local]');
      process.exit(0);
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    } else if (runId === null) {
      if (!/^\d+$/.test(arg)) {
        console.error(`Invalid run ID: ${arg}`);
        process.exit(1);
      }
      runId = arg;
    } else {
      console.error(`Unexpected argument: ${arg}`);
      process.exit(1);
    }
  }

  return { yes, local, runId };
}

function runCmd(cmd, args, { capture = false, cwd = repoRoot } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    if (capture && res.stderr) {
      process.stderr.write(res.stderr);
    }
    throw new Error(`${cmd} ${args.join(' ')} exited with code ${res.status}`);
  }
  return res.stdout ?? '';
}

function runWrangler(args) {
  if (existsSync(wranglerBin)) {
    runCmd(process.execPath, [wranglerBin, ...args]);
    return;
  }
  runCmd('npx', ['wrangler', ...args]);
}

function askConfirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

async function main() {
  const { yes, local, runId: argRunId } = parseArgs(process.argv.slice(2));
  let runId = argRunId;

  if (!runId) {
    const raw = runCmd(
      'gh',
      [
        'run',
        'list',
        '-R',
        REPO,
        '--workflow',
        WORKFLOW,
        '--status',
        'success',
        '-L',
        '1',
        '--json',
        'databaseId,headBranch,displayTitle',
      ],
      { capture: true },
    );
    const runs = JSON.parse(raw);
    if (!Array.isArray(runs) || runs.length === 0) {
      console.error('No successful workflow runs found.');
      process.exit(1);
    }
    const latestRun = runs[0];
    runId = String(latestRun.databaseId);
    console.log(
      `Found run #${runId}: ${latestRun.displayTitle || ''} (${latestRun.headBranch || ''})`,
    );
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'sw-apk-'));
  try {
    console.log(`Downloading ${ARTIFACT} from run ${runId}...`);
    runCmd('gh', ['run', 'download', runId, '-R', REPO, '-n', ARTIFACT, '-D', tmpDir]);

    const apkPath = path.join(tmpDir, 'app-release.apk');
    const versionPath = path.join(tmpDir, 'version.json');
    if (!existsSync(apkPath)) {
      throw new Error(`Missing app-release.apk in downloaded artifact (${tmpDir})`);
    }
    if (!existsSync(versionPath)) {
      throw new Error(`Missing version.json in downloaded artifact (${tmpDir})`);
    }

    const versionMeta = JSON.parse(readFileSync(versionPath, 'utf8'));
    if (
      typeof versionMeta?.versionCode !== 'number' ||
      typeof versionMeta?.versionName !== 'string'
    ) {
      throw new Error('Invalid version.json format');
    }

    const size = statSync(apkPath).size;
    const targetFlag = local ? '--local' : '--remote';
    const mb = (size / (1024 * 1024)).toFixed(2);

    console.log('');
    console.log(`  versionCode : ${versionMeta.versionCode}`);
    console.log(`  versionName : ${versionMeta.versionName}`);
    console.log(`  builtAt     : ${versionMeta.builtAt || 'unknown'}`);
    console.log(`  APK size    : ${size} bytes (${mb} MB)`);
    console.log(`  R2 target   : ${local ? 'LOCAL' : 'REMOTE'} (${BUCKET})`);
    console.log('');

    if (!yes) {
      const answer = await askConfirm('Publish this APK? (y/N) ');
      if (answer !== 'y' && answer !== 'yes') {
        console.log('Aborted.');
        return;
      }
    }

    const latestPath = path.join(tmpDir, 'latest.json');
    writeFileSync(latestPath, `${JSON.stringify({ ...versionMeta, size }, null, 2)}\n`, 'utf8');

    console.log('Uploading APK to R2...');
    runWrangler([
      'r2',
      'object',
      'put',
      APK_OBJECT,
      '--file',
      apkPath,
      '--content-type',
      'application/vnd.android.package-archive',
      targetFlag,
    ]);

    console.log('Uploading latest.json to R2...');
    runWrangler([
      'r2',
      'object',
      'put',
      LATEST_OBJECT,
      '--file',
      latestPath,
      '--content-type',
      'application/json',
      targetFlag,
    ]);

    console.log(`Published v${versionMeta.versionName} (code ${versionMeta.versionCode}).`);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
