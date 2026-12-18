import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { ERROR, sdkError } from './errors.js';

// Where the Surf CLI (v1.0.12, `surf auth --api-key`) saves its key for the default profile.
export const KEYCHAIN_SERVICE = 'surf-cli';
export const KEYCHAIN_ACCOUNT = 'surf:default';
const CONFIG_FILE_SEGMENTS = ['.surf', 'config.json'];

// The CLI writes keychain values through go-keyring, which prefixes an encoding marker.
const GO_KEYRING_BASE64_PREFIX = 'go-keyring-base64:';
const GO_KEYRING_HEX_PREFIX = 'go-keyring-encoded:';

// `security find-generic-password` exits with 44 when the item does not exist.
const SECURITY_ITEM_NOT_FOUND = 44;
const KEYCHAIN_TIMEOUT_MS = 5000;

const AUTH_MODES = new Set(['auto', 'anonymous']);
const PRINTABLE_KEY = /^[\x21-\x7e]{1,512}$/;

export const AUTH_SOURCE = Object.freeze({
  OPTION: 'option',
  ENV: 'env',
  CLI_KEYCHAIN: 'cli-keychain',
  CLI_CONFIG: 'cli-config',
  ANONYMOUS: 'anonymous',
});

/**
 * Production dependencies. Tests pass fakes instead, so no test ever touches the
 * real keychain, home directory or environment.
 */
export function defaultCredentialDeps() {
  return {
    env: process.env,
    platform: process.platform,
    homedir,
    readMacKeychain,
    readTextFile: (path) => readFile(path, 'utf8'),
  };
}

/**
 * Decide which credential to send.
 * Order: anonymous mode → explicit apiKey option → SURF_API_KEY → CLI key → anonymous.
 * Anonymous mode is set by SURF_AUTH_MODE=anonymous or authMode: 'anonymous'; either one
 * wins, so authMode: 'auto' cannot switch off an anonymous environment. In anonymous mode
 * no key value is read: a configured key (the SURF_API_KEY variable merely existing, even
 * empty, or an apiKey option) is a config error.
 * A missing credential falls through to the next source; a credential store that
 * exists but cannot be read is an error, never a silent switch to anonymous.
 * With useMachineCredentials false (loopback baseUrl or custom fetch), SURF_API_KEY
 * and the CLI key are never read or sent: only the apiKey option, else anonymous.
 */
export async function resolveAuth(options, deps, { useMachineCredentials = true } = {}) {
  if (resolveMode(options.authMode, deps.env.SURF_AUTH_MODE) === 'anonymous') {
    // Presence only: the value of SURF_API_KEY is never touched in anonymous mode.
    const conflict =
      options.apiKey !== undefined ? 'apiKey option' : Object.hasOwn(deps.env, 'SURF_API_KEY') ? 'SURF_API_KEY' : undefined;
    if (conflict) {
      throw sdkError(ERROR.CONFIG, `Anonymous mode is set, but ${conflict} is also configured. Remove one of them.`);
    }
    return { source: AUTH_SOURCE.ANONYMOUS };
  }

  const optionKey = nonEmpty(options.apiKey, 'apiKey option');
  if (optionKey) return { source: AUTH_SOURCE.OPTION, apiKey: checkKey(optionKey, 'apiKey option') };
  if (!useMachineCredentials) return { source: AUTH_SOURCE.ANONYMOUS };

  const envKey = nonEmpty(deps.env.SURF_API_KEY, 'SURF_API_KEY');
  if (envKey) return { source: AUTH_SOURCE.ENV, apiKey: checkKey(envKey, 'SURF_API_KEY') };

  if (deps.platform === 'darwin') {
    const fromKeychain = decodeGoKeyring(await deps.readMacKeychain());
    if (fromKeychain) {
      return { source: AUTH_SOURCE.CLI_KEYCHAIN, apiKey: checkKey(fromKeychain, 'Surf CLI keychain entry') };
    }
  }

  const fromConfig = await readCliConfigKey(deps);
  if (fromConfig) {
    return { source: AUTH_SOURCE.CLI_CONFIG, apiKey: checkKey(fromConfig, 'Surf CLI config file') };
  }

  return { source: AUTH_SOURCE.ANONYMOUS };
}

function resolveMode(optionMode, envMode) {
  const fromEnv = typeof envMode === 'string' && envMode.trim() !== '' ? envMode.trim() : undefined;
  for (const mode of [optionMode, fromEnv]) {
    if (mode !== undefined && !AUTH_MODES.has(mode)) {
      throw sdkError(ERROR.CONFIG, 'Auth mode must be "auto" or "anonymous" (authMode option or SURF_AUTH_MODE).');
    }
  }
  return optionMode === 'anonymous' || fromEnv === 'anonymous' ? 'anonymous' : 'auto';
}

function nonEmpty(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw sdkError(ERROR.CONFIG, `${label} must be a string.`);
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function checkKey(key, label) {
  if (!PRINTABLE_KEY.test(key)) {
    throw sdkError(ERROR.CONFIG, `${label} contains whitespace or non-printable characters.`);
  }
  return key;
}

function decodeGoKeyring(stored) {
  if (!stored) return undefined;
  const value = stored.trim();
  if (value.startsWith(GO_KEYRING_BASE64_PREFIX)) {
    return Buffer.from(value.slice(GO_KEYRING_BASE64_PREFIX.length), 'base64').toString('utf8').trim() || undefined;
  }
  if (value.startsWith(GO_KEYRING_HEX_PREFIX)) {
    return Buffer.from(value.slice(GO_KEYRING_HEX_PREFIX.length), 'hex').toString('utf8').trim() || undefined;
  }
  return value || undefined;
}

async function readCliConfigKey(deps) {
  const path = join(deps.homedir(), ...CONFIG_FILE_SEGMENTS);
  let text;
  try {
    text = await deps.readTextFile(path);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return undefined;
    throw sdkError(ERROR.CREDENTIAL, `Could not read ~/.surf/config.json (${err && err.code ? err.code : 'unknown error'}).`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw sdkError(ERROR.CREDENTIAL, '~/.surf/config.json is not valid JSON.');
  }
  const value = parsed?.[KEYCHAIN_ACCOUNT]?.api_key;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Read the Surf CLI entry from the macOS login keychain without a shell.
 * Resolves to the stored string, or undefined when there is no entry.
 * `run` is execFile; tests pass a fake so they never touch a real keychain.
 */
export function readMacKeychain(run = execFile) {
  return new Promise((resolve, reject) => {
    run(
      '/usr/bin/security',
      ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'],
      { timeout: KEYCHAIN_TIMEOUT_MS, encoding: 'utf8', windowsHide: true },
      (err, stdout) => {
        if (!err) return resolve(stdout);
        if (err.code === SECURITY_ITEM_NOT_FOUND || err.code === 'ENOENT') return resolve(undefined);
        const reason = err.killed ? 'timed out' : `exit ${err.code}`;
        reject(
          sdkError(
            ERROR.CREDENTIAL,
            `Could not read the Surf CLI key from the macOS keychain (${reason}). Set SURF_API_KEY, or SURF_AUTH_MODE=anonymous to skip the keychain.`,
          ),
        );
      },
    );
  });
}
