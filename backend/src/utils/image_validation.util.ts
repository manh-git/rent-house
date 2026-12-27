/**
 * Tiện ích kiểm duyệt ảnh.
 *
 * Ảnh của người bán được tải trực tiếp lên Cloudinary từ client, backend chỉ
 * nhận về URL. Vì vậy util này sẽ:
 *   1. Tải ảnh từ URL về file tạm.
 *   2. Gọi script Python `tools/validate_image.py` để phân tích.
 *   3. Đọc kết quả JSON mà script in ra.
 *
 * Nếu bộ kiểm tra gặp sự cố (không có Python, timeout, mạng lỗi...) thì
 * mặc định "fail-open" (coi như ảnh hợp lệ) để không chặn oan người dùng.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm, readFile, mkdir, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// backend/src/utils -> backend/src -> backend -> <project root>
const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');
const VALIDATOR_SCRIPT = path.join(PROJECT_ROOT, 'tools', 'validate_image.py');

// Cho phép đổi file hash (dùng khi test để không lẫn dữ liệu thật).
// Đường dẫn tương đối được tính từ gốc project.
const HASH_DB_PATH = process.env.IMAGE_HASH_DB
  ? path.resolve(PROJECT_ROOT, process.env.IMAGE_HASH_DB)
  : path.join(PROJECT_ROOT, 'data', 'image_hashes.json');

const PYTHON_BIN = process.env.PYTHON_BIN || 'python';
const VALIDATION_TIMEOUT_MS = Number(process.env.IMAGE_VALIDATION_TIMEOUT_MS || 60000);
const mediaDb = new PrismaClient();
let hashWriteQueue = Promise.resolve();

const CONCURRENCY = Math.max(1, Number(process.env.IMAGE_VALIDATION_CONCURRENCY || 3));

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];

export interface ImageCheckResult {
  passed: boolean;
  [key: string]: unknown;
}

export interface AiImageInfo {
  is_ai: boolean;
  declared: boolean;
  detected: boolean;
  confidence: number;
  generator: string | null;
  signals: string[];
  undeclared_ai: boolean;
}

export interface ImageValidationResult {
  url: string;
  valid: boolean;
  reasons: string[];
  checks: Record<string, ImageCheckResult>;
  ai: AiImageInfo;
  phash?: string | null;
  error?: string;
}

function guessExtension(url: string): string {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    if (ALLOWED_EXTENSIONS.includes(ext)) return ext;
  } catch {
    // URL không hợp lệ -> dùng mặc định
  }
  return '.jpg';
}

async function downloadToFile(url: string, dest: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Tải ảnh thất bại (HTTP ${res.status})`);
  }
  const arrayBuffer = await res.arrayBuffer();
  await writeFile(dest, Buffer.from(arrayBuffer));
}

/**
 * Tìm dòng JSON trong stdout của script Python.
 * Script có thể in thêm log ra stderr, nhưng để chắc chắn ta quét ngược
 * từ dòng cuối và lấy dòng đầu tiên parse được thành JSON object.
 */
function parseValidatorOutput(stdout: string): Record<string, unknown> {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? '').trim();
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line) as Record<string, unknown>;
    } catch {
      // thử dòng tiếp theo
    }
  }
  throw new Error('Không đọc được kết quả JSON từ bộ kiểm tra ảnh');
}

function emptyAiInfo(): AiImageInfo {
  return {
    is_ai: false,
    declared: false,
    detected: false,
    confidence: 0,
    generator: null,
    signals: [],
    undeclared_ai: false,
  };
}

