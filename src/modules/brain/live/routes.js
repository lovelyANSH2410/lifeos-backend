import { randomBytes } from 'node:crypto';
import express from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import { connectFish, liveSecondsLimit } from './fish.js';

export const liveSocketPath = '/api/brain/live/socket';
const protocol = 'lifeos-live-v1';
const ticketLifetime = 20_000;
const idleLimit = 35_000;

export function createLiveTransport({ status, authorize, reserve, prepareSession, startFish = connectFish, onError = () => {} }) {
  const router = express.Router();
  const tickets = new Map();
  const activeUsers = new Set();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4900,
    handleProtocols: protocols => protocols.has(protocol) ? protocol : false });

  router.get('/', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ data: { status: status() } });
  });
  router.post('/ticket', async (req, res, next) => {
    if (status() !== 'ready') return res.status(503).json({ message: 'Fish Audio setup is required.' });
    const origin = req.get('origin');
    if (!origin || !/^https?:\/\/[^/]+$/.test(origin)) return res.status(400).json({ message: 'A browser origin is required.' });
    const { conversationId, shareWithFish } = req.body ?? {};
    if (shareWithFish !== true) return res.status(400).json({ message: 'Start a call to allow Fish Audio to process the data needed for Live.' });
    const userId = String(req.user.id);
    if (activeUsers.has(userId)) return res.status(409).json({ message: 'You already have a Live call open.' });
    try {
      await authorize(userId, conversationId);
      const now = Date.now();
      for (const [key, ticket] of tickets) {
        if (ticket.expires <= now || ticket.userId === userId) tickets.delete(key);
      }
      if (tickets.size >= 128) return res.status(429).json({ message: 'Live is busy. Try again shortly.' });
      const ticket = randomBytes(24).toString('base64url');
      tickets.set(ticket, { userId, origin, conversationId, expires: now + ticketLifetime });
      res.set('Cache-Control', 'no-store').json({ data: { ticket } });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ message: error.message });
      next(error);
    }
  });

  function upgrade(req, socket, head) {
    if (req.url !== liveSocketPath) return;
    const [version, token, extra] = String(req.headers['sec-websocket-protocol'] ?? '').split(/,\s*/);
    const ticket = tickets.get(token);
    if (status() !== 'ready' || version !== protocol || extra || !ticket
      || ticket.expires <= Date.now() || req.headers.origin !== ticket.origin || activeUsers.size >= 4
      || activeUsers.has(ticket.userId)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    tickets.delete(token);
    try {
      sockets.handleUpgrade(req, socket, head, client => {
        activeUsers.add(ticket.userId);
        void run(client, ticket);
      });
    } catch {
      socket.destroy();
    }
  }

  async function run(client, ticket) {
    let fish;
    let reservation;
    let session;
    let billedFrom;
    let ending;
    let closed = false;
    let budgetTimer;
    let idleTimer;
    let frames = 0;
    let windowStart = performance.now();
    const send = event => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > 128 * 1024) {
        void finish('The voice connection could not keep up.');
        return;
      }
      client.send(JSON.stringify(event));
    };
    const activity = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { void finish('Live ended after a period of silence.'); }, idleLimit);
      idleTimer.unref();
    };
    function finish(message) {
      if (closed) return ending;
      closed = true;
      clearTimeout(budgetTimer);
      clearTimeout(idleTimer);
      const result = fish?.close();
      const reviewCleanup = session?.close();
      const stoppedAt = performance.now();
      send({ type: 'ending', message });
      ending = (async () => {
        try {
          await reviewCleanup;
          if (result?.turns.length) {
            const recap = await session.save(result.turns);
            if (recap) send({ type: 'recap', ...recap });
            else send({ type: 'notice', message: 'The Live recap could not be added to this chat.' });
          }
        } catch (error) {
          onError(error.name);
          send({ type: 'notice', message: 'The Live recap could not be saved.' });
        } finally {
          client.close(1000);
        }
        const seconds = billedFrom === undefined
          ? result?.uncertain ? liveSecondsLimit + 1 : 0
          : Math.max(1, Math.ceil((stoppedAt - billedFrom) / 1000));
        if (reservation) await reservation.settle(seconds);
      })().catch(error => onError(error.name)).finally(() => activeUsers.delete(ticket.userId));
      return ending;
    }
    client.on('close', () => { void finish(); });
    client.on('error', () => { void finish(); });
    client.on('message', (payload, binary) => {
      if (closed) return;
      if (!binary) {
        const command = payload.toString();
        if (command === 'end') void finish();
        else if (command === 'interrupt') fish?.interrupt();
        else void finish('The Live connection received an unsupported command.');
        return;
      }
      const now = performance.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        frames = 0;
      }
      frames++;
      if (!Buffer.isBuffer(payload) || payload.length % 2 || payload.length < 960 || payload.length > 4800 || frames > 60) {
        void finish('The Live connection received unsupported audio.');
        return;
      }
      fish?.append(payload);
    });
    try {
      await authorize(ticket.userId, ticket.conversationId);
      if (closed) return;
      session = await prepareSession(ticket.userId, ticket.conversationId, send, action => fish?.observeAction(action));
      if (closed) {
        await session.close();
        return;
      }
      reservation = await reserve(ticket.userId);
      if (closed) {
        await reservation.settle(0);
        return;
      }
      if (status() !== 'ready') return void finish('Fish Audio setup is required.');
      const durationMs = liveSecondsLimit * 1000;
      const deadline = performance.now() + durationMs;
      budgetTimer = setTimeout(() => { void finish(`Live reached the ${liveSecondsLimit / 60}-minute limit.`); }, durationMs);
      budgetTimer.unref();
      activity();
      fish = startFish({
        apiKey: reservation.apiKey,
        emit: event => send(event.type === 'ready'
          ? { ...event, remainingMs: Math.max(0, deadline - performance.now()) }
          : event),
        onSession: () => { billedFrom = performance.now(); },
        instructions: session.instructions, tools: session.tools,
        onInterrupt: session.invalidate, onActivity: activity, onFailure: message => { void finish(message); }
      });
    } catch (error) {
      onError(error.name);
      void finish(error.status ? error.message : 'Live could not start. Try Chat or reconnect.');
    }
  }

  return { router, upgrade };
}
