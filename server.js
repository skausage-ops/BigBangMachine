const express = require('express');
const path    = require('path');
const os      = require('os');

const app  = express();
const PORT = process.env.PORT || 3000;

// Enable SharedArrayBuffer in browsers (required for Web Worker sim)
app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy',  'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// System RAM stats for the hardware monitor panel
app.get('/api/system', (_req, res) => {
  res.json({
    totalMem: os.totalmem(),
    freeMem:  os.freemem(),
    platform: os.platform(),
    cpus:     os.cpus().length,
    loadAvg:  os.loadavg()
  });
});

app.listen(PORT, () => {
  console.log(`Genesis Engine running on port ${PORT}`);
});