async function validateSingleImage(
  url: string,
  index: number,
  committedHashDb: string,
): Promise<ImageValidationResult> {
  const workDir = await mkdtemp(path.join(tmpdir(), 'imgval-'));
  const filePath = path.join(workDir, `image_${index}${guessExtension(url)}`);

  try {
    await downloadToFile(url, filePath);

    const args = [VALIDATOR_SCRIPT, '--image', filePath];
    args.push('--hash-db', committedHashDb);

    const { stdout } = await execFileAsync(PYTHON_BIN, args, {
      timeout: VALIDATION_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });

    const parsed = parseValidatorOutput(stdout);
    const checks = (parsed.checks as Record<string, ImageCheckResult>) ?? {};
    const aiCheck = checks['ai'] as Partial<AiImageInfo> | undefined;

    return {
      url,
      valid: Boolean(parsed.valid),
      reasons: Array.isArray(parsed.reasons) ? (parsed.reasons as string[]) : [],
      checks,
      ai: aiCheck
        ? {
            is_ai: Boolean(aiCheck.is_ai ?? false),
            // Luôn false: không còn cơ chế người dùng tự khai báo, chỉ dựa vào phát hiện tự động
            declared: false,
            detected: Boolean(aiCheck.detected ?? false),
            confidence: Number(aiCheck.confidence ?? 0),
            generator: (aiCheck.generator as string | null) ?? null,
            signals: Array.isArray(aiCheck.signals) ? (aiCheck.signals as string[]) : [],
            undeclared_ai: Boolean(aiCheck.undeclared_ai ?? false),
          }
        : emptyAiInfo(),
      phash: (parsed.phash as string | null) ?? null,
    };
  } catch (err) {
    console.error('[image-validation] Lỗi xác thực ảnh, bỏ qua (fail-open):', url, err);
    // Fail-open: không chặn ảnh khi bộ kiểm tra gặp sự cố
    return {
      url,
      valid: true,
      reasons: [],
      checks: {},
      ai: emptyAiInfo(),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Kiểm duyệt nhiều ảnh song song (giới hạn số luồng để không quá tải CPU).
 * Thứ tự kết quả tương ứng với thứ tự URL đầu vào.
 *
 * Nhãn ảnh AI do hệ thống TỰ PHÁT HIỆN (metadata C2PA/EXIF/XMP),
 * không dùng cờ tự khai báo của người đăng.
 */
export async function validateImageUrls(urls: string[]): Promise<ImageValidationResult[]> {
  if (urls.length === 0) return [];

  const snapshotDir = await mkdtemp(path.join(tmpdir(), 'image-hashes-'));
  const snapshotPath = path.join(snapshotDir, 'hashes.json');
  try {
    const entries = await readHashEntries();
    const committed = new Set<string>();
    for (let offset = 0; offset < entries.length; offset += 1000) {
      const matches = await mediaDb.media.findMany({
        where: { post_id: { not: null }, file_url: { in: entries.slice(offset, offset + 1000).map(({ url }) => url) } },
        select: { file_url: true },
      });
      for (const match of matches) committed.add(match.file_url);
    }
    await writeFile(snapshotPath, JSON.stringify(entries.filter(({ url }) => committed.has(url))), 'utf-8');
    return await validateImageBatch(urls, snapshotPath);
  } finally {
    await rm(snapshotDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function validateImageBatch(urls: string[], snapshotPath: string): Promise<ImageValidationResult[]> {
  const results: ImageValidationResult[] = new Array(urls.length);
  let cursor = 0;

  const workerCount = Math.min(CONCURRENCY, urls.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const current = cursor++;
      if (current >= urls.length) return;
      const url = urls[current];
      if (url === undefined) continue;
      results[current] = await validateSingleImage(url, current, snapshotPath);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * Lưu hash (pHash) của ảnh đã được chấp nhận vào CSDL hash để phát hiện
 * ảnh trùng lặp trong các lần đăng sau.
 */
async function readHashEntries(): Promise<Array<{ phash: string; url: string }>> {
  if (!existsSync(HASH_DB_PATH)) return [];
  const contents = await readFile(HASH_DB_PATH, 'utf-8');
  let entries: unknown;
  try {
    entries = JSON.parse(contents);
  } catch {
    return [];
  }
  return Array.isArray(entries) ? entries.filter((entry) =>
    typeof entry?.url === 'string' && typeof entry?.phash === 'string') : [];
}

export async function registerImageHash(url: string, phash?: string | null): Promise<void> {
  if (!phash) return;
  hashWriteQueue = hashWriteQueue.then(async () => {
    await mkdir(path.dirname(HASH_DB_PATH), { recursive: true });
    const entries = await readHashEntries();
    if (entries.some((entry) => entry.url === url && entry.phash === phash)) return;
    entries.push({ phash, url });
    const pending = `${HASH_DB_PATH}.${process.pid}.tmp`;
    await writeFile(pending, JSON.stringify(entries, null, 2), 'utf-8');
    await rename(pending, HASH_DB_PATH);
  }).catch((err) => {
    console.error('[image-validation] Không lưu được hash ảnh:', err);
  });
  await hashWriteQueue;
}
