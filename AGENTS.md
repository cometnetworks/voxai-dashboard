# Reglas del proyecto — VoxAI Dashboard

## Deploy y sincronización con GitHub
- Siempre que se despliegue a Cloudflare Pages (`voxai-dashboard`), hacer también `git commit` y `git push origin main` para mantener el repositorio en GitHub sincronizado con producción.

## Seguridad de API Keys y secretos
- Nunca colocar API keys o secretos privados en variables con prefijo `VITE_*` ni en código del frontend (Vite los incrusta en texto plano dentro del bundle `dist/`).
- Toda integración con claves privadas (Groq, OpenRouter, Resend, etc.) debe vivir en Cloudflare Pages Functions (`functions/api/*`) leyendo `context.env`, usando `.dev.vars` (ignorado en Git) para pruebas locales y secretos configurados en Cloudflare Pages para producción.
- Antes de desplegar a producción, verificar que `dist/` no contenga claves ni secretos expuestos.
