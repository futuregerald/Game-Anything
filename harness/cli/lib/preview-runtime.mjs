// The frozen browser preview receives only the package's runtime declaration.
import { createHash } from 'node:crypto';

const runtimeFields = ['id', 'version', 'title', 'titleZh', 'entry', 'engine', 'presentation',
  'mode', 'platforms', 'orientation', 'viewport', 'i18n', 'env'];

export const previewRuntime = (manifest) => Object.fromEntries(
  runtimeFields.filter((key) => Object.hasOwn(manifest, key)).map((key) => [key, manifest[key]]));
export const runtimeDigest = (manifest) =>
  createHash('sha256').update(JSON.stringify(previewRuntime(manifest))).digest('hex');
