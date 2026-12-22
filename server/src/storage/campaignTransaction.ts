import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

type Change = { content: string; offset?: number } | null;
type Batch = { root: string; changes: Map<string, Change>; open: boolean };
const active = new AsyncLocalStorage<Batch>();
const writing = new Set<string>();
const needsRecovery = new Set<string>();
const journal = '.rps-pending.json';
const manifest = z.array(z.tuple([z.string(), z.object({
  content: z.string(), offset: z.number().int().nonnegative().optional(),
}).nullable()]));

export class CampaignBusy extends Error {}
export function inside(root: string) {
  const batch = active.getStore();
  return batch?.root === root && batch.open;
}
export function busy(root: string) {
  return writing.has(root) && active.getStore()?.root !== root;
}

function relative(root: string, target: string) {
  const key = path.relative(root, target);
  if (!key || path.isAbsolute(key) || key.startsWith('..') || key === journal) {
    throw new Error('Destino inválido no diário da campanha.');
  }
  return key;
}

export async function replaceFile(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, content, { encoding: 'utf8', flush: true, flag: 'wx' });
    await fs.rename(tmp, file);
  } finally {
    await fs.unlink(tmp).catch(() => undefined);
  }
}

async function publish(root: string, entries: Array<[string, Change]>) {
  for (const [key, change] of entries) {
    const target = path.resolve(root, key);
    relative(root, target);
    if (change === null) {
      await fs.rm(target, { force: true });
    } else if (change.offset === undefined) {
      await replaceFile(target, change.content);
    } else {
      // Replaying a committed append starts at the same byte, even after a torn write.
      const { offset, content } = change;
      const handle = await fs.open(target, 'a+');
      try {
        const size = (await handle.stat()).size;
        if (size < offset || size > offset + Buffer.byteLength(content)) {
          throw new Error('Transcrição modificada durante a recuperação. Original preservado.');
        }
        if (size > offset) {
          const suffix = Buffer.alloc(size - offset);
          await handle.read(suffix, 0, suffix.length, offset);
          if (!suffix.equals(Buffer.from(content).subarray(0, suffix.length))) {
            throw new Error('Conflito na transcrição. Original preservado.');
          }
        }
        await handle.appendFile(Buffer.from(content).subarray(size - offset));
        await handle.sync();
      } finally { await handle.close(); }
    }
  }
  await fs.unlink(path.join(root, journal));
  needsRecovery.delete(root);
}

export async function recover(root: string) {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(root, journal), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !needsRecovery.has(root)) return;
    throw error;
  }
  needsRecovery.add(root);
  await publish(root, manifest.parse(JSON.parse(raw)));
}

// A publication can fail after the journal is durable. Finish it before serving a read.
export async function ensurePublished(root: string) {
  if (needsRecovery.has(root) && !inside(root)) await transaction(root, async () => {});
}

export async function transaction<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const outer = active.getStore();
  if (outer?.root === root && outer.open) return fn();
  if (writing.has(root)) throw new CampaignBusy('Campanha ocupada. Aguarde o término da operação.');
  writing.add(root);
  const batch: Batch = { root, changes: new Map(), open: true };
  try {
    await recover(root);
    const result = await active.run(batch, fn);
    batch.open = false;
    if (batch.changes.size) {
      const entries = Array.from(batch.changes);
      // Nothing visible is changed until the complete redo log has been published.
      await replaceFile(path.join(root, journal), JSON.stringify(entries));
      needsRecovery.add(root);
      await publish(root, entries);
    }
    return result;
  } finally {
    batch.open = false;
    writing.delete(root);
  }
}

function batchFor(file: string) {
  const batch = active.getStore();
  return batch?.open && file.startsWith(batch.root + path.sep) ? batch : undefined;
}

function staged(file: string) {
  const batch = batchFor(file);
  return batch?.changes.get(relative(batch.root, file));
}

export async function atomicWriteFile(file: string, content: string) {
  const batch = batchFor(file);
  if (!batch) return replaceFile(file, content);
  await fs.mkdir(path.dirname(file), { recursive: true });
  batch.changes.set(relative(batch.root, file), { content });
}

export async function removeFile(file: string) {
  const batch = batchFor(file);
  if (!batch) return fs.rm(file, { force: true });
  batch.changes.set(relative(batch.root, file), null);
}

export async function exists(file: string) {
  const change = staged(file);
  if (change !== undefined) return change !== null;
  try {
    await fs.access(file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

export async function names(dir: string) {
  const files = new Set(await fs.readdir(dir));
  const batch = batchFor(dir);
  if (batch) for (const [key, change] of batch.changes) {
    const file = path.join(batch.root, key);
    if (path.dirname(file) === dir) {
      if (change) files.add(path.basename(file));
      else files.delete(path.basename(file));
    }
  }
  return [...files].sort();
}

async function diskText(file: string, lastLines?: number) {
  if (!lastLines) return fs.readFile(file, 'utf8');
  const handle = await fs.open(file, 'r');
  try {
    let pos = (await handle.stat()).size;
    const chunks: Buffer[] = [];
    let breaks = 0;
    while (pos > 0 && breaks <= lastLines) {
      const block = Buffer.alloc(Math.min(pos, 16384));
      pos -= block.length;
      await handle.read(block, 0, block.length, pos);
      chunks.unshift(block);
      for (const byte of block) if (byte === 10) breaks++;
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return pos ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { await handle.close(); }
}

export async function readText(file: string, lastLines?: number): Promise<string> {
  const change = staged(file);
  if (change === null) throw new Error('Arquivo removido nesta operação.');
  if (!change) return diskText(file, lastLines);
  if (!change.offset) return change.content;
  return (await diskText(file, lastLines)) + change.content;
}

export async function appendLine(file: string, content: string) {
  const batch = batchFor(file);
  if (!batch) return fs.appendFile(file, content, { flush: true });
  const key = relative(batch.root, file);
  const previous = batch.changes.get(key);
  if (previous) {
    previous.content += content;
  } else {
    const offset = (await exists(file)) ? (await fs.stat(file)).size : 0;
    batch.changes.set(key, { offset, content });
  }
}
