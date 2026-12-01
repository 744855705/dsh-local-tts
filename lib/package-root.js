/**
 * Where the compiled plugin lives, so the pieces that read the published manifest and the runtime can
 * find them without every caller re-deriving the path.
 *
 * `import.meta.url` of this module is `lib/` once built and `src/` when run from source, so the
 * package root is one level up in both cases.
 */
import { fileURLToPath } from 'node:url';
/** Absolute package root holding `runtime/`, `lib/` and `src/`. */
export const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
