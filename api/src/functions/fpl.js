'use strict';
const { app } = require('@azure/functions');
const { handleFpl, health } = require('../lib/fplProxy');

// GET /api/fpl/{path}  ->  allowlisted, cached proxy to fantasy.premierleague.com/api/{path}/
app.http('fpl', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'fpl/{*path}',
  handler: async (request) => {
    const url = new URL(request.url);
    return handleFpl(request.params.path, url.searchParams);
  },
});

// GET /api/health[?probe=1]  ->  instance + cache stats, optional upstream latency probe
app.http('health', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'health',
  handler: async (request) => health(new URL(request.url).searchParams),
});
