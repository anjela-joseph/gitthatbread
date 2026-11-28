// Small hand-written validators so the API rejects bad input early.
const STUDENT_ID = /^[A-Z0-9]{6,12}$/;

function fail(res, message) {
  return res.status(400).json({ error: message });
}

function validateRegistration(req, res, next) {
  const { studentId, name } = req.body || {};
  if (typeof studentId !== 'string' || !STUDENT_ID.test(studentId)) {
    return fail(res, 'studentId must be 6-12 uppercase letters or digits');
  }
  if (typeof name !== 'string' || name.trim().length < 2 || name.length > 80) {
    return fail(res, 'name must be 2-80 characters');
  }
  req.body.name = name.trim();
  next();
}

function validateEvent(req, res, next) {
  const { title, venue, startsAt, capacity } = req.body || {};
  if (typeof title !== 'string' || !title.trim()) {
    return fail(res, 'title is required');
  }
  if (typeof venue !== 'string' || !venue.trim()) {
    return fail(res, 'venue is required');
  }
  if (Number.isNaN(Date.parse(startsAt))) {
    return fail(res, 'startsAt must be a valid date');
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 5000) {
    return fail(res, 'capacity must be an integer between 1 and 5000');
  }
  next();
}

module.exports = { validateRegistration, validateEvent };
