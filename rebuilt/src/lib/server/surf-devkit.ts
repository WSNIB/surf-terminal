// Written by create-surf-app. surf-client.ts passes this to the Surf SDK, which adds
// "surf-devkit/<version> template/<template> agent/<agent>" to the User-Agent of
// this app's Surf data requests, for Dev Kit usage counts only. It adds no request
// and sends nothing else. DO_NOT_TRACK=1 (or SURF_TELEMETRY_DISABLED=1, or
// DISABLE_TELEMETRY=1) when running the app leaves it out; see docs/server-api.md.
export const SURF_DEVKIT = { version: '0.1.0', template: 'market', agent: 'cursor' } as const;
