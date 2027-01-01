// Node's test runner does not know Wrangler's Text rule, so load .xml and
// .txt and .loc files as plain string default exports, like the worker bundle.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && (url.endsWith('.xml') || url.endsWith('.txt') || url.endsWith('.loc'))) {
      const text = readFileSync(fileURLToPath(url), 'utf8');
      return {
        format: 'module',
        source: 'export default ' + JSON.stringify(text) + ';',
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});
