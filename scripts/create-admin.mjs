import { webcrypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import readline from 'node:readline';

const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

function ask(rl, promptText) {
  return new Promise((resolve) => rl.question(promptText, resolve));
}

function askHidden(promptText) {
  return new Promise((resolve) => {
    if (!stdin.isTTY) {
      const rl = readline.createInterface({ input: stdin, output: stdout });
      rl.question(promptText, (ans) => {
        rl.close();
        resolve(ans);
      });
      return;
    }

    stdout.write(promptText);
    const onData = (buf) => {
      const str = buf.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          stdout.write('\n');
          resolve(value);
          return;
        } else if (ch === '\u0003') {
          stdin.setRawMode(false);
          stdout.write('\n');
          process.exit(1);
        } else if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    let value = '';
    stdin.resume();
    stdin.setRawMode(true);
    stdin.on('data', onData);
  });
}

async function hashPassword(password) {
  const saltBytes = webcrypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const key = await webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: ITERATIONS },
    key,
    HASH_BITS,
  );
  return {
    hash: Buffer.from(bits).toString('base64'),
    salt: Buffer.from(saltBytes).toString('base64'),
    iterations: ITERATIONS,
  };
}

function sqlLiteral(val) {
  return `'${String(val).replace(/'/g, "''")}'`;
}

async function main() {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  const username = (await ask(rl, 'Admin username: ')).trim();
  rl.close();

  if (!username) {
    console.error('Username cannot be empty.');
    process.exit(1);
  }

  const password = await askHidden('Admin password (min 8 chars): ');
  if (password.length < 8) {
    console.error('Password must be at least 8 characters.');
    process.exit(1);
  }

  const { hash, salt, iterations } = await hashPassword(password);
  const sql = `INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (${sqlLiteral(username)}, ${sqlLiteral(hash)}, ${sqlLiteral(salt)}, ${iterations});\n`;

  writeFileSync('.admin-seed.sql', sql, 'utf8');
  console.log('\nWrote .admin-seed.sql');
  console.log('Run locally:');
  console.log('  npx wrangler d1 execute DB --local --file=.admin-seed.sql');
  console.log('Run remotely:');
  console.log('  npx wrangler d1 execute DB --remote --file=.admin-seed.sql');
  console.log('\nIMPORTANT: Delete .admin-seed.sql after running the seed command.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
