import { webcrypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import readline from 'node:readline';

const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

function createPipedReader() {
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
  const queue = [];
  const waiters = [];
  let closed = false;

  rl.on('line', (line) => {
    if (waiters.length > 0) {
      waiters.shift()(line);
    } else {
      queue.push(line);
    }
  });

  rl.on('close', () => {
    closed = true;
    while (waiters.length > 0) {
      waiters.shift()('');
    }
  });

  return {
    async ask(promptText) {
      stdout.write(promptText);
      if (queue.length > 0) {
        return queue.shift();
      }
      if (closed) {
        return '';
      }
      return new Promise((resolve) => waiters.push(resolve));
    },
    close() {
      rl.close();
    },
  };
}

function askTty(rl, promptText) {
  return new Promise((resolve) => rl.question(promptText, resolve));
}

function askHiddenTty(promptText) {
  return new Promise((resolve) => {
    stdout.write(promptText);
    let value = '';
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
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          stdout.write('\n');
          process.exit(1);
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    stdin.resume();
    stdin.setRawMode(true);
    stdin.on('data', onData);
  });
}

async function promptInputs() {
  if (!stdin.isTTY) {
    const reader = createPipedReader();
    try {
      const username = (await reader.ask('Admin username: ')).trim();
      const rawRole = (await reader.ask('Role (admin/owner) [admin]: ')).trim().toLowerCase();
      const password = await reader.ask('Admin password (min 8 chars): ');
      stdout.write('\n');
      return { username, rawRole, password };
    } finally {
      reader.close();
    }
  }

  const rl = readline.createInterface({ input: stdin, output: stdout });
  let username = '';
  let rawRole = '';
  try {
    username = (await askTty(rl, 'Admin username: ')).trim();
    rawRole = (await askTty(rl, 'Role (admin/owner) [admin]: ')).trim().toLowerCase();
  } finally {
    rl.close();
  }
  const password = await askHiddenTty('Admin password (min 8 chars): ');
  return { username, rawRole, password };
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
  const { username, rawRole, password } = await promptInputs();

  if (!username) {
    console.error('Username cannot be empty.');
    process.exit(1);
  }

  const role = rawRole === '' ? 'admin' : rawRole;
  if (role !== 'admin' && role !== 'owner') {
    console.error('Role must be "admin" or "owner".');
    process.exit(1);
  }

  if (password.length < 8) {
    console.error('Password must be at least 8 characters.');
    process.exit(1);
  }

  const { hash, salt, iterations } = await hashPassword(password);
  const sql = `INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations, role) VALUES (${sqlLiteral(username)}, ${sqlLiteral(hash)}, ${sqlLiteral(salt)}, ${iterations}, ${sqlLiteral(role)});\n`;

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
