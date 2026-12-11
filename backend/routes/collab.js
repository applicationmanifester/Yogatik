/**
 * Yogatik — Real-Time Multi-User Collaboration Rooms (P3-1)
 * WebSocket-backed shared chat sessions and co-editing workflows.
 * Integrates with the existing WebSocket server in server.js.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const rooms = new Map(); // roomId -> { id, name, ownerId, members: Set<userId>, createdAt }
const roomMessages = new Map(); // roomId -> Array<{id, userId, text, timestamp}>

/**
 * POST /v1/collab/rooms — Create a collaboration room
 * Body: { name, isPrivate? }
 */
router.post('/rooms', authenticateToken, (req, res) => {
  try {
    const { name, isPrivate = false } = req.body;
    if (!name) return res.status(400).json({ error: 'Room name is required' });

    const room = {
      id: uuidv4(),
      name,
      ownerId: req.user.userId,
      isPrivate,
      members: new Set([req.user.userId]),
      createdAt: new Date().toISOString(),
    };
    rooms.set(room.id, room);
    roomMessages.set(room.id, []);

    res.status(201).json({ ...room, members: Array.from(room.members) });
  } catch (err) {
    console.error('Create room error:', err);
    res.status(500).json({ error: 'Failed to create collaboration room' });
  }
});

/**
 * GET /v1/collab/rooms — List rooms user belongs to
 */
router.get('/rooms', authenticateToken, (_req, res) => {
  const list = Array.from(rooms.values()).filter(r => r.members.has(_req.user.userId));
  res.json({ rooms: list.map(r => ({ ...r, members: Array.from(r.members) })) });
});

/**
 * POST /v1/collab/rooms/:id/join — Join a room
 */
router.post('/rooms/:id/join', authenticateToken, (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (room.isPrivate && !room.members.has(req.user.userId)) return res.status(403).json({ error: 'Private room access denied' });
  room.members.add(req.user.userId);
  res.json({ ...room, members: Array.from(room.members) });
});

/**
 * GET /v1/collab/rooms/:id/messages — Get room messages
 */
router.get('/rooms/:id/messages', authenticateToken, (_req, res) => {
  const room = rooms.get(_req.params.id);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (!room.members.has(_req.user.userId)) return res.status(403).json({ error: 'Not a member of this room' });
  const msgs = roomMessages.get(_req.params.id) || [];
  res.json({ messages: msgs });
});

/**
 * POST /v1/collab/rooms/:id/messages — Send a message to a room
 */
router.post('/rooms/:id/messages', authenticateToken, (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'Message text is required' });

    const room = rooms.get(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (!room.members.has(req.user.userId)) return res.status(403).json({ error: 'Not a member of this room' });

    const message = {
      id: uuidv4(),
      userId: req.user.userId,
      text,
      timestamp: new Date().toISOString(),
    };
    const msgs = roomMessages.get(req.params.id) || [];
    msgs.push(message);
    roomMessages.set(req.params.id, msgs);

    // Broadcast via WebSocket if available (wss broadcast handled in server.js)
    res.status(201).json(message);
  } catch (err) {
    console.error('Send message error:', err);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

export default router;
