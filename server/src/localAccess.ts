import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import type { FileMemoryStore } from './storage/fileStore.js';
import { busy, ensurePublished } from './storage/campaignTransaction.js';

export function localAccess(app: Express) {
  const token = randomUUID();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
  const origins = new Set(['localhost', '127.0.0.1', '[::1]'].flatMap(host =>
    ['5173', process.env.PORT || '3001'].map(port => 'http://' + host + ':' + port)));
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (!local.test(req.get('host') ?? '') || (origin && !origins.has(origin)) || req.get('sec-fetch-site') === 'cross-site') {
      res.status(403).json({ error: 'Origem local inválida.' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET' && req.path === '/session') {
      res.json({ token });
      return;
    }
    if (req.method === 'GET' && (req.path === '/health' || /^\/campaigns\/[^/]+\/portraits\/[^/]+$/.test(req.path))) {
      next();
      return;
    }
    if (req.get('x-rps-session') !== token) {
      const send401 = () => {
        if (!res.headersSent) res.status(401).json({ error: 'Sessão inválida. Recarregue a página.' });
      };
      if (req.readableEnded || req.method === 'GET' || req.method === 'HEAD') {
        send401();
      } else {
        req.resume();
        req.once('end', send401);
        req.once('close', send401);
      }
      return;
    }
    next();
  });
}

// Hold a read lease while building a snapshot so a writer cannot publish in its middle.
export function campaignAccess(app: Express, store: FileMemoryStore) {
  const changes = new Set<string>();
  const readers = new Map<string, number>();
  async function reserve(id: string, read: boolean, res: Response) {
    const root = store.campaignDir(id);
    if (busy(root) || changes.has(root) || (!read && readers.has(root))) {
      res.status(409).json({ error: 'A campanha está em uso. Aguarde a conclusão e tente novamente.' });
      return false;
    }
    if (read) {
      readers.set(root, (readers.get(root) ?? 0) + 1);
      res.once('close', () => {
        const remaining = (readers.get(root) ?? 1) - 1;
        if (!remaining) readers.delete(root);
        else readers.set(root, remaining);
      });
    } else {
      changes.add(root);
      res.once('close', () => changes.delete(root));
    }
    await ensurePublished(root);
    return true;
  }

  app.use('/api/campaigns/:id', async (req, res, next) => {
    if (req.method === 'POST' && req.path === '/') return next();
    if (await reserve(String(req.params.id), ['GET', 'HEAD'].includes(req.method), res)) next();
  });
  app.post('/api/portraits/generate-batch', async (req, res, next) => {
    const id = req.body?.campaignId;
    if (!id || await reserve(String(id), false, res)) next();
  });
}
