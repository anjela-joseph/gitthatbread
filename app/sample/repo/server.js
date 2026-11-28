// Campus event registration API.
const express = require('express');
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const eventsRoutes = require('./routes/events');
const registrationsRoutes = require('./routes/registrations');

const db = new Database(process.env.DB_FILE || 'campus.db');
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8'));

const app = express();
app.use(express.json({ limit: '50kb' }));

// Make the database available to every route handler.
app.use((req, res, next) => {
  req.db = db;
  next();
});

app.use('/api/events', eventsRoutes);
app.use('/api/events', registrationsRoutes);

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

// Central error handler: never leak stack traces to students.
app.use((err, req, res, next) => {
  console.error(err.message);
  res.status(err.status || 500).json({ error: err.expose ? err.message : 'Something went wrong' });
});

const port = process.env.PORT || 4000;
if (require.main === module) {
  app.listen(port, () => console.log(`Campus events API on ${port}`));
}

module.exports = app;
