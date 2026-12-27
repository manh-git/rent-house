import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

const project = resolve(import.meta.dirname, '../..');
const temp = await mkdtemp(join(project, 'data', '.image-hash-smoke-'));
process.env.IMAGE_HASH_DB = join(temp, 'hashes.json');
const prisma = new PrismaClient();
const photo = await readFile(join(project, 'data', 'image', '12.jpg'));
const server = createServer((_req, res) => {
  res.setHeader('Content-Type', 'image/jpeg');
  res.end(photo);
});

try {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/test-room-photo.jpg`;
  const { validateImageUrls, registerImageHash } = await import('../src/utils/image_validation.util.js');
  const [first] = await validateImageUrls([url]);
  assert.ok(first?.phash && !first.error, 'The real validator must compute a pHash');

  await registerImageHash(url, first.phash);
  const [retry] = await validateImageUrls([url]);
  assert.ok(retry && !retry.error);
  assert.equal(retry.checks.duplicate?.passed, true, 'An orphaned hash must not reject a retry');

  const image = await prisma.media.findFirst({
    where: { post_id: { not: null }, file_type: 'image' },
    select: { file_url: true },
  });
  assert.ok(image);
  await registerImageHash(image.file_url, first.phash);
  const [duplicate] = await validateImageUrls([url]);
  assert.ok(duplicate && !duplicate.error);
  assert.equal(duplicate.checks.duplicate?.passed, false, 'A matching hash with committed Media must reject the image');
  assert.equal(duplicate.valid, false);
  console.log('Orphan hash ignored and committed duplicate rejected');
} finally {
  server.close();
  await prisma.$disconnect();
  await rm(temp, { recursive: true, force: true });
}
