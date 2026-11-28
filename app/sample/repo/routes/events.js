const express = require('express');
const { validateEvent } = require('../middleware/validate');

const router = express.Router();

// List upcoming events with how many seats are still free.
router.get('/', (req, res) => {
  const rows = req.db
    .prepare(
      `SELECT e.id, e.title, e.venue, e.starts_at, e.capacity,
              e.capacity - COUNT(r.id) AS seats_left
         FROM events e
         LEFT JOIN registrations r ON r.event_id = e.id
        WHERE e.starts_at > datetime('now')
        GROUP BY e.id
        ORDER BY e.starts_at`
    )
    .all();
  res.json(rows);
});

router.get('/:id', (req, res) => {
  const event = req.db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id);
  if (!event) {
    return res.status(404).json({ error: 'Event not found' });
  }
  res.json(event);
});

// Organisers create events. Capacity must be a positive integer.
router.post('/', validateEvent, (req, res) => {
  const { title, venue, startsAt, capacity } = req.body;
  const info = req.db
    .prepare('INSERT INTO events (title, venue, starts_at, capacity) VALUES (?, ?, ?, ?)')
    .run(title, venue, startsAt, capacity);
  res.status(201).json({ id: info.lastInsertRowid });
});

module.exports = router;
