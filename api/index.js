// Vercel entry point: runs the Express API as a serverless function on the same site as the
// frontend, so the whole app has one link (the API answers under /api).
// The build compiles backend/src to backend/dist first; vercel.json sends /api/* here.

let app;

module.exports = async function handler(req, res) {
  // Connect once per function instance and reuse it for later requests.
  if (!app) {
    const { initDb } = await import('../backend/dist/config/db.js');
    const { createApp } = await import('../backend/dist/app.js');
    await initDb();
    app = createApp();
  }
  return app(req, res);
};
