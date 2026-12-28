import fs from 'node:fs/promises';

/** Write + rename: a crash mid-write leaves the old file whole. */
export async function writeJson(file, data) {
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2));
  await fs.rename(`${file}.tmp`, file);
}
