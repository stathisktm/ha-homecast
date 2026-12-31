// Since mid-December 2026 YouTube's Lounge API rejects /api/lounge/bc/bind (HTTP 403, "Invalid or
// missing screen id secret") for screens made the old way. The receiver then never gets SID/gsessionid
// and fails with "Failed to establish session -> Query string test failed".
// Fix (same as upstream yt-cast-receiver PRs #12/#13, not released yet): ask for a screen Id with a
// secret (?enable_screen_id_secret_generation=true answers JSON {screenId, screenIdSecret}) and send
// the secret with every bind request and with get_pairing_code / register_pairing_code.
// A screen Id stored without a secret by an older version is not reused; a fresh one is generated.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = '/* home-cast screen-secret patched */';
// The package's "exports" hide package.json, so locate it next to this script (app/node_modules).
const lib = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'yt-cast-receiver', 'dist', 'lib');

const S = '__classPrivateFieldGet(this, _Session_screen, "f")';
const BP = '__classPrivateFieldGet(this, _Session_bindParams, "f")';
const PS = '__classPrivateFieldGet(this, _PairingCodeRequestService_screen, "f")';

const patches = {
  'Constants.js': [
    ['/api/lounge/pairing/generate_screen_id`',
     '/api/lounge/pairing/generate_screen_id?enable_screen_id_secret_generation=true`'],
  ],
  'app/BindParams.js': [
    [`    updateWithMdxContext(context) {
        if (context.deviceId) {
            this.id = context.deviceId;
        }`,
     `    updateWithMdxContext(context) {
        if (context.deviceId) {
            this.id = context.deviceId;
        }
        if (context.screenId) {
            this.screenId = context.screenId;
        }
        if (context.screenIdSecret) {
            this.screenIdSecret = context.screenIdSecret;
        }`],
    [`            loungeIdToken: this.loungeIdToken,
            VER: this.VER,`,
     `            loungeIdToken: this.loungeIdToken,
            ...(this.screenIdSecret ? { screenIdSecret: this.screenIdSecret, enforce_screen_id_secret_validation: true } : {}),
            VER: this.VER,`],
  ],
  'app/Session.js': [
    // Stored context: only reuse a screen Id that has its secret.
    [`            if (storedMdxContext?.screenId) {
                ${S}.id = storedMdxContext.screenId;`,
     `            if (storedMdxContext?.screenId && storedMdxContext?.screenIdSecret) {
                ${S}.id = storedMdxContext.screenId;
                ${S}.secret = storedMdxContext.screenIdSecret;`],
    [`            if (!${S}.id) {`,
     `            if (!${S}.id || !${S}.secret) {`],
    // Generating a screen Id also records its secret on the screen and the bind params.
    [`        const screenId = await response.text();`,
     `        const raw = (await response.text()).trim();
        let screenId = raw;
        let screenIdSecret;
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.screenId === 'string') {
                screenId = parsed.screenId;
                screenIdSecret = typeof parsed.screenIdSecret === 'string' ? parsed.screenIdSecret : undefined;
            }
        }
        catch {
            // Plain-text screen Id (old answer): no secret.
        }
        ${S}.secret = screenIdSecret;
        ${BP}.screenId = screenId;
        ${BP}.screenIdSecret = screenIdSecret;`],
    [`            'screen_id': ${S}.id,
            'screen_name': ${S}.name,
            'device_id': ${BP}.id
        });`,
     `            'screen_id': ${S}.id,
            'screen_name': ${S}.name,
            'device_id': ${BP}.id,
            ...(${S}.secret ? { 'screenIdSecret': ${S}.secret, 'screenId': ${S}.id } : {})
        });`],
    [`        screenId: ${S}.id
    };`,
     `        screenId: ${S}.id,
        screenIdSecret: ${S}.secret
    };`],
  ],
  'app/PairingCodeRequestService.js': [
    [`        'device_id': __classPrivateFieldGet(this, _PairingCodeRequestService_bindParams, "f").id
    });`,
     `        'device_id': __classPrivateFieldGet(this, _PairingCodeRequestService_bindParams, "f").id,
        ...(${PS}.secret ? { 'screenIdSecret': ${PS}.secret, 'screenId': ${PS}.id } : {})
    });`],
  ],
};

// Check every file first, write only if all patches fit.
const out = {};
for (const [rel, list] of Object.entries(patches)) {
  const file = join(lib, rel);
  let src = readFileSync(file, 'utf8');
  if (src.includes(MARK)) continue;
  for (const [from, to] of list) {
    const n = src.split(from).length - 1;
    if (n !== 1) {
      console.error(`patch-yt-screen-secret: ${rel}: expected 1 match, found ${n}; yt-cast-receiver changed, patch not applied`);
      process.exit(1);
    }
    src = src.replace(from, () => to);
  }
  out[file] = `${src}\n${MARK}\n`;
}
for (const [file, src] of Object.entries(out)) writeFileSync(file, src);
console.log(`patch-yt-screen-secret: ${Object.keys(out).length ? 'applied' : 'already applied'}`);
