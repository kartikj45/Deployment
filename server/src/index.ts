import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { apiRouter } from './api/routes.js';
import { getDb } from './db/schema.js';
import { jobEvents } from './jobs/jobRunner.js';
import { bootstrapSamplePipeline } from './services/demoBootstrap.js';

const PORT = Number(process.env.PORT || 4000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function start() {
  // Initialize SQLite database & seed sample pipeline on first run
  getDb();
  await bootstrapSamplePipeline();

  const app = express();
  app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);

  // Serve built frontend in production if present
  const webDist = path.resolve(__dirname, '..', '..', 'web', 'dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.sendFile(path.join(webDist, 'index.html'));
        return;
      }
      next();
    });
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    const onEvent = (evt: unknown) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(evt));
      }
    };
    jobEvents.on('event', onEvent);
    ws.on('close', () => {
      jobEvents.off('event', onEvent);
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Odapoc server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
