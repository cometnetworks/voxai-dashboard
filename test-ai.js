import * as fs from 'fs';
import dotenv from 'dotenv';
dotenv.config({ path: '.dev.vars' });
dotenv.config({ path: '.env.local' });

import { onRequestPost } from './functions/api/ai.js';

async function test() {
  const text = fs.readFileSync('output.txt', 'utf8');
  try {
    const request = new Request('http://localhost/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'extract_prospects', text }),
    });
    const res = await onRequestPost({ request, env: process.env });
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('Error running AI:', e.message);
  }
}

test();
