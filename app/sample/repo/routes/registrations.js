const express = require('express');
const { validateRegistration } = require('../middleware/validate');

const router = express.Router();

// Register a student for an event.
// The whole check-and-insert runs inside one IMMEDIATE transaction so two
// students cannot grab the last seat at the same time.
router.post('/:id/register', validateRegistration, (req, res) => {
  const eventId = Number(req.params.id);
  const { studentId, name } = req.body;
  const db = req.db;

  const register = db.transaction(() => {
    const event = db.prepare('SELECT id, capacity FROM events WHERE id = ?').get(eventId);
    if (!event) {
      return { status: 404, body: { error: 'Event not found' } };
    }

    const { taken } = db
      .prepare('SELECT COUNT(*) AS taken FROM registrations WHERE event_id = ?')
      .get(eventId);
    if (taken >= event.capacity) {
      return { status: 409, body: { error: 'Event is full' } };
    }

    try {
      const info = db
        .prepare('INSERT INTO registrations (event_id, student_id, name) VALUES (?, ?, ?)')
        .run(eventId, studentId, name);
      return { status: 201, body: { id: info.lastInsertRowid, seatsLeft: event.capacity - taken - 1 } };
    } catch (err) {
      // UNIQUE(event_id, student_id) fired: this student is already registered.
      if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return { status: 409, body: { error: 'Already registered for this event' } };
      }
      throw err;
    }
  });

  // .immediate() takes the write lock up front, so the COUNT above is trustworthy.
  const result = register.immediate();
  res.status(result.status).json(result.body);
});

// Cancel a registration, freeing the seat.
router.delete('/:id/register/:studentId', (req, res) => {
  const info = req.db
    .prepare('DELETE FROM registrations WHERE event_id = ? AND student_id = ?')
    .run(req.params.id, req.params.studentId);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'No such registration' });
  }
  res.status(204).end();
});

// Organisers see who is coming.
router.get('/:id/registrations', (req, res) => {
  const rows = req.db
    .prepare('SELECT student_id, name, created_at FROM registrations WHERE event_id = ? ORDER BY id')
    .all(req.params.id);
  res.json(rows);
});

module.exports = router;
