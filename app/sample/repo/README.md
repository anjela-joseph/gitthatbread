# Campus Event Registration

A small Express + SQLite API that lets students register for campus events
such as hackathons, workshops and placement talks.

## Features
- List upcoming events with seats left
- Register and cancel, one seat per student per event
- Capacity is enforced even under concurrent requests

## Run
    npm install
    npm start

## Endpoints
- GET /api/events
- POST /api/events
- POST /api/events/:id/register  {studentId, name}
- DELETE /api/events/:id/register/:studentId
- GET /api/events/:id/registrations
