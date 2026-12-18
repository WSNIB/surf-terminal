import { createClient } from './client.js';
import { defaultCredentialDeps } from './credentials.js';

export { SurfError } from './errors.js';
export { DATA_PATHS as SURF_DATA_PATHS } from './paths.js';

/**
 * Create a Surf data API client for server-side code.
 * See README.md for credential order and options.
 */
export function createSurfClient(options) {
  return createClient(options, defaultCredentialDeps());
}
